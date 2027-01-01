import json
from uuid import UUID, uuid4

import httpx2
import pytest
from api_helpers import MANAGE, TASKS, create_token, request_deletion
from fastapi import HTTPException
from kansodo.api.auth import CurrentUser
from kansodo.api.dependencies import lock_account
from kansodo.db.models import (
    AccountDeletion,
    AccountPreferences,
    DeletedAccount,
    PersonalToken,
    ReminderDelivery,
    Tag,
    Task,
    TaskActivity,
    TaskTag,
    TaskUndo,
    TokenActivity,
    TokenUsage,
    Workspace,
)
from sqlalchemy import event, insert, select
from sqlalchemy.exc import IntegrityError, OperationalError


def test_preferences_persist_and_are_private(client, headers, token, subtests):
    defaults = {
        "preferred_workspace_id": None,
        "email_reminders": True,
        "email_workspace": True,
        "email_priority": True,
        "email_tags": False,
        "email_description": False,
        "default_timed_reminder": None,
        "default_all_day_reminder": None,
        "default_view": "all",
        "theme": "light",
        "default_sort": "newest",
        "default_priority": "medium",
        "timezone": "UTC",
        "week_starts_on": "sunday",
        "default_overdue": "skip",
        "working_days": [0, 1, 2, 3, 4],
        "time_format": "24h",
        "date_format": "MMM D, YYYY",
        "list_density": "comfortable",
        "show_description_preview": True,
        "show_tags": True,
        "sidebar_order": ["all", "today", "upcoming", "overdue", "completed", "analytics"],
        "hidden_sidebar_views": [],
        "hidden_task_counts": [],
    }
    assert client.get("/api/account/preferences", headers=headers).json() == defaults
    saved = {
        "preferred_workspace_id": None,
        "email_reminders": False,
        "email_workspace": False,
        "email_priority": False,
        "email_tags": True,
        "email_description": True,
        "default_timed_reminder": 15,
        "default_all_day_reminder": {"days_before": 1, "time": "08:30"},
        "default_view": "overdue",
        "theme": "dark",
        "default_sort": "due",
        "default_priority": "high",
        "timezone": "America/New_York",
        "week_starts_on": "monday",
        "default_overdue": "catch_up",
        "working_days": [0, 1, 2, 3, 6],
        "time_format": "12h",
        "date_format": "DD/MM/YYYY",
        "list_density": "compact",
        "show_description_preview": False,
        "show_tags": False,
        "sidebar_order": ["today", "all", "completed", "overdue", "analytics", "upcoming"],
        "hidden_sidebar_views": ["completed", "analytics"],
        "hidden_task_counts": ["today"],
    }
    response = client.patch("/api/account/preferences", headers=headers, json=saved)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert client.get("/api/account/preferences", headers=headers).json() == saved
    assert (
        client.get(
            "/api/account/preferences", headers={"Authorization": f"Bearer {token('bob')}"}
        ).json()
        == defaults
    )
    assert client.patch(
        "/api/account/preferences", headers=headers, json={"default_priority": "low"}
    ).json() == {**saved, "default_priority": "low"}
    for payload in [
        {"default_view": "bad"},
        {"email_reminders": "false"},
        {"default_timed_reminder": -1},
        {"default_all_day_reminder": {"days_before": 0, "time": "08:60"}},
        {"sidebar_order": ["today"]},
        {"sidebar_order": ["all", "all", "upcoming", "overdue", "completed", "analytics"]},
        {"sidebar_order": ["all", "today", "upcoming", "overdue", "completed", "unknown"]},
        {"hidden_sidebar_views": ["unknown"]},
        {"hidden_sidebar_views": ["all", "today", "upcoming", "overdue", "completed"]},
        {"hidden_task_counts": ["analytics"]},
        {"default_priority": None},
        {"owner_id": "bob"},
        {"timezone": "not/a_timezone"},
        {"timezone": "../UTC"},
        {"timezone": None},
        {"timezone": ""},
        {"working_days": []},
        {"working_days": [7]},
        {"default_overdue": "unknown"},
        {"week_starts_on": "someday"},
        {"week_starts_on": None},
        {"time_format": "bad"},
        {"time_format": None},
        {"date_format": "bad"},
        {"date_format": None},
        {"list_density": "dense"},
        {"list_density": None},
        {"theme": "invalid"},
        {"show_description_preview": "invalid"},
        {"show_description_preview": None},
    ]:
        with subtests.test(payload=payload):
            response = client.patch("/api/account/preferences", headers=headers, json=payload)
            assert response.status_code == 422
    assert client.get("/api/account/preferences", headers=headers).json() == {
        **saved,
        "default_priority": "low",
    }


def test_first_login_saves_browser_timezone_once_and_respects_manual_changes(client, headers):
    path = "/api/account/preferences"
    pacific = {"timezone": "America/Los_Angeles"}
    assert (
        client.post(path, headers=headers, json=pacific).json()["timezone"] == pacific["timezone"]
    )
    assert client.get(path, headers=headers).json()["timezone"] == pacific["timezone"]
    other = {"timezone": "Europe/Paris"}
    assert client.post(path, headers=headers, json=other).json()["timezone"] == pacific["timezone"]
    client.patch(path, headers=headers, json={"timezone": "UTC"}).raise_for_status()
    assert client.post(path, headers=headers, json=pacific).json()["timezone"] == "UTC"


def test_first_login_keeps_utc_for_existing_tasks_without_preferences(client, headers):
    client.post("/api/tasks", headers=headers, json={"title": "Existing"}).raise_for_status()
    result = client.post(
        "/api/account/preferences", headers=headers, json={"timezone": "America/Los_Angeles"}
    )
    assert result.json()["timezone"] == "UTC"


def test_unsupported_browser_timezone_falls_back_to_utc(client, headers):
    path = "/api/account/preferences"
    result = client.post(path, headers=headers, json={"timezone": "Unknown/City"})
    assert result.json()["timezone"] == "UTC"
    assert client.get(path, headers=headers).json() == result.json()


def test_zone_missing_from_postgres_does_not_break_deadlines(client, headers, monkeypatch):
    path = "/api/account/preferences"
    client.patch(path, headers=headers, json={"timezone": "Europe/Paris"}).raise_for_status()
    # Simulate a newer zoneinfo release on the application server.
    monkeypatch.setattr("kansodo.schemas.ZoneInfo", lambda key: None)
    result = client.patch(path, headers=headers, json={"timezone": "Region/New_City"})
    assert result.status_code == 422
    assert client.get(path, headers=headers).json()["timezone"] == "Europe/Paris"
    client.get("/api/analytics", headers=headers).raise_for_status()


def test_partial_preferences_start_with_defaults_and_preserve_each_week_start(client, headers):
    response = client.patch(
        "/api/account/preferences", headers=headers, json={"default_sort": "due"}
    )
    assert response.status_code == 200
    assert response.json()["week_starts_on"] == "sunday"
    assert response.json()["list_density"] == "comfortable"
    assert response.json()["show_description_preview"] is True
    for day in ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]:
        response = client.patch(
            "/api/account/preferences", headers=headers, json={"week_starts_on": day}
        )
        assert response.status_code == 200
        assert response.json()["week_starts_on"] == day
        assert (
            client.get("/api/account/preferences", headers=headers).json()["week_starts_on"] == day
        )
        response = client.patch(
            "/api/account/preferences", headers=headers, json={"default_sort": "priority"}
        )
        assert response.status_code == 200
        assert response.json()["week_starts_on"] == day


def test_preferred_workspace_is_private_validated_and_can_be_cleared(
    client, headers, token, create_workspace
):
    work = create_workspace()
    other = {"Authorization": f"Bearer {token('bob')}"}
    foreign = create_workspace("Other work", auth=other)
    response = client.patch(
        "/api/account/preferences", headers=headers, json={"preferred_workspace_id": work["id"]}
    )
    assert response.status_code == 200
    assert response.json()["preferred_workspace_id"] == work["id"]
    assert (
        client.get("/api/account/preferences", headers=headers).json()["preferred_workspace_id"]
        == work["id"]
    )
    assert (
        client.get("/api/account/preferences", headers=other).json()["preferred_workspace_id"]
        is None
    )
    saved = client.patch(
        "/api/account/preferences", headers=headers, json={"default_sort": "due"}
    ).json()
    assert saved["preferred_workspace_id"] == work["id"]
    for value, status in [(foreign["id"], 404), (str(uuid4()), 404), ("invalid", 422)]:
        result = client.patch(
            "/api/account/preferences",
            headers=headers,
            json={"preferred_workspace_id": value, "default_view": "completed"},
        )
        assert result.status_code == status
        assert client.get("/api/account/preferences", headers=headers).json() == saved
    result = client.patch(
        "/api/account/preferences", headers=headers, json={"preferred_workspace_id": None}
    )
    assert result.status_code == 200
    assert result.json()["preferred_workspace_id"] is None
    assert result.json()["default_sort"] == "due"


def test_database_rejects_another_accounts_preferred_workspace(app, create_workspace):
    work = create_workspace("Private work")
    with app.state.session_factory() as session:
        session.add(AccountPreferences(owner_id="bob", preferred_workspace_id=UUID(work["id"])))
        with pytest.raises(IntegrityError) as failure:
            session.commit()
        assert failure.value.orig.diag.constraint_name == "fk_preferences_preferred_workspace_owner"


def test_export_contains_all_own_tasks_and_workspaces_only(
    client, headers, token, create_workspace, seed_tasks, create_tag
):
    workspace = create_workspace(color="lavender", icon="book")
    # A backup must not silently truncate at either the default or maximum page size.
    seeded_ids = seed_tasks(501)
    create_tag("Private", auth={"Authorization": f"Bearer {token('bob')}"})
    active = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Work task", "workspace_id": workspace["id"]},
    ).json()
    mine = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Private task",
            "description": "Description",
            "priority": "high",
            "due_date": "2030-01-02",
        },
    ).json()
    completed = client.patch(
        f"/api/tasks/{mine['id']}", headers=headers, json={"completed": True}
    ).json()
    client.post(
        "/api/tasks",
        headers={"Authorization": f"Bearer {token('bob')}"},
        json={"title": "Someone else's task"},
    ).raise_for_status()
    response = client.get("/api/account/export", headers=headers)
    assert response.headers["cache-control"] == "no-store"
    assert "attachment" in response.headers["content-disposition"]
    data = response.json()
    assert data["version"] == 2
    assert data["tags"] == []
    assert data["exported_at"].endswith("Z")
    tasks = {item["id"]: item for item in data["tasks"]}
    assert len(tasks) == len(data["tasks"])
    assert set(tasks) == {*seeded_ids, active["id"], completed["id"]}
    assert tasks[active["id"]] == active
    assert tasks[completed["id"]] == completed
    assert len(data["workspaces"]) == 2
    assert {item["id"] for item in data["workspaces"]} == {
        workspace["id"],
        mine["workspace_id"],
    }
    exported_workspace = next(item for item in data["workspaces"] if item["id"] == workspace["id"])
    assert exported_workspace == {
        key: value for key, value in workspace.items() if key != "open_count"
    }
    assert all("owner_id" not in item for item in data["tasks"] + data["workspaces"])


TIMED_TASK = {"due_date": "2099-01-01", "due_time": "10:00", "reminder": 15}
# List responses also include the calculated UTC delivery time.
REMINDER_AT = "2099-01-01T09:45:00Z"


def use_personal_token(client, headers):
    auth, issued = create_token(client, headers)
    assert client.get(TASKS, headers=auth).status_code == 200
    assert client.get(MANAGE + "/activity", headers=headers).json()[0]["token_id"] == issued["id"]
    assert client.get(MANAGE + "/usage/history", headers=headers).json()["series"]
    return auth


@pytest.mark.parametrize(
    "decision, status, message",
    [
        ("rejected", 400, "Your current password is incorrect."),
        ("limited", 429, "Too many attempts. Please wait before trying again."),
    ],
)
def test_refused_account_deletion_restores_access(
    client,
    headers,
    app,
    deletion_transport,
    create_tag,
    caplog,
    owner_id,
    decision,
    status,
    message,
):
    personal = use_personal_token(client, headers)
    tag = create_tag("Keep")
    task = client.post(
        "/api/tasks", headers=headers, json={"title": "Keep me", "tag_ids": [tag], **TIMED_TASK}
    ).json()
    expected = [{**task, "reminder_at": REMINDER_AT}]
    assert task["tag_ids"] == [tag]
    client.patch(
        "/api/account/preferences", headers=headers, json={"default_priority": "high"}
    ).raise_for_status()
    before = client.get("/api/analytics", headers=headers).json()
    assert before["days"][0]["created"] == 1
    upstream = deletion_transport(decision, "closed")
    response = request_deletion(client, headers, password="wrong")
    assert response.status_code == status
    assert response.json()["detail"] == message
    assert "wrong" not in caplog.text
    assert upstream.call_count == 2
    assert client.get("/api/analytics", headers=headers).json() == before
    assert client.get("/api/tasks", headers=headers).json()["items"] == expected
    assert (
        client.get("/api/account/preferences", headers=headers).json()["default_priority"] == "high"
    )
    with app.state.session_factory() as session:
        assert session.get(DeletedAccount, owner_id) is None
        [job] = session.scalars(select(ReminderDelivery))
        assert str(job.task_id) == task["id"]
        assert job.status == "pending" and job.next_attempt == job.scheduled_at
    assert client.get("/api/v1/tasks", headers=personal).json()["items"] == expected


@pytest.mark.parametrize("status", [200, 202, 401, 404, 503])
def test_unconfirmed_authorization_preserves_data_but_denies_access(
    client, headers, app, status, capture_requests, caplog, owner_id
):
    personal = use_personal_token(client, headers)
    task = client.post(
        "/api/tasks", headers=headers, json={"title": "Keep me", **TIMED_TASK}
    ).json()
    upstream = capture_requests(
        app.state.account_service, httpx2.Response(status, json={"detail": "private"})
    )
    response = request_deletion(client, headers)
    assert response.status_code == 503
    assert "private" not in response.text + caplog.text
    with app.state.session_factory() as session:
        job = session.get(AccountDeletion, UUID(response.json()["reference"]))
        assert job.owner_id == owner_id and job.state == "authorizing"
        assert session.get(Task, UUID(task["id"]))
        assert session.scalar(select(ReminderDelivery)).status == "pending"
        with pytest.raises(HTTPException) as error:
            lock_account(session, CurrentUser(owner_id, owner_id))
        assert error.value.status_code == 401
    assert client.get("/api/tasks", headers=headers).status_code == 401
    assert client.get("/api/v1/tasks", headers=personal).status_code == 401
    assert (
        client.post("/api/account/tokens", headers=headers, json={"name": "No"}).status_code == 401
    )
    assert request_deletion(client, headers).status_code == 401
    upstream.assert_called_once()


def test_delete_removes_only_own_data_and_rejects_old_tokens(
    client, headers, token, app, deletion_transport, create_workspace, create_tag, owner_id
):
    other_headers = {"Authorization": f"Bearer {token('bob')}"}
    personal = use_personal_token(client, headers)
    other_personal = use_personal_token(client, other_headers)
    tag = create_tag("Delete")
    other_tag = create_tag("Keep", auth=other_headers)
    task = client.post(
        "/api/tasks", headers=headers, json={"title": "Delete me", "tag_ids": [tag]}
    ).json()
    client.patch(
        f"/api/tasks/{task['id']}",
        headers=headers,
        params={"undo_id": str(uuid4())},
        json={"completed": True},
    ).raise_for_status()
    with app.state.session_factory() as session:
        assert session.get(TaskUndo, owner_id) is not None
    workspace = create_workspace()
    client.post(
        "/api/tasks",
        headers=headers,
        json={
            **TIMED_TASK,
            "title": "Delete my work task",
            "workspace_id": workspace["id"],
        },
    ).raise_for_status()
    other = client.post(
        "/api/tasks",
        headers=other_headers,
        json={"title": "Keep me", "tag_ids": [other_tag], **TIMED_TASK},
    ).json()
    expected = [{**other, "reminder_at": REMINDER_AT}]
    assert other["tag_ids"] == [other_tag]
    with app.state.session_factory() as session:
        assert set(session.scalars(select(ReminderDelivery.owner_id))) == {owner_id, "bob"}
    client.patch(
        "/api/account/preferences",
        headers=headers,
        json={
            "default_sort": "priority",
            "preferred_workspace_id": workspace["id"],
        },
    ).raise_for_status()
    upstream = deletion_transport("approved", "approved", "completed", "absent", run_worker=True)
    payload = {"current_password": "private", "confirmation": "DELETE"}
    for invalid in [
        {"current_password": "private"},
        {**payload, "confirmation": "delete"},
        {**payload, "user_id": "bob"},
    ]:
        assert (
            client.request("DELETE", "/api/account", headers=headers, json=invalid).status_code
            == 422
        )
    upstream.assert_not_called()
    assert (
        client.request("DELETE", "/api/account", headers=headers, json=payload).status_code == 204
    )
    assert upstream.call_count == 4
    request = upstream.call_args_list[0].args[0]
    assert request.method == "POST"
    assert request.url.path == "/realms/kansodo/kansodo-account/deletion/authorize"
    assert request.headers["Authorization"] == headers["Authorization"]
    assert not request.url.query
    body = json.loads(request.content)
    assert body["currentPassword"] == "private" and body["confirmation"] == "DELETE"
    assert body["subject"] == owner_id
    for call in upstream.call_args_list[1:]:
        assert "Authorization" not in call.args[0].headers
        assert b"private" not in call.args[0].content
    with app.state.session_factory() as session:
        assert session.scalars(select(Task).where(Task.owner_id == owner_id)).all() == []
        assert session.get(TaskUndo, owner_id) is None
        for model in (PersonalToken, TokenActivity, TokenUsage, ReminderDelivery):
            assert session.scalar(select(model).where(model.owner_id == owner_id)) is None
            assert session.scalar(select(model).where(model.owner_id == "bob")) is not None
        assert session.scalar(select(Tag).where(Tag.owner_id == owner_id)) is None
        assert session.scalar(select(TaskActivity).where(TaskActivity.owner_id == owner_id)) is None
        assert session.scalar(select(TaskActivity).where(TaskActivity.owner_id == "bob"))
        assert session.get(AccountPreferences, owner_id) is None
        assert session.scalars(select(Workspace).where(Workspace.owner_id == owner_id)).all() == []
        assert session.get(Workspace, UUID(other["workspace_id"])) is not None
        # A request authenticated before deletion cannot recreate data after it.
        with pytest.raises(HTTPException) as error:
            lock_account(session, CurrentUser(id=owner_id, username=owner_id))
        assert error.value.status_code == 401
    for path in [
        "/api/account",
        "/api/tasks",
        "/api/workspaces",
        "/api/tags",
        "/api/account/export",
        "/api/analytics",
        "/api/task-history?start=2026-03-01&end=2026-03-01",
        "/api/account/preferences",
    ]:
        assert client.get(path, headers=headers).status_code == 401
    assert client.post("/api/tasks", headers=headers, json={"title": "Revive"}).status_code == 401
    assert (
        client.post("/api/workspaces", headers=headers, json={"name": "Revive"}).status_code == 401
    )
    assert client.get("/api/tasks", headers=other_headers).json()["items"] == expected
    assert client.get("/api/v1/tasks", headers=personal).status_code == 401
    assert client.get("/api/v1/tasks", headers=other_personal).json()["items"] == expected


def test_revoked_or_unconfirmed_session_cannot_read_export_or_modify_tasks(
    client, app, headers, capture_requests, subtests
):
    task = client.post("/api/tasks", headers=headers, json={"title": "Keep me"}).json()
    path = f"/api/tasks/{task['id']}"
    account = app.state.account_service
    # Exercise the real session check, including its strict 204 requirement.
    del account.check_session
    for method, route, data, upstream_status, expected in [
        ("GET", "/api/tasks", None, 401, 401),
        ("GET", "/api/account/export", None, 401, 401),
        ("PATCH", path, {"completed": True}, 401, 401),
        ("DELETE", path, None, 401, 401),
        ("DELETE", path, None, 200, 502),
    ]:
        with subtests.test(method=method, route=route, status=upstream_status):
            upstream = capture_requests(
                account, httpx2.Response(upstream_status, json={"pending": True})
            )
            response = client.request(method, route, headers=headers, json=data)
            assert response.status_code == expected
            assert response.headers["cache-control"] == "no-store"
            assert task["title"] not in response.text
            upstream.assert_called_once()
            request = upstream.call_args.args[0]
            assert (request.method, request.url.path) == (
                "GET",
                "/realms/kansodo/kansodo-account/active",
            )
            assert request.headers["Authorization"] == headers["Authorization"]
    capture_requests(account, httpx2.Response(204))
    assert client.get(path, headers=headers).json() == task


def test_unconfigured_deletion_neither_sends_credentials_nor_locks_the_account(
    client, headers, app, settings, capture_requests, seed_tasks
):
    [task] = seed_tasks(1)
    settings.deletion_api_secret = None
    upstream = capture_requests(app.state.account_service)
    response = request_deletion(client, headers)
    assert response.status_code == 503
    assert response.json() == {"detail": "Account deletion is temporarily unavailable."}
    upstream.assert_not_called()
    assert client.get("/api/tasks/" + task, headers=headers).json()["id"] == task
    with app.state.session_factory() as session:
        assert session.scalar(select(AccountDeletion)) is None


def test_deletion_does_not_contact_provider_without_durable_block(
    client, app, headers, capture_requests, monkeypatch, caplog
):
    upstream = capture_requests(app.state.account_service, httpx2.Response(204))

    def fail_commit(session):
        raise OperationalError("private SQL", {}, OSError("private details"))

    monkeypatch.setattr(app.state.session_factory.class_, "commit", fail_commit)
    response = request_deletion(client, headers, password="private password")
    assert response.status_code == 503
    upstream.assert_not_called()
    assert "private" not in caplog.text
    assert headers["Authorization"] not in caplog.text


def test_export_uses_one_snapshot_for_tags_and_tasks(app, client, headers, seed_tasks, owner_id):
    [task_id] = seed_tasks(1)
    engine = app.state.session_factory.kw["bind"]
    tag_id = uuid4()
    changed = False

    @event.listens_for(engine, "after_cursor_execute")
    def assign_tag(_conn, _cursor, statement, *_args):
        nonlocal changed
        if changed or "FROM tags" not in statement:
            return
        changed = True
        # Another tab creates and assigns a tag after the export read its catalog.
        with engine.begin() as writer:
            writer.execute(
                insert(Tag).values(id=tag_id, owner_id=owner_id, name="New", color="sage")
            )
            writer.execute(
                insert(TaskTag).values(
                    task_id=UUID(task_id), owner_id=owner_id, tag_id=tag_id, position=0
                )
            )

    try:
        response = client.get("/api/account/export", headers=headers)
        response.raise_for_status()
        assert changed
        assert response.json()["tags"] == []
        assert response.json()["tasks"][0]["tag_ids"] == []
    finally:
        event.remove(engine, "after_cursor_execute", assign_tag)
    assert client.get(f"/api/tasks/{task_id}", headers=headers).json()["tag_ids"] == [str(tag_id)]


def test_preference_initialization_and_updates_reject_mistyped_json(client, headers):
    path = "/api/account/preferences"
    assert (
        client.post(
            path, headers=headers, json={"timezone": "Asia/Tokyo", "typo": True}
        ).status_code
        == 422
    )
    for data in [{"show_tags": "yes"}, {"show_description_preview": 1}, {"working_days": [False]}]:
        assert client.patch(path, headers=headers, json=data).status_code == 422
    assert (
        client.post(path, headers=headers, json={"timezone": "Europe/Paris"}).json()["timezone"]
        == "Europe/Paris"
    )
