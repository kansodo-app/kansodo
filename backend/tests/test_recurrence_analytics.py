from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from kansodo.api.dependencies import lock_account
from kansodo.db.models import AccountPreferences, Task
from sqlalchemy import event, select, update


def create(client, headers, due, **rule):
    response = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Morning walk",
            "due_date": str(due),
            "recurrence": {"frequency": "day", **rule},
        },
    )
    response.raise_for_status()
    return response.json()


def report(client, headers, **params):
    response = client.get("/api/analytics", headers=headers, params=params)
    response.raise_for_status()
    return response.json()


def path(task):
    return "/api/tasks/" + task["id"]


def test_concurrent_completions_and_skips_count_each_occurrence_once(client, headers, today, token):
    task = create(client, headers, today, remaining=3)
    client.post("/api/tasks", headers=headers, json={"title": "Single"}).raise_for_status()
    # Two tabs can complete the same occurrence before either sees its successor.
    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = [
            pool.submit(client.patch, path(task), headers=headers, json={"completed": True})
            for _ in range(2)
        ]
        first, second = [request.result() for request in requests]
    assert first.status_code == second.status_code == 200
    assert first.json()["completed_at"] == second.json()["completed_at"]
    assert first.json()["completed_at"] is not None
    data = report(client, headers, task_type="recurring", hourly=True, start=today, end=today)
    assert len(data["tasks"]) == 2
    assert sum(h["created"] for h in data["hours"]) == 1
    assert data["days"][0]["generated"] == 1
    assert data["days"][0]["completed"] == 1
    assert len(data["recurring"]["forecast"]) == 1
    one_time = report(client, headers, task_type="one_time")
    assert one_time["recurring"]["series"] == []
    assert one_time["days"][0]["created"] == 1
    other = {"Authorization": f"Bearer {token('bob')}"}
    client.patch(
        "/api/account/preferences", headers=other, json={"timezone": data["timezone"]}
    ).raise_for_status()
    private = report(client, other, series_id=task["series_id"])
    assert private["recurring"] == {"series": [], "forecast": []}
    assert private["tasks"] == private["days"] == []
    for _ in range(2):
        [item] = client.get("/api/tasks?status=open&query=Morning", headers=headers).json()["items"]
        client.post(
            path(item) + "/skip", params={"scheduled_date": item["scheduled_date"]}, headers=headers
        ).raise_for_status()
    data = report(client, headers, task_type="recurring")
    [day] = data["days"]
    assert (
        day["created"],
        day["generated"],
        day["skipped"],
        day["deleted"],
        day["rescheduled"],
    ) == (1, 2, 2, 0, 0)
    [row] = data["recurring"]["series"]
    assert (row["streak"], row["longest"], row["state"]) == (0, 1, "history")
    assert (row["completed"], row["skipped"], row["generated"]) == (1, 2, 2)
    params = {
        "start": today,
        "end": today,
        "task_type": "recurring",
        "series_id": task["series_id"],
        "kind": "skipped",
    }
    items = client.get("/api/task-history", headers=headers, params=params).json()
    assert items["total"] == len(items["items"]) == 2
    assert client.get("/api/task-history", headers=other, params=params).json() == {
        "total": 0,
        "page": 1,
        "page_size": 25,
        "items": [],
    }


def test_misses_are_idempotent_and_exclude_breaks(client, headers, app, today):
    original = today - timedelta(days=4)
    task = create(client, headers, original)
    after = create(client, headers, original, mode="completion")
    with app.state.session_factory.begin() as session:
        session.execute(update(Task).values(created_at=datetime.now(UTC) - timedelta(days=5)))
    for _ in range(2):
        data = report(client, headers)
        assert sum(d["missed"] for d in data["days"]) == 3
        rows = {s["id"]: s for s in data["recurring"]["series"]}
        assert rows[task["series_id"]]["missed"] == 3
        assert rows[after["series_id"]]["missed"] == 0
    client.post(
        path(task) + "/pause", headers=headers, json={"scheduled_date": str(original)}
    ).raise_for_status()
    data = report(client, headers, series_id=task["series_id"])
    assert data["recurring"]["series"][0]["state"] == "paused"
    assert [row["paused"] for row in data["tasks"]] == [True]
    assert not data["recurring"]["forecast"]
    with app.state.session_factory.begin() as session:
        session.execute(
            update(Task)
            .where(Task.id == UUID(task["id"]))
            .values(paused_at=datetime.now(UTC) - timedelta(days=2))
        )
    client.post(path(task) + "/resume", headers=headers).raise_for_status()
    client.patch(path(task), headers=headers, json={"completed": True}).raise_for_status()
    data = report(client, headers, series_id=task["series_id"])
    last = data["days"][-1]
    assert (last["paused"], last["resumed"], last["rescheduled"]) == (1, 1, 0)
    assert abs(last["seconds"] - 3 * 86400) < 30
    assert data["recurring"]["series"][0]["missed"] == 3
    assert (
        report(
            client,
            headers,
            series_id=task["series_id"],
            start=original,
            end=today,
            series_start=today,
        )["recurring"]["series"][0]["missed"]
        == 0
    )


def test_preserve_stopped_series_and_filter_history(client, headers, today):
    item = create(client, headers, today)
    assert len(report(client, headers)["recurring"]["forecast"]) == 6
    client.patch(
        path(item), headers=headers, json={"recurrence": {"frequency": "week"}}
    ).raise_for_status()
    assert report(client, headers)["recurring"]["forecast"] == []
    client.patch(path(item), headers=headers, json={"recurrence": None}).raise_for_status()
    data = report(client, headers, task_type="recurring")
    assert data["tasks"] == []
    [row] = data["recurring"]["series"]
    assert row["stopped"] == row["schedule_changed"] == 1
    assert row["title"] == item["title"]
    assert len(report(client, headers, task_type="one_time")["tasks"]) == 1
    client.delete(path(item), headers=headers).raise_for_status()
    assert (
        report(client, headers, series_id=item["series_id"])["recurring"]["series"][0]["title"]
        is None
    )
    assert client.get("/api/analytics?task_type=other", headers=headers).status_code == 422


def test_streaks_and_generated_finish_time(client, headers, today):
    task = create(client, headers, today, remaining=4)
    client.patch(path(task), headers=headers, json={"completed": True}).raise_for_status()
    first = report(client, headers)
    successor = next(t for t in first["tasks"] if not t["completed"])
    client.patch(path(successor), headers=headers, json={"completed": True}).raise_for_status()
    second = report(client, headers)
    assert second["days"][0]["seconds"] == first["days"][0]["seconds"]
    [series] = second["recurring"]["series"]
    assert series["streak"] == series["longest"] == 2
    successor = next(t for t in second["tasks"] if not t["completed"])
    client.post(
        path(successor) + "/skip", headers=headers, params={"scheduled_date": successor["due_date"]}
    ).raise_for_status()
    [series] = report(client, headers)["recurring"]["series"]
    assert (series["streak"], series["longest"]) == (0, 2)


def test_auto_skip_reconciles_once_and_respects_end_conditions(client, headers, today, app):
    start = today - timedelta(days=3)
    ongoing = create(client, headers, start, overdue="auto_skip", remaining=5)
    ended = create(client, headers, start, overdue="auto_skip", remaining=2)
    until = create(client, headers, start, overdue="auto_skip", until=str(start))
    catch = create(client, headers, start, overdue="catch_up", remaining=5)
    with app.state.session_factory.begin() as session:
        session.execute(update(Task).values(created_at=datetime.now(UTC) - timedelta(days=4)))
    for _ in range(2):
        data = report(client, headers)
        rows = {row["id"]: row for row in data["recurring"]["series"]}
        assert rows[ongoing["series_id"]]["skipped"] == 3
        assert rows[ended["series_id"]]["skipped"] == 2
        assert rows[until["series_id"]]["skipped"] == 1
        assert all(not row["missed"] for row in rows.values())
        assert not rows[catch["series_id"]]["skipped"]
        assert all(row["due_date"] >= str(today) for row in data["recurring"]["forecast"])
        item = client.get(path(ongoing), headers=headers).json()
        assert item["due_date"] == str(today)
        assert item["recurrence"]["remaining"] == 2
        assert client.get(path(ended), headers=headers).status_code == 404
        assert client.get(path(until), headers=headers).status_code == 404


def test_forecast_skips_backlog_without_consuming_catch_up_occurrences(client, headers, today):
    start = today - timedelta(days=3)
    task = create(client, headers, start, overdue="catch_up", remaining=5)
    data = report(client, headers, series_id=task["series_id"])
    assert [item["due_date"] for item in data["recurring"]["forecast"]] == [
        str(today),
        str(today + timedelta(days=1)),
    ]
    assert client.get(path(task), headers=headers).json() == task


def test_auto_skip_waits_for_timed_resume(client, headers, today):
    item = create(client, headers, today, overdue="auto_skip", remaining=5)
    on = today + timedelta(days=7)
    client.post(
        path(item) + "/pause",
        headers=headers,
        json={"scheduled_date": str(today), "resume_on": str(on)},
    ).raise_for_status()
    with patch("kansodo.api.dependencies.local_today", return_value=on - timedelta(days=1)):
        assert client.get(path(item), headers=headers).json()["paused"]
    with patch("kansodo.api.dependencies.local_today", return_value=on + timedelta(days=2)):
        task = client.get(path(item), headers=headers).json()
        assert task["due_date"] == str(on + timedelta(days=2))
        assert task["recurrence"]["remaining"] == 3


def test_forecast_filters_use_future_workspace_and_priority(
    client, headers, today, create_workspace
):
    task = create(client, headers, today, remaining=2)
    other = create_workspace("Temporary")
    client.patch(
        path(task), headers=headers, json={"priority": "high", "workspace_id": other["id"]}
    ).raise_for_status()
    expected = [
        {
            "workspace_id": task["workspace_id"],
            "priority": task["priority"],
            "due_date": str(today + timedelta(days=1)),
        }
    ]
    assert report(client, headers)["recurring"]["forecast"] == expected
    for key in ("priority", "workspace_id"):
        data = report(client, headers, **{key: task[key]})
        assert data["tasks"] == []
        assert data["recurring"] == {"series": [], "forecast": expected}
    future = report(client, headers, priority=["medium", "low"])
    assert future["tasks"] == []
    assert future["recurring"]["forecast"] == expected
    current = report(client, headers, priority=["high", "low"])
    assert len(current["tasks"]) == 1
    assert current["recurring"]["forecast"] == []
    data = report(client, headers, priority="high", workspace_id=other["id"])
    assert len(data["tasks"]) == 1
    assert data["recurring"]["forecast"] == []
    assert report(client, headers, status="completed")["recurring"]["forecast"] == []


def test_auto_skip_sets_trigger_once_per_series(
    app, client, headers, today, create_tag, capture_sql
):
    tags = [create_tag("Walk"), create_tag("Daily")]
    task = create(client, headers, today - timedelta(days=10), overdue="auto_skip")
    with app.state.session_factory.begin() as session:
        session.execute(update(Task).values(created_at=datetime.now(UTC) - timedelta(days=11)))
        session.get(Task, UUID(task["id"])).tag_ids = tags
    with capture_sql() as statements:
        [row] = report(client, headers)["recurring"]["series"]
    assert row["id"] == task["series_id"]
    assert row["skipped"] == row["generated"] == 10
    assert sum("kansodo.skip_id" in sql for sql in statements) == 2
    updates = [sql for sql in statements if sql.startswith("update tasks")]
    assert len(updates) == 2
    assert all("recurrence" not in sql for sql in updates)
    assert not any(
        "task_tags" in sql and sql.startswith(("update", "delete", "insert")) for sql in statements
    )
    assert client.get(path(task), headers=headers).json()["tag_ids"] == tags


def test_ineligible_misses_do_not_lock_account(app, client, headers, today):
    overdue = today - timedelta(days=7)
    create(client, headers, overdue, remaining=1)
    with app.state.session_factory.begin() as session:
        session.execute(update(Task).values(created_at=datetime.now(UTC) - timedelta(days=8)))
    create(client, headers, overdue)  # Backdated today, no historical activity.
    with patch("kansodo.api.recurring_activity.lock_account") as lock:
        data = report(client, headers)
        assert [row["missed"] for row in data["recurring"]["series"]] == [0, 0]
        lock.assert_not_called()


def test_miss_batches_roll_back_and_retry_without_duplicates(
    app, client, headers, today, capture_sql
):
    for _ in range(4):
        create(client, headers, today - timedelta(days=261))
    with app.state.session_factory.begin() as session:
        engine = session.get_bind()
        edited = datetime.now(UTC) - timedelta(days=262)
        session.execute(update(Task).values(created_at=edited, updated_at=edited))

    batches = 0

    @event.listens_for(engine, "before_cursor_execute")
    def fail_second_batch(_conn, _cursor, statement, *_args):
        nonlocal batches
        if statement.startswith("INSERT INTO task_activity"):
            batches += 1
            if batches == 2:
                raise RuntimeError("interrupted reconciliation")

    try:
        with pytest.raises(RuntimeError, match="interrupted reconciliation"):
            report(client, headers)
    finally:
        event.remove(engine, "before_cursor_execute", fail_second_batch)
    with app.state.session_factory() as session:
        assert session.scalars(select(Task.missed_through)).all() == [None] * 4
    for expected_updates in (1, 0):
        with capture_sql() as statements:
            data = report(client, headers)
        assert [row["missed"] for row in data["recurring"]["series"]] == [260] * 4
        assert sum(sql.startswith("update tasks") for sql in statements) == expected_updates
    with app.state.session_factory() as session:
        assert session.scalars(select(Task.updated_at)).all() == [edited] * 4


@pytest.mark.parametrize(
    ("policy", "module"), [("auto_skip", "dependencies"), ("skip", "recurring_activity")]
)
def test_timezone_change_during_reconciliation(app, client, headers, policy, module):
    client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": "Pacific/Kiritimati"}
    ).raise_for_status()
    west = "Etc/GMT+8" if 11 <= datetime.now(UTC).hour <= 13 else "Etc/GMT+12"
    west_today = datetime.now(ZoneInfo(west)).date()
    due = west_today if policy == "auto_skip" else west_today - timedelta(days=1)
    create(client, headers, due, overdue=policy)
    with app.state.session_factory.begin() as session:
        session.execute(update(Task).values(created_at=datetime.now(UTC) - timedelta(days=5)))

    def change_before_lock(session, user):
        with app.state.session_factory.begin() as writer:
            lock_account(writer, user)
            writer.execute(update(AccountPreferences).values(timezone=west))
        lock_account(session, user)

    with patch(f"kansodo.api.{module}.lock_account", side_effect=change_before_lock) as lock:
        data = report(client, headers)
        lock.assert_called_once()
    [row] = data["recurring"]["series"]
    assert row["skipped"] == row["missed"] == 0
    assert data["timezone"] == west
    assert data["tasks"][0]["due_date"] == str(due)


def test_backdating_new_series_on_old_task_does_not_invent_prior_activity(
    client, headers, today, seed_tasks
):
    [key] = seed_tasks(1, created_at=datetime.now(UTC) - timedelta(days=20))
    start = today - timedelta(days=10)
    rule = {"frequency": "day", "overdue": "auto_skip", "remaining": 12}
    url = "/api/tasks/" + key
    client.patch(
        url, headers=headers, json={"due_date": str(start), "recurrence": rule}
    ).raise_for_status()

    [series] = report(client, headers)["recurring"]["series"]
    assert (series["skipped"], series["generated"]) == (1, 1)
    current = client.get(url, headers=headers).json()
    assert current["due_date"] == str(today)
    assert current["recurrence"]["remaining"] == 2


def test_auto_skip_batches_roll_back_and_preserve_final_skip(app, client, headers, today):
    start = today - timedelta(days=260)
    ongoing = create(client, headers, start, overdue="auto_skip", remaining=262)
    ended = create(client, headers, start, overdue="auto_skip", remaining=260)
    with app.state.session_factory.begin() as session:
        engine = session.get_bind()
        session.execute(update(Task).values(created_at=datetime.now(UTC) - timedelta(days=261)))

    batches = 0

    @event.listens_for(engine, "before_cursor_execute")
    def interrupt(_conn, _cursor, statement, _params, _context, many):
        nonlocal batches
        if many and statement.startswith("UPDATE tasks"):
            batches += 1
            if batches == 2:
                raise RuntimeError("interrupted auto skip")

    try:
        with pytest.raises(RuntimeError, match="interrupted auto skip"):
            report(client, headers)
    finally:
        event.remove(engine, "before_cursor_execute", interrupt)
    with app.state.session_factory() as session:
        assert session.scalars(select(Task.due_date)).all() == [start, start]
    data = report(client, headers)
    rows = {row["id"]: row for row in data["recurring"]["series"]}
    assert rows[ongoing["series_id"]]["generated"] == 260
    assert rows[ended["series_id"]]["generated"] == 259
    assert all(row["skipped"] == 260 for row in rows.values())
    assert client.get(path(ended), headers=headers).status_code == 404
    current = client.get(path(ongoing), headers=headers).json()
    assert current["due_date"] == str(today)
    assert current["recurrence"]["remaining"] == 2
