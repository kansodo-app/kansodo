from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import uuid4

import pytest
from sqlalchemy import text


def create(client, headers, remaining):
    data = {"title": "Water plants", "due_date": "2099-01-04"}
    if remaining:
        data["recurrence"] = {"frequency": "day", "remaining": remaining}
    response = client.post("/api/tasks", headers=headers, json=data)
    assert response.status_code == 201
    return "/api/tasks/" + response.json()["id"]


@pytest.mark.parametrize(
    "action,remaining",
    [
        ("complete", None),
        ("reopen", None),
        ("complete", 3),
        ("skip", 3),
        ("skip", 1),
        ("pause", 3),
        ("resume", 3),
        ("stop", 3),
    ],
)
def test_restore_task_and_activity(client, headers, app, token, action, remaining):
    path = create(client, headers, remaining)
    occurrence = {"scheduled_date": "2099-01-04"}
    if action == "resume":
        client.post(path + "/pause", headers=headers, json=occurrence).raise_for_status()
    if action == "reopen":
        client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    before = client.get(path, headers=headers).json()

    def history():
        with app.state.session_factory() as session:
            return session.execute(text("SELECT * FROM task_activity ORDER BY id")).all()

    events = history()
    key = str(uuid4())
    params = {"undo_id": key}
    if action in ("complete", "reopen", "stop"):
        payload = {"recurrence": None} if action == "stop" else {"completed": action == "complete"}
        result = client.patch(path, headers=headers, json=payload, params=params)
    else:
        if action == "skip":
            params.update(occurrence)
        result = client.post(
            path + "/" + action,
            headers=headers,
            json=occurrence if action == "pause" else None,
            params=params,
        )
    if action == "skip":
        assert result.status_code == 204
        current = client.get(path, headers=headers)
        if remaining == 1:
            assert current.status_code == 404
            assert client.get("/api/tasks", headers=headers).json()["counts"]["all"] == 0
        else:
            assert current.json()["scheduled_date"] == "2099-01-05"
    else:
        assert result.status_code == 200
        changed = result.json()
        if action in ("complete", "reopen"):
            assert changed["completed"] is (action == "complete")
        elif action == "stop":
            assert changed["recurrence"] is None
        else:
            assert changed["paused"] is (action == "pause")
    undo = "/api/tasks/undo/" + key
    assert client.post(undo, headers={"Authorization": f"Bearer {token('bob')}"}).status_code == 409
    assert client.post(undo, headers=headers).status_code == 204
    assert client.get(path, headers=headers).json() == before
    assert history() == events
    with app.state.session_factory() as session:
        assert session.scalar(text("SELECT count(*) FROM tasks")) == 1
    assert client.post(undo, headers=headers).status_code == 409


def test_undo_skip_restores_one_time_edits_without_changing_future_tasks(
    client, headers, create_tag, create_workspace
):
    tags = [create_tag("Zulu"), create_tag("Alpha")]
    original = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Report",
            "due_date": "2099-01-31",
            "recurrence": {"frequency": "month", "remaining": 2},
            "tag_ids": tags,
        },
    ).json()
    path = "/api/tasks/" + original["id"]
    changes = {
        "title": "Late report",
        "workspace_id": create_workspace()["id"],
        "due_date": "2099-02-03",
        "tag_ids": tags[1:],
    }
    edited = client.patch(path, headers=headers, json={**changes, "scope": "one"}).json()
    assert {key: edited[key] for key in changes} == changes
    undo_id = str(uuid4())
    params = {"scheduled_date": original["scheduled_date"], "undo_id": undo_id}
    assert client.post(path + "/skip", headers=headers, params=params).status_code == 204
    assert client.get(path, headers=headers).json()["due_date"] == "2099-02-28"
    assert client.post("/api/tasks/undo/" + undo_id, headers=headers).status_code == 204
    assert client.get(path, headers=headers).json() == edited

    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    [successor] = client.get("/api/tasks?status=open", headers=headers).json()["items"]
    assert successor["due_date"] == "2099-02-28"
    assert successor["recurrence"]["remaining"] == 1
    assert successor["title"] == original["title"]
    assert successor["workspace_id"] == original["workspace_id"]
    assert successor["tag_ids"] == tags


def complete_with_undo(client, headers, path):
    key = str(uuid4())
    result = client.patch(path, headers=headers, json={"completed": True}, params={"undo_id": key})
    assert result.status_code == 200
    assert result.json()["completed"] is True
    return "/api/tasks/undo/" + key


def test_concurrent_undo_restores_once_and_preserves_unrelated_activity(client, headers, app):
    path = create(client, headers, 3)
    undo = complete_with_undo(client, headers, path)
    unrelated = create(client, headers, None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post(undo, headers=headers), range(2)))
    assert sorted(response.status_code for response in responses) == [204, 409]
    tasks = client.get("/api/tasks", headers=headers).json()
    assert tasks["total"] == 2
    assert {"/api/tasks/" + task["id"] for task in tasks["items"]} == {path, unrelated}
    assert tasks["counts"]["active"] == 2
    with app.state.session_factory() as session:
        events = session.execute(text("SELECT task_id, kind FROM task_activity")).all()
    assert len(events) == 2
    assert {("/api/tasks/" + str(key), kind) for key, kind in events} == {
        (path, "created"),
        (unrelated, "created"),
    }


@pytest.mark.parametrize("edited", ["original", "successor"])
def test_undo_preserves_both_occurrences_after_an_edit(client, headers, edited):
    path = create(client, headers, 3)
    undo = complete_with_undo(client, headers, path)
    [successor] = client.get("/api/tasks?status=open", headers=headers).json()["items"]
    next_path = "/api/tasks/" + successor["id"]
    target = path if edited == "original" else next_path
    changed = client.patch(target, headers=headers, json={"title": "Changed"})
    assert changed.json()["title"] == "Changed"
    before = client.get("/api/tasks", headers=headers).json()["items"]
    assert len(before) == 2
    assert client.post(undo, headers=headers).status_code == 409
    assert client.get("/api/tasks", headers=headers).json()["items"] == before
    assert client.get(target, headers=headers).json() == changed.json()


def test_latest_undo_replaces_only_the_same_accounts_previous_action(client, headers, token):
    other = {"Authorization": f"Bearer {token('bob')}"}
    first = create(client, headers, None)
    stale = complete_with_undo(client, headers, first)
    theirs = create(client, other, None)
    independent = complete_with_undo(client, other, theirs)
    second = create(client, headers, None)
    latest = complete_with_undo(client, headers, second)

    assert client.post(stale, headers=headers).status_code == 409
    assert client.post(latest, headers=headers).status_code == 204
    assert client.post(independent, headers=other).status_code == 204
    assert client.get(first, headers=headers).json()["completed"] is True
    assert client.get(second, headers=headers).json()["completed"] is False
    assert client.get(theirs, headers=other).json()["completed"] is False


def test_undo_final_skip_respects_quota_and_can_be_retried(
    client, headers, small_task_quota, seed_tasks
):
    path = create(client, headers, 1)
    original = client.get(path, headers=headers).json()
    key = str(uuid4())
    undo = "/api/tasks/undo/" + key
    skipped = client.post(
        path + "/skip",
        headers=headers,
        params={"scheduled_date": original["scheduled_date"], "undo_id": key},
    )
    assert skipped.status_code == 204
    assert client.get(path, headers=headers).status_code == 404
    ids = seed_tasks(small_task_quota)
    assert client.post(undo, headers=headers).status_code == 409
    assert client.get(path, headers=headers).status_code == 404
    assert client.delete("/api/tasks/" + ids[0], headers=headers).status_code == 204
    assert client.post(undo, headers=headers).status_code == 204
    assert client.get(path, headers=headers).json() == original


@pytest.mark.parametrize("elapsed,expected", [(30, 204), (31, 409)])
def test_undo_remains_valid_through_thirty_seconds(client, headers, app, elapsed, expected):
    path = create(client, headers, None)
    undo = complete_with_undo(client, headers, path)
    with app.state.session_factory() as session:
        created = session.execute(text("SELECT created_at FROM task_undo")).scalar_one()
    with patch("kansodo.api.undo.utc_now", return_value=created + timedelta(seconds=elapsed)):
        assert client.post(undo, headers=headers).status_code == expected
    assert client.get(path, headers=headers).json()["completed"] is (expected == 409)


def test_stale_writes_cannot_replace_undo_for_a_tag_only_edit(client, headers, create_tag):
    path = create(client, headers, None)
    original = client.get(path, headers=headers).json()
    version = {"expected_updated_at": original["updated_at"]}
    key = str(uuid4())
    tag = create_tag("Garden")
    changed = client.patch(
        path, headers=headers, params={**version, "undo_id": key}, json={"tag_ids": [tag]}
    ).json()
    assert changed["tag_ids"] == [tag]
    assert changed["updated_at"] != original["updated_at"]
    stale = client.patch(
        path, headers=headers, params={**version, "undo_id": str(uuid4())}, json={"completed": True}
    )
    assert stale.status_code == 409
    assert client.delete(path, headers=headers, params=version).status_code == 409
    assert client.get(path, headers=headers).json() == changed
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 204
    assert client.get(path, headers=headers).json() == original


def test_undo_creation_removes_only_new_task_and_its_activity(client, headers, app, create_tag):
    source = create(client, headers, None)
    tag = create_tag("Garden")
    key = str(uuid4())
    result = client.post(
        "/api/tasks",
        headers=headers,
        params={"undo_id": key},
        json={"title": "Water plants", "tag_ids": [tag]},
    )
    result.raise_for_status()
    path = "/api/tasks/" + result.json()["id"]
    undo = "/api/tasks/undo/" + key
    assert client.post(undo, headers=headers).status_code == 204
    assert client.get(path, headers=headers).status_code == 404
    assert client.get(source, headers=headers).status_code == 200
    assert client.get("/api/tags", headers=headers).json()[0]["task_count"] == 0
    with app.state.session_factory() as session:
        assert session.scalar(text("SELECT count(*) FROM task_activity")) == 1
    assert client.post(undo, headers=headers).status_code == 409


def test_undo_creation_cannot_remove_a_later_edit(client, headers):
    key = str(uuid4())
    result = client.post(
        "/api/tasks", headers=headers, params={"undo_id": key}, json={"title": "Draft"}
    )
    path = "/api/tasks/" + result.json()["id"]
    client.patch(path, headers=headers, json={"title": "Revised"}).raise_for_status()
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 409
    assert client.get(path, headers=headers).json()["title"] == "Revised"


@pytest.mark.parametrize("remaining", [None, 3])
def test_undo_edit_restores_fields_tags_and_workspace(
    client, headers, create_tag, create_workspace, remaining
):
    path = create(client, headers, remaining)
    original_tag = create_tag("Garden")
    before = client.patch(
        path, headers=headers, json={"tag_ids": [original_tag], "scope": "future"}
    ).json()
    key = str(uuid4())
    payload = {
        "title": "Water trees",
        "workspace_id": create_workspace()["id"],
        "tag_ids": [create_tag("Outside")],
        "due_date": "2099-01-06",
        "recurrence": {"frequency": "week"},
    }
    edited = client.patch(path, headers=headers, params={"undo_id": key}, json=payload)
    edited.raise_for_status()
    saved = client.get(path, headers=headers).json()
    for field in ("title", "workspace_id", "tag_ids", "due_date"):
        assert saved[field] == payload[field]
    assert saved["recurrence"]["frequency"] == "week"
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 204
    assert client.get(path, headers=headers).json() == before
    assert client.get("/api/account/export", headers=headers).json()["tasks"] == [before]


def test_undo_edit_cannot_restore_a_permanently_deleted_series(client, headers):
    path = create(client, headers, 3)
    key = str(uuid4())
    client.patch(
        path, headers=headers, params={"undo_id": key}, json={"title": "Revised"}
    ).raise_for_status()
    client.delete(path, headers=headers).raise_for_status()
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 409
    assert client.get(path, headers=headers).status_code == 404


@pytest.mark.parametrize("resource", ["tag", "workspace"])
def test_undo_cannot_restore_a_deleted_assignment(
    client, headers, token, create_tag, create_workspace, resource
):
    # The removed assignment exists only in the undo snapshot.
    if resource == "tag":
        tag = create_tag("Garden")
        field, value = "tag_ids", [tag]
        target = "/api/tags/" + tag
    else:
        field, value = "workspace_id", create_workspace()["id"]
        target = "/api/workspaces/" + value
    path = create(client, headers, None)
    original = client.get(path, headers=headers).json()
    assigned = client.patch(path, headers=headers, json={field: value}).json()
    assert assigned[field] == value
    key = str(uuid4())
    saved = client.patch(
        path, headers=headers, params={"undo_id": key}, json={field: original[field]}
    ).json()
    assert saved[field] == original[field]

    other = {"Authorization": f"Bearer {token('bob')}"}
    independent = complete_with_undo(client, other, create(client, other, None))
    assert client.delete(target, headers=headers).status_code == 204
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 409
    assert client.get(path, headers=headers).json() == saved
    assert client.post(independent, headers=other).status_code == 204


@pytest.fixture
def backdated_task():
    # Freeze the account clock for both the write and the following reconciliation.
    with patch("kansodo.api.dependencies.datetime") as clock:
        clock.now.side_effect = datetime(2027, 1, 3, 12, tzinfo=UTC).astimezone
        yield {
            "title": "Daily walk",
            "due_date": "2027-01-01",
            "recurrence": {"frequency": "day", "overdue": "auto_skip"},
        }


@pytest.mark.parametrize("remaining", [1, 5])
@pytest.mark.parametrize("action", ["create", "edit"])
def test_undo_backdated_auto_skip_after_list_refresh(
    client, headers, app, remaining, action, backdated_task
):
    key = str(uuid4())
    task = backdated_task
    task["recurrence"]["remaining"] = remaining
    if action == "edit":
        path = create(client, headers, None)
        before = client.get(path, headers=headers).json()
        response = client.patch(path, headers=headers, json=task, params={"undo_id": key})
    else:
        response = client.post("/api/tasks", headers=headers, json=task, params={"undo_id": key})
    response.raise_for_status()
    items = client.get("/api/tasks", headers=headers).json()["items"]
    if remaining == 1:
        assert not items
    else:
        assert items[0]["recurrence"]["remaining"] == 3
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 204
    assert client.get("/api/tasks", headers=headers).json()["items"] == (
        [before] if action == "edit" else []
    )
    with app.state.session_factory() as session:
        assert session.scalar(text("SELECT count(*) FROM task_activity")) == int(action == "edit")


def test_auto_skip_does_not_revive_undo_after_an_intervening_edit(client, headers, backdated_task):
    key = str(uuid4())
    task = client.post(
        "/api/tasks", headers=headers, params={"undo_id": key}, json=backdated_task
    ).json()
    path = "/api/tasks/" + task["id"]
    revision = {"title": "Revised", "scope": "future"}
    assert client.patch(path, headers=headers, json=revision).status_code == 409
    [advanced] = client.get("/api/tasks", headers=headers).json()["items"]
    assert advanced["scheduled_date"] == "2027-01-03"
    client.patch(path, headers=headers, json=revision).raise_for_status()
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 409
    assert client.get(path, headers=headers).json()["title"] == "Revised"
