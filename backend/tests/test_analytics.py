from datetime import UTC, date, datetime, timedelta
from uuid import UUID

import pytest
from api_helpers import create_token
from kansodo.db.models import TaskActivity
from sqlalchemy import event, select, text, update


def test_transitions_and_deleted_history(client, headers, app):
    created = client.post(
        "/api/tasks", headers=headers, json={"title": "First", "due_date": "2024-01-01"}
    ).json()
    path = "/api/tasks/" + created["id"]
    assert created["completed_at"] is None

    def change(**fields):
        response = client.patch(path, headers=headers, json=fields)
        response.raise_for_status()
        return response.json()

    stamp = change(completed=True)["completed_at"]
    assert stamp and change(completed=True, title="Private title")["completed_at"] == stamp
    assert change(completed=False)["completed_at"] is None
    finished = change(due_date="2099-01-01", completed=True)["completed_at"]
    assert finished and datetime.fromisoformat(finished) > datetime.fromisoformat(stamp)
    data = client.get("/api/analytics", headers=headers).json()
    assert finished.endswith("Z")
    assert data["tasks"][0]["completed_at"] == finished
    # The workflow can span midnight. Count transitions across the full interval.
    days = data["days"]
    expected = {
        "created": 1,
        "completed": 2,
        "reopened": 1,
        "rescheduled": 1,
        "dated": 2,
        "on_time": 1,
    }
    assert {key: sum(day[key] for day in days) for key in expected} == expected
    params = {"start": days[0]["day"], "end": days[-1]["day"], "kind": "rescheduled"}
    row = client.get("/api/task-history", params=params, headers=headers).json()["items"][0]
    assert row["previous_due"] == "2024-01-01"
    assert row["due_date"] == "2099-01-01"
    assert client.delete(path, headers=headers).status_code == 204
    data = client.get("/api/analytics", headers=headers).json()
    assert not data["tasks"]
    assert sum(day["deleted"] for day in data["days"]) == 1
    assert sum(day["deleted_open"] for day in data["days"]) == 0
    params["end"] = data["days"][-1]["day"]
    response = client.get("/api/task-history", params={**params, "kind": "all"}, headers=headers)
    history = response.json()
    assert history["total"] == len(history["items"]) == 6
    assert all(row["title"] is None and row["id"] is None for row in history["items"])
    for kind, due in [("late", "2024-01-01"), ("on_time", "2099-01-01")]:
        details = client.get(
            "/api/task-history", params={**params, "kind": kind}, headers=headers
        ).json()
        assert details["total"] == 1
        assert details["items"][0]["due_date"] == due
    assert "Private title" not in response.text
    with app.state.session_factory() as session:
        assert session.scalar(
            select(TaskActivity).where(TaskActivity.task_id == UUID(created["id"]))
        )


def test_filters_timezones_and_ownership(client, headers, token, app):
    other = {"Authorization": f"Bearer {token('bob')}"}
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Read", "priority": "high", "description": "secret note"},
    ).json()
    assert client.get("/api/analytics", headers=other).json()["days"] == []
    assert (
        client.get(
            "/api/analytics", headers=other, params={"workspace_id": task["workspace_id"]}
        ).status_code
        == 404
    )
    assert client.get("/api/analytics?status=completed", headers=headers).json()["tasks"] == []
    assert client.get("/api/analytics?priority=low", headers=headers).json()["days"] == []
    client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": "America/Los_Angeles"}
    ).raise_for_status()
    with app.state.session_factory() as session:
        session.execute(
            update(TaskActivity).values(occurred_at=datetime(2026, 3, 4, 2, tzinfo=UTC))
        )
        session.commit()
    response = client.get("/api/analytics?status=active&priority=high", headers=headers)
    assert response.json()["days"][0]["day"] == "2026-03-03"
    assert "secret note" not in response.text
    assert response.headers["cache-control"] == "no-store"
    params = {"start": "2026-03-03", "end": "2026-03-03"}
    for weekday, count in [(1, 1), (2, 0)]:
        filtered = client.get(
            "/api/task-history", headers=headers, params={**params, "weekday": weekday}
        )
        assert filtered.json()["total"] == count
    assert client.get("/api/task-history", headers=other, params=params).json()["total"] == 0
    assert client.get("/api/task-history", headers=headers, params=params).json()["total"] == 1
    assert (
        client.get(
            "/api/task-history", headers=headers, params={**params, "end": "2025-01-01"}
        ).status_code
        == 422
    )


def test_history_weekdays_follow_local_dates_on_both_apis(client, headers, seed_tasks):
    pat, _ = create_token(client, headers)
    # Each UTC timestamp falls on the preceding local evening in Los Angeles.
    # The local week starts on Monday March 2 and includes the spring clock change.
    first = datetime(2026, 3, 3, 2, tzinfo=UTC)
    ids = [seed_tasks(1, created_at=first + timedelta(days=i))[0] for i in range(7)]
    window = {"start": "2026-03-02", "end": "2026-03-08", "kind": "created"}
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        path = prefix + "/task-history"
        for start in ("sunday", "wednesday"):
            client.patch(
                "/api/account/preferences",
                headers=headers,
                json={"timezone": "America/Los_Angeles", "week_starts_on": start},
            ).raise_for_status()
            for weekday, task_id in enumerate(ids):
                response = client.get(path, headers=auth, params={**window, "weekday": weekday})
                assert response.status_code == 200
                assert [row["id"] for row in response.json()["items"]] == [task_id]
        for invalid in (-1, 7):
            response = client.get(path, headers=auth, params={**window, "weekday": invalid})
            assert response.status_code == 422


def test_history_follows_current_workspace_priority_and_status(client, headers, create_workspace):
    task = client.post(
        "/api/tasks", headers=headers, json={"title": "Moved", "priority": "low"}
    ).json()
    target = create_workspace()
    moved = client.patch(
        f"/api/tasks/{task['id']}",
        headers=headers,
        json={"workspace_id": target["id"], "priority": "high", "completed": True},
    )
    assert moved.status_code == 200
    window = {"start": task["created_at"][:10], "end": moved.json()["completed_at"][:10]}
    for filters, expected in [
        ({"workspace_id": task["workspace_id"]}, 0),
        ({"priority": "low"}, 0),
        ({"status": "active"}, 0),
        ({"workspace_id": target["id"], "priority": "high", "status": "completed"}, 1),
    ]:
        params = {**window, **filters}
        report = client.get("/api/analytics", headers=headers, params=params).json()
        assert [row["id"] for row in report["tasks"]] == [task["id"]] * expected
        assert sum(day["created"] for day in report["days"]) == expected
        assert sum(day["completed"] for day in report["days"]) == expected
        history = client.get("/api/task-history", headers=headers, params=params).json()
        assert history["total"] == 2 * expected
        assert [item["kind"] for item in history["items"]] == ["completed", "created"] * expected


def test_history_paginates_tied_events_without_losing_tasks(client, headers, seed_tasks):
    # One transaction also exercises the history tie-breaker on equal timestamps.
    ids = seed_tasks(26, created_at=datetime(2026, 3, 1, tzinfo=UTC))
    report = client.get("/api/analytics", headers=headers).json()
    assert len(report["tasks"]) == 26
    assert sum(d["created"] for d in report["days"]) == 26
    params = {"start": report["days"][0]["day"], "end": report["days"][-1]["day"]}
    first, second = (
        client.get("/api/task-history", headers=headers, params={**params, "page": page}).json()
        for page in (1, 2)
    )
    assert first["total"] == second["total"] == 26
    assert len(first["items"]) == 25
    assert len(second["items"]) == 1
    rows = first["items"] + second["items"]
    assert {row["id"] for row in rows} == set(ids)
    assert {row["kind"] for row in rows} == {"created"}
    assert len({row["occurred_at"] for row in rows}) == 1


@pytest.mark.parametrize(
    ("zone", "day", "start", "end", "hours"),
    [
        ("America/New_York", "2026-03-08", "2026-03-08T05:00Z", "2026-03-09T04:00Z", 23),
        ("America/New_York", "2026-11-01", "2026-11-01T04:00Z", "2026-11-02T05:00Z", 25),
        ("Europe/Berlin", "2026-03-29", "2026-03-28T23:00Z", "2026-03-29T22:00Z", 23),
        ("Asia/Kathmandu", "2026-03-08", "2026-03-07T18:15Z", "2026-03-08T18:15Z", 24),
        ("Pacific/Kiritimati", "2026-01-01", "2025-12-31T10:00Z", "2026-01-01T10:00Z", 24),
        ("UTC", "2026-03-08", "2026-03-08T00:00Z", "2026-03-09T00:00Z", 24),
    ],
)
def test_local_day_report_matches_details(client, headers, app, zone, day, start, end, hours):
    # Exercise non-UTC database sessions, including the repeated hour in New York.
    @event.listens_for(app.state.session_factory, "after_begin")
    def set_session_timezone(session, transaction, connection):
        connection.execute(text("SELECT set_config('TimeZone', :zone, true)"), {"zone": zone})

    assert client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": zone}
    ).is_success
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Private title", "description": "Private description"},
    ).json()
    midnight = datetime.fromisoformat(start)
    tomorrow = datetime.fromisoformat(end)
    with app.state.session_factory() as session:
        created = session.scalar(select(TaskActivity))
        created.occurred_at = midnight
        # Both occurrences of 1:30 AM in New York on the fall-back day are separate events.
        for instant in (
            midnight - timedelta(seconds=1),
            midnight,
            midnight + timedelta(minutes=90),
            midnight + timedelta(minutes=150),
            tomorrow - timedelta(seconds=1),
            tomorrow,
        ):
            session.add(
                TaskActivity(
                    owner_id=created.owner_id,
                    task_id=created.task_id,
                    workspace_id=created.workspace_id,
                    priority=created.priority,
                    kind="completed",
                    completed=True,
                    occurred_at=instant,
                    on_time=instant < tomorrow,
                    created_at=midnight - timedelta(hours=1),
                    due_date=date.fromisoformat(day),
                )
            )
        session.commit()
    params = {"start": day, "end": day, "compact": True}
    response = client.get("/api/analytics", headers=headers, params=params)
    data = response.json()
    assert data["timezone"] == zone
    assert "hours" not in data
    hourly = client.get(
        "/api/analytics",
        headers=headers,
        params={
            **params,
            "hourly": True,
            "start": (date.fromisoformat(day) - timedelta(days=1)).isoformat(),
        },
    ).json()["hours"]
    assert len(hourly) == hours
    assert all(row["start"].endswith("Z") for row in hourly)
    assert [datetime.fromisoformat(row["start"]) for row in hourly] == [
        midnight + timedelta(hours=i) for i in range(hours)
    ]
    assert sum(row["created"] for row in hourly) == 1
    assert [row["completed"] for row in hourly] == [1, 1, 1] + [0] * (hours - 4) + [1]
    assert data["days"] == [
        dict(day=day, created=1, completed=4, dated=4, on_time=4, seconds=(hours + 8) * 3600 - 1)
    ]
    assert set(data["tasks"][0]) == {
        "workspace_id",
        "priority",
        "due_date",
        "completed",
        "paused",
        "created",
    }
    assert "Private" not in response.text and task["id"] not in response.text
    details = client.get(
        "/api/task-history", headers=headers, params={**params, "kind": "completed"}
    ).json()
    assert details["total"] == len(details["items"]) == 4
    assert [datetime.fromisoformat(item["occurred_at"]) for item in details["items"]] == [
        tomorrow - timedelta(seconds=1),
        midnight + timedelta(minutes=150),
        midnight + timedelta(minutes=90),
        midnight,
    ]
    for index in (0, 1, 2, 3, hours - 1):
        page = client.get(
            "/api/task-history",
            headers=headers,
            params={**params, "kind": "completed", "hour_index": index},
        ).json()
        assert page["total"] == len(page["items"]) == hourly[index]["completed"]
        for item in page["items"]:
            elapsed = datetime.fromisoformat(item["occurred_at"]) - midnight
            assert elapsed // timedelta(hours=1) == index
    assert all(
        set(row) == {"id", "title", "workspace_id", "occurred_at"} for row in details["items"]
    )
    assert all(row["title"] == "Private title" for row in details["items"])
    next_day = (date.fromisoformat(day) + timedelta(days=1)).isoformat()
    following = client.get(
        "/api/analytics", headers=headers, params={**params, "start": next_day, "end": next_day}
    ).json()
    assert following["days"][0]["on_time"] == 0
    assert following["days"][0]["completed"] == 1
    assert following["tasks"] == data["tasks"]


def test_analytics_rejects_invalid_windows_and_ambiguous_hour_filters(client, headers):
    for query in (
        "start=2026-03-02",
        "end=2026-03-01",
        "start=2026-03-02&end=2026-03-01",
        "hourly=true",
        "series_start=2026-03-01",
        "start=2026-03-01&end=2026-03-02&series_start=2026-02-28",
        "start=2026-03-01&end=2026-03-02&series_start=2026-03-03",
    ):
        assert client.get("/api/analytics?" + query, headers=headers).status_code == 422, query
    days = {"start": "2026-03-01", "end": "2026-03-02"}
    assert (
        client.get(
            "/api/task-history", headers=headers, params={**days, "hour_index": 0}
        ).status_code
        == 422
    )
    for day in ("0001-01-01", "9999-12-31"):
        window = {"start": day, "end": day}
        for path, extra in [
            ("/api/analytics", {"hourly": True}),
            ("/api/task-history", {"hour_index": 0}),
        ]:
            assert client.get(path, headers=headers, params=window).is_success
            assert client.get(path, headers=headers, params={**window, **extra}).status_code == 422


def test_deleted_open_task_history_is_private_and_excluded_from_current_statuses(
    client, headers, token
):
    task = client.post("/api/tasks", headers=headers, json={"title": "Confidential"}).json()
    assert client.delete(f"/api/tasks/{task['id']}", headers=headers).status_code == 204
    report = client.get("/api/analytics", headers=headers).json()
    assert sum(day["deleted_open"] for day in report["days"]) == 1
    window = {"start": report["days"][0]["day"], "end": report["days"][-1]["day"]}
    history = client.get("/api/task-history", headers=headers, params=window).json()
    assert history["total"] == 2
    assert [row["kind"] for row in history["items"]] == ["deleted", "created"]
    assert all(row["id"] is None and row["title"] is None for row in history["items"])
    for values, count in [(["medium", "low"], 2), (["high", "low"], 0)]:
        params = {**window, "priority": values}
        assert (
            client.get("/api/task-history", headers=headers, params=params).json()["total"] == count
        )
        days = client.get("/api/analytics", headers=headers, params=params).json()["days"]
        assert sum(day["deleted_open"] for day in days) == count // 2
    for status in ("open", "active", "paused", "completed"):
        params = {**window, "status": status}
        assert client.get("/api/task-history", headers=headers, params=params).json() == {
            "total": 0,
            "page": 1,
            "page_size": 25,
            "items": [],
        }
        assert client.get("/api/analytics", headers=headers, params=params).json()["days"] == []
    other = {"Authorization": f"Bearer {token('bob')}"}
    assert client.get("/api/task-history", headers=other, params=window).json() == {
        "total": 0,
        "page": 1,
        "page_size": 25,
        "items": [],
    }


def test_timezone_changes_regroup_events_without_changing_punctuality(client, headers):
    now = datetime.now(UTC)
    window = {
        "start": str(now.date() - timedelta(days=2)),
        "end": str(now.date() + timedelta(days=2)),
    }
    # UTC-10 to UTC+14 moves even the all-day completion to a new local date.
    prefs = "/api/account/preferences"
    client.patch(prefs, headers=headers, json={"timezone": "Pacific/Honolulu"}).raise_for_status()
    local = now - timedelta(hours=10)
    for offset in (None, 2, -2):
        due = local + timedelta(hours=offset or 0)
        task = client.post(
            "/api/tasks",
            headers=headers,
            json={
                "title": "Finish",
                "due_date": str(due.date()),
                "due_time": due.strftime("%H:%M") if offset else None,
                "recurrence": {"frequency": "day", "remaining": 1},
            },
        ).json()
        client.patch(
            "/api/tasks/" + task["id"], headers=headers, json={"completed": True}
        ).raise_for_status()
    pat, _ = create_token(client, headers)
    for zone in ("Pacific/Honolulu", "Pacific/Kiritimati"):
        client.patch(prefs, headers=headers, json={"timezone": zone}).raise_for_status()
        for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
            report = client.get(prefix + "/analytics", headers=auth, params=window).json()
            assert sum(day["on_time"] for day in report["days"]) == 2
            assert sum(row["on_time"] for row in report["recurring"]["series"]) == 2
            for kind, count in [("late", 1), ("on_time", 2)]:
                assert (
                    client.get(
                        prefix + "/task-history", headers=auth, params={**window, "kind": kind}
                    ).json()["total"]
                    == count
                )


def test_deleted_history_uses_each_events_workspace_and_priority(
    client, headers, create_workspace, today
):
    first, second = create_workspace("First")["id"], create_workspace("Second")["id"]
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Review", "priority": "low", "workspace_id": first},
    ).json()
    path = "/api/tasks/" + task["id"]
    client.patch(
        path, headers=headers, json={"priority": "high", "workspace_id": second, "completed": True}
    ).raise_for_status()
    window = {"start": str(today), "end": str(today)}

    def events(workspace, priority, **extra):
        params = {**window, "workspace_id": workspace, "priority": priority, **extra}
        rows = client.get("/api/task-history", headers=headers, params=params).json()["items"]
        days = client.get("/api/analytics", headers=headers, params=params).json()["days"]
        for kind in ("created", "completed", "deleted"):
            assert sum(d[kind] for d in days) == sum(row["kind"] == kind for row in rows)
        return {row["kind"] for row in rows}

    assert events(second, "high") == {"created", "completed"}
    assert not events(first, "low")
    client.delete(path, headers=headers).raise_for_status()
    assert events(first, "low") == {"created"}
    assert events(second, "high") == {"completed", "deleted"}
    assert not events(second, "high", status="completed")
    pat, _ = create_token(client, headers, workspace_ids=[first])
    [created] = client.get("/api/v1/task-history", headers=pat, params=window).json()["items"]
    assert created["kind"] == "created" and created["title"] is None
