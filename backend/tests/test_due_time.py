from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from api_helpers import create_token
from kansodo.db.models import TaskActivity
from kansodo.reminders import reminder_at
from sqlalchemy import text, update


def create(client, headers, **values):
    response = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Call", "due_date": "2027-05-02", **values},
    )
    response.raise_for_status()
    return response.json()


def test_time_requires_date_and_clears_with_it(client, headers):
    for bad in ["24:00", "10:60", "10:30:00", "12:00Z", "3:15 PM", 123, ""]:
        assert (
            client.post(
                "/api/tasks",
                headers=headers,
                json={"title": "Call", "due_date": "2027-05-02", "due_time": bad},
            ).status_code
            == 422
        )
    assert (
        client.post(
            "/api/tasks", headers=headers, json={"title": "Call", "due_time": "10:30"}
        ).status_code
        == 422
    )
    task = create(client, headers, due_time="00:00")
    assert task["due_time"] == "00:00"
    path = "/api/tasks/" + task["id"]
    assert client.patch(path, headers=headers, json={"due_date": None}).json()["due_time"] is None
    assert client.patch(path, headers=headers, json={"due_time": "10:30"}).status_code == 422
    assert client.get(path, headers=headers).json()["due_time"] is None


def test_timed_deadlines_use_account_zone_across_views_and_filters(client, headers):
    client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": "America/New_York"}
    ).raise_for_status()
    for clock in ("09:01", "09:00", None, "08:00"):
        create(client, headers, due_time=clock)
    now = datetime(2027, 5, 2, 13, tzinfo=UTC)
    with (
        patch("kansodo.api.dependencies.datetime") as calendar,
        patch("kansodo.api.routes.tasks.utc_now", return_value=now) as server_clock,
    ):
        calendar.now.side_effect = now.astimezone

        def get(**params):
            return client.get(
                "/api/tasks", headers=headers, params={"sort": "due", **params}
            ).json()

        today = get(view="today")
        assert [item["due_time"] for item in today["items"]] == ["08:00", "09:00", "09:01", None]
        assert today["counts"]["overdue"] == 2
        assert today["counts"]["due_today"] == 4
        assert today["refresh_after"] == 60
        late = get(view="overdue", due="today", page_size=1)
        assert late["total"] == 2
        assert late["items"][0]["overdue"]
        assert late["refresh_after"] == 60
        assert get(view="upcoming")["total"] == 0

        params = {"workspace_id": today["items"][0]["workspace_id"], "today": "2027-05-02"}
        summary = client.get("/api/tasks/counts", headers=headers, params=params).json()
        assert summary == {"counts": today["counts"], "refresh_after": 60}

        server_clock.return_value = now.replace(minute=1)
        summary = client.get("/api/tasks/counts", headers=headers, params=params).json()
        assert summary == {"counts": {**today["counts"], "overdue": 3}}
        overdue = get(view="overdue")
        assert [item["due_time"] for item in overdue["items"]] == ["08:00", "09:00", "09:01"]


@pytest.mark.parametrize("start", ["08:45", None])
def test_series_time_scope_skip_undo_and_export(client, headers, start):
    task = create(client, headers, recurrence={"frequency": "day"}, due_time=start)
    path = "/api/tasks/" + task["id"]
    client.patch(
        path, headers=headers, json={"due_time": "15:30", "scope": "one"}
    ).raise_for_status()
    [saved] = client.get("/api/account/export", headers=headers).json()["tasks"]
    assert saved["due_time"] == "15:30"
    assert saved["future_values"]["due_time"] == start
    assert saved.get("series_time") == start
    token = str(uuid4())
    client.post(
        path + "/skip",
        headers=headers,
        params={"scheduled_date": task["scheduled_date"], "undo_id": token},
    ).raise_for_status()
    assert client.get(path, headers=headers).json()["due_time"] == start
    client.post("/api/tasks/undo/" + token, headers=headers).raise_for_status()
    assert client.get(path, headers=headers).json()["due_time"] == "15:30"
    client.patch(
        path, headers=headers, json={"due_time": "17:05", "scope": "future"}
    ).raise_for_status()
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    [successor] = client.get("/api/tasks?status=open", headers=headers).json()["items"]
    assert successor["due_time"] == successor["series_time"] == "17:05"


def test_database_deadlines_match_reminder_worker_through_clock_changes(app):
    # Sample both sides of gaps and folds, including Lord Howe's half-hour changes.
    with app.state.session_factory() as session:
        session.execute(text("SET LOCAL TIME ZONE 'America/New_York'"))
        for name, day in [
            ("America/New_York", "2027-03-14"),
            ("America/New_York", "2027-11-07"),
            ("Australia/Lord_Howe", "2027-04-04"),
            ("Australia/Lord_Howe", "2027-10-03"),
            ("Asia/Kathmandu", "2027-03-14"),
        ]:
            zone = ZoneInfo(name)
            rows = session.execute(
                text("""
                    SELECT wall, task_deadline(wall, :zone)
                    FROM generate_series(CAST(:day AS timestamp),
                        CAST(:day AS timestamp) + interval '4 hours', interval '5 minutes') AS wall
                """),
                {"day": day, "zone": name},
            )
            for wall, deadline in rows:
                assert deadline.astimezone(UTC) == reminder_at(wall.date(), wall.time(), 0, zone)


@pytest.mark.parametrize(
    "day,clock,deadline",
    [
        ("2027-03-14", "02:30", "2027-03-14T07:00:00Z"),
        ("2027-11-07", "01:30", "2027-11-07T05:30:00Z"),
    ],
)
def test_history_uses_recorded_local_time_through_clock_changes(
    app, client, headers, day, clock, deadline
):
    client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": "America/New_York"}
    ).raise_for_status()
    task = create(
        client, headers, due_date=day, due_time=clock, reminder=0, recurrence={"frequency": "day"}
    )
    instant = datetime.fromisoformat(deadline)
    pat, _ = create_token(client, headers)
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        report = client.get(prefix + "/analytics?compact=true", headers=auth).json()
        with patch("kansodo.api.routes.tasks.utc_now") as now:
            now.return_value = instant - timedelta(seconds=1)
            page = client.get(prefix + "/tasks", headers=auth, params={"today": day}).json()
            assert page["items"][0]["reminder_at"] == report["tasks"][0]["due_at"] == deadline
            assert page["counts"]["overdue"] == 0
            assert page["refresh_after"] == 1
            now.return_value = instant
            late = client.get(
                prefix + "/tasks", headers=auth, params={"today": day, "view": "overdue"}
            ).json()
            assert late["counts"]["overdue"] == late["total"] == 1
            assert late["items"][0]["overdue"] is True
    path = "/api/tasks/" + task["id"]
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    client.patch(path, headers=headers, json={"due_time": "23:00"}).raise_for_status()
    for second in (0, 1):
        with app.state.session_factory() as session:
            session.execute(
                update(TaskActivity)
                .where(TaskActivity.kind == "completed")
                .values(occurred_at=instant.replace(second=second), on_time=second == 0)
            )
            session.commit()
        window = {"start": day, "end": day}
        report = client.get("/api/analytics", headers=headers, params=window).json()
        assert report["days"][0]["on_time"] == 1 - second
        assert report["recurring"]["series"][0]["on_time"] == 1 - second
        kind = "late" if second else "on_time"
        [event] = client.get(
            "/api/task-history", headers=headers, params={**window, "kind": kind}
        ).json()["items"]
        assert event["due_time"] == clock


@pytest.mark.parametrize(
    "day,clock,zone",
    [("0001-01-01", "00:00", "Asia/Tokyo"), ("9999-12-31", "23:00", "Pacific/Honolulu")],
)
def test_timed_deadlines_must_fit_utc_even_after_zone_change(
    client, headers, app, day, clock, zone
):
    prefs = "/api/account/preferences"
    task = create(client, headers, due_date=day, due_time=clock)
    assert client.patch(prefs, headers=headers, json={"timezone": zone}).status_code == 422
    assert client.get(prefs, headers=headers).json()["timezone"] == "UTC"
    path = "/api/tasks/" + task["id"]
    client.patch(path, headers=headers, json={"due_time": None}).raise_for_status()
    client.patch(prefs, headers=headers, json={"timezone": zone}).raise_for_status()
    assert client.patch(path, headers=headers, json={"due_time": clock}).status_code == 422
    assert (
        client.post(
            "/api/tasks",
            headers=headers,
            json={"title": "Edge", "due_date": day, "due_time": clock},
        ).status_code
        == 422
    )
    with app.state.session_factory() as session:
        session.execute(text("UPDATE tasks SET due_time = CAST(:clock AS time)"), {"clock": clock})
        session.commit()
    pat, _ = create_token(client, headers)
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        for compact in (True, False):
            [row] = client.get(
                prefix + "/analytics", headers=auth, params={"compact": compact}
            ).json()["tasks"]
            assert row["due_date"] == day and "due_at" not in row
