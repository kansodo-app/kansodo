from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from sqlalchemy import text


def test_workspace_edit_preserves_tasks_counts_and_preference(client, headers, create_workspace):
    workspace = create_workspace("Work")
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Keep this task", "workspace_id": workspace["id"]},
    ).json()
    client.patch(
        "/api/account/preferences",
        headers=headers,
        json={"preferred_workspace_id": workspace["id"]},
    ).raise_for_status()
    response = client.patch(
        f"/api/workspaces/{workspace['id']}",
        headers=headers,
        json={"name": "  Projects  ", "color": "ocean", "icon": "goals"},
    )
    assert response.status_code == 200
    saved = response.json()
    assert saved == {
        **workspace,
        "name": "Projects",
        "color": "ocean",
        "icon": "goals",
        "open_count": 1,
    }
    assert saved in client.get("/api/workspaces", headers=headers).json()
    assert client.get(f"/api/tasks/{task['id']}", headers=headers).json() == task
    assert (
        client.get("/api/account/preferences", headers=headers).json()["preferred_workspace_id"]
        == workspace["id"]
    )
    # Keeping the current name, including a case-only change, is valid.
    assert (
        client.patch(
            f"/api/workspaces/{workspace['id']}", headers=headers, json={"name": "projects"}
        ).status_code
        == 200
    )
    primary = next(
        item for item in client.get("/api/workspaces", headers=headers).json() if item["is_primary"]
    )
    changed = client.patch(
        f"/api/workspaces/{primary['id']}",
        headers=headers,
        json={"name": "Home", "color": "mint", "icon": "nature"},
    )
    assert changed.status_code == 200
    assert changed.json()["is_primary"] is True


def test_workspace_edit_validates_fields_and_duplicate_names(client, headers, create_workspace):
    workspace = create_workspace("Work")
    path = f"/api/workspaces/{workspace['id']}"
    assert client.patch(path, headers=headers, json={"name": "PERSONAL"}).status_code == 409
    for payload in [
        {"name": " "},
        {"name": "x" * 61},
        {"name": None},
        {"color": None},
        {"icon": None},
        {"color": "unknown"},
        {"icon": "unknown"},
        {"owner_id": "bob"},
        {"is_primary": True},
        {"id": str(uuid4())},
    ]:
        assert client.patch(path, headers=headers, json=payload).status_code == 422
    assert workspace in client.get("/api/workspaces", headers=headers).json()


@pytest.mark.parametrize("explicit_destination", [False, True])
def test_workspace_delete_moves_all_tasks_and_updates_preference_atomically(
    client, headers, create_workspace, token, explicit_destination
):
    source = create_workspace("Source")
    primary = next(
        item for item in client.get("/api/workspaces", headers=headers).json() if item["is_primary"]
    )
    target = create_workspace("Destination") if explicit_destination else primary
    existing = client.post(
        "/api/tasks", headers=headers, json={"title": "Already here", "workspace_id": target["id"]}
    ).json()
    moved = []
    for completed in [False, True]:
        task = client.post(
            "/api/tasks",
            headers=headers,
            json={
                "title": f"Task {completed}",
                "description": "Keep this description",
                "priority": "high",
                "due_date": "2030-01-01",
                "workspace_id": source["id"],
            },
        ).json()
        if completed:
            task = client.patch(
                f"/api/tasks/{task['id']}", headers=headers, json={"completed": True}
            ).json()
        moved.append(task)
    other = {"Authorization": f"Bearer {token('bob')}"}
    foreign = client.post("/api/tasks", headers=other, json={"title": "Other user's task"}).json()
    client.patch(
        "/api/account/preferences", headers=headers, json={"preferred_workspace_id": source["id"]}
    ).raise_for_status()
    params = {"destination_workspace_id": target["id"]} if explicit_destination else {}
    response = client.delete(f"/api/workspaces/{source['id']}", headers=headers, params=params)
    assert response.status_code == 204
    assert response.content == b""
    remaining = client.get("/api/workspaces", headers=headers).json()
    assert source["id"] not in {item["id"] for item in remaining}
    assert next(item for item in remaining if item["id"] == target["id"])["open_count"] == 2
    for original in moved:
        saved = client.get(f"/api/tasks/{original['id']}", headers=headers).json()
        assert saved["workspace_id"] == target["id"]
        assert {
            key: value for key, value in saved.items() if key not in {"workspace_id", "updated_at"}
        } == {
            key: value
            for key, value in original.items()
            if key not in {"workspace_id", "updated_at"}
        }
    assert client.get(f"/api/tasks/{existing['id']}", headers=headers).json() == existing
    assert client.get(f"/api/tasks/{foreign['id']}", headers=other).json() == foreign
    assert (
        client.get("/api/account/preferences", headers=headers).json()["preferred_workspace_id"]
        == target["id"]
    )
    assert (
        client.get("/api/tasks", headers=headers, params={"workspace_id": source["id"]}).status_code
        == 404
    )


def test_blocked_workspace_deletion_rolls_back_task_moves_and_preferences(
    app, client, headers, create_workspace, short_lock_timeout
):
    source = create_workspace("Source")
    task = client.post(
        "/api/tasks", headers=headers, json={"title": "Keep me", "workspace_id": source["id"]}
    ).json()
    preferences = client.patch(
        "/api/account/preferences", headers=headers, json={"preferred_workspace_id": source["id"]}
    ).json()
    assert preferences["preferred_workspace_id"] == source["id"]
    path = f"/api/workspaces/{source['id']}"
    with app.state.session_factory() as blocker:
        # Allow the bulk moves, but prevent the final DELETE from committing.
        blocker.execute(
            text("SELECT id FROM workspaces WHERE id = :id FOR KEY SHARE"), {"id": source["id"]}
        )
        assert client.delete(path, headers=headers).status_code == 503
    assert client.get(f"/api/tasks/{task['id']}", headers=headers).json() == task
    assert client.get("/api/account/preferences", headers=headers).json() == preferences
    assert {**source, "open_count": 1} in client.get("/api/workspaces", headers=headers).json()
    assert client.delete(path, headers=headers).status_code == 204


def test_workspace_management_enforces_ownership_and_keeps_primary(
    client, headers, create_workspace, token
):
    source = create_workspace("Source")
    primary = next(
        item for item in client.get("/api/workspaces", headers=headers).json() if item["is_primary"]
    )
    other = {"Authorization": f"Bearer {token('bob')}"}
    foreign = create_workspace("Foreign", auth=other)
    task = client.post(
        "/api/tasks", headers=headers, json={"title": "Private", "workspace_id": source["id"]}
    ).json()
    for unavailable in [foreign["id"], str(uuid4())]:
        assert (
            client.patch(
                f"/api/workspaces/{unavailable}", headers=headers, json={"name": "Intruder"}
            ).status_code
            == 404
        )
        assert client.delete(f"/api/workspaces/{unavailable}", headers=headers).status_code == 404
        assert (
            client.delete(
                f"/api/workspaces/{source['id']}",
                headers=headers,
                params={"destination_workspace_id": unavailable},
            ).status_code
            == 404
        )
    assert (
        client.delete(
            f"/api/workspaces/{source['id']}",
            headers=headers,
            params={"destination_workspace_id": source["id"]},
        ).status_code
        == 422
    )
    assert (
        client.delete(
            f"/api/workspaces/{source['id']}",
            headers=headers,
            params={"destination_workspace_id": "invalid"},
        ).status_code
        == 422
    )
    assert client.delete(f"/api/workspaces/{primary['id']}", headers=headers).status_code == 409
    assert client.get(f"/api/tasks/{task['id']}", headers=headers).json() == task
    assert any(
        item["id"] == source["id"] for item in client.get("/api/workspaces", headers=headers).json()
    )


def test_workspace_delete_keeps_an_unrelated_preference(client, headers, create_workspace):
    source = create_workspace("Source")
    favorite = create_workspace("Favorite")
    client.patch(
        "/api/account/preferences", headers=headers, json={"preferred_workspace_id": favorite["id"]}
    ).raise_for_status()
    assert client.delete(f"/api/workspaces/{source['id']}", headers=headers).status_code == 204
    assert (
        client.get("/api/account/preferences", headers=headers).json()["preferred_workspace_id"]
        == favorite["id"]
    )


def test_workspace_deletion_serializes_with_task_creation(client, headers, create_workspace):
    source = create_workspace("Source")
    with ThreadPoolExecutor(max_workers=2) as executor:
        deletion = executor.submit(
            client.delete, f"/api/workspaces/{source['id']}", headers=headers
        )
        creation = executor.submit(
            client.post,
            "/api/tasks",
            headers=headers,
            json={"title": "Concurrent task", "workspace_id": source["id"]},
        )
        deleted, created = deletion.result(), creation.result()
    assert deleted.status_code == 204
    assert created.status_code in {201, 404}
    if created.status_code == 201:
        saved = client.get(f"/api/tasks/{created.json()['id']}", headers=headers).json()
        primary = next(
            item
            for item in client.get("/api/workspaces", headers=headers).json()
            if item["is_primary"]
        )
        assert saved["workspace_id"] == primary["id"]
        assert saved["title"] == "Concurrent task"
    else:
        assert client.get("/api/tasks", headers=headers).json()["total"] == 0


def test_concurrent_workspace_renames_keep_names_unique(client, headers, create_workspace):
    workspaces = [create_workspace(name) for name in ["First", "Second"]]
    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(
            executor.map(
                lambda workspace: client.patch(
                    f"/api/workspaces/{workspace['id']}",
                    headers=headers,
                    json={"name": "Shared name"},
                ),
                workspaces,
            )
        )
    assert sorted(response.status_code for response in responses) == [200, 409]
    saved = {
        item["id"]: item["name"] for item in client.get("/api/workspaces", headers=headers).json()
    }
    for original, response in zip(workspaces, responses, strict=True):
        expected = "Shared name" if response.status_code == 200 else original["name"]
        assert saved[original["id"]] == expected


def test_workspace_deletion_redirects_future_occurrences_after_a_one_time_move(
    client, headers, create_workspace
):
    source = create_workspace("Original")
    destination = create_workspace("Destination")
    temporary = create_workspace("Just this time")
    response = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Weekly report",
            "workspace_id": source["id"],
            "due_date": "2099-01-01",
            "recurrence": {"frequency": "week", "remaining": 2},
        },
    )
    assert response.status_code == 201
    task = response.json()
    path = f"/api/tasks/{task['id']}"
    client.patch(
        path,
        headers=headers,
        json={"scope": "one", "workspace_id": temporary["id"], "title": "Special report"},
    ).raise_for_status()
    client.delete(
        f"/api/workspaces/{source['id']}",
        headers=headers,
        params={"destination_workspace_id": destination["id"]},
    ).raise_for_status()

    completed = client.patch(path, headers=headers, json={"completed": True})
    assert completed.status_code == 200
    assert completed.json()["workspace_id"] == temporary["id"]
    assert completed.json()["title"] == "Special report"
    page = client.get("/api/tasks", headers=headers, params={"workspace_id": destination["id"]})
    [successor] = page.json()["items"]
    assert successor["series_id"] == task["series_id"]
    assert successor["title"] == task["title"]
    assert successor["due_date"] == "2099-01-08"
    assert successor["completed"] is False
