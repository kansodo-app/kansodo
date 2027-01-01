from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from api_helpers import create_token
from kansodo.db.models import Task, Workspace
from sqlalchemy.exc import IntegrityError


def test_primary_workspace_is_persistent_private_and_created_once(client, headers, token):
    with ThreadPoolExecutor(max_workers=4) as executor:
        responses = list(
            executor.map(lambda _: client.get("/api/workspaces", headers=headers), range(4))
        )
    assert all(response.status_code == 200 for response in responses)
    mine = responses[0].json()
    assert all(response.json() == mine for response in responses)
    assert len(mine) == 1
    assert mine[0]["name"] == "Personal"
    assert mine[0]["is_primary"] is True
    assert mine[0]["icon"] == "home"
    assert mine[0]["open_count"] == 0
    assert "owner_id" not in mine[0]
    assert responses[0].headers["cache-control"] == "no-store"
    other = client.get(
        "/api/workspaces", headers={"Authorization": f"Bearer {token('bob')}"}
    ).json()
    assert other[0]["id"] != mine[0]["id"]


def test_primary_workspace_is_independent_of_name_and_preference(client, headers, create_workspace):
    primary = client.get("/api/workspaces", headers=headers).json()[0]
    path = "/workspaces/" + primary["id"]
    client.patch("/api" + path, headers=headers, json={"name": "Home"}).raise_for_status()
    preferred = create_workspace("Personal")
    client.patch(
        "/api/account/preferences",
        headers=headers,
        json={"preferred_workspace_id": preferred["id"]},
    ).raise_for_status()

    pat, _ = create_token(client, headers, "full")
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        catalog = client.get(prefix + "/workspaces", headers=auth).json()
        assert [(w["name"], w["is_primary"]) for w in catalog] == [
            ("Home", True),
            ("Personal", False),
        ]
        task = client.post(prefix + "/tasks", headers=auth, json={"title": "Review"}).json()
        assert task["workspace_id"] == primary["id"]
        listed = client.get(prefix + "/tasks", headers=auth).json()["items"]
        assert task["id"] in {item["id"] for item in listed}
        response = client.delete(prefix + path, headers=auth)
        assert response.status_code == 409
        assert response.json()["detail"] == "You can't delete your primary workspace."

    exported = client.get("/api/account/export", headers=headers).json()["workspaces"]
    assert {item["id"] for item in exported if item["is_primary"]} == {primary["id"]}
    assert (
        client.get("/api/account/preferences", headers=headers).json()["preferred_workspace_id"]
        == preferred["id"]
    )


def test_workspace_creation_validation_and_duplicate_names(
    client, headers, create_workspace, token
):
    workspace = create_workspace("  Work  ", color="lavender", icon="book")
    assert workspace["is_primary"] is False
    for invalid in [
        {"name": " "},
        {"name": "x" * 61},
        {"name": "Work", "color": "pink"},
        {"name": "Work", "icon": "unknown"},
        {"name": "Work", "icon": None},
        {"name": "Work", "icon": "<svg>"},
        {"name": "Work", "owner_id": "bob"},
        {"name": "Work", "is_primary": True},
    ]:
        assert client.post("/api/workspaces", headers=headers, json=invalid).status_code == 422
    assert client.post("/api/workspaces", headers=headers, json={"name": "wOrK"}).status_code == 409
    assert (
        client.post("/api/workspaces", headers=headers, json={"name": "Personal"}).status_code
        == 409
    )
    create_workspace(auth={"Authorization": f"Bearer {token('bob')}"})
    assert len(client.get("/api/workspaces", headers=headers).json()) == 2


def test_workspace_color_round_trip(client, headers, create_workspace, subtests):
    for color in ("marigold", "teal", "indigo"):
        with subtests.test(color=color):
            workspace = create_workspace(color, color=color)
            path = f"/api/workspaces/{workspace['id']}"
            for choice in ("sage", color):
                response = client.patch(path, headers=headers, json={"color": choice})
                assert response.status_code == 200
                assert response.json()["color"] == choice
            assert workspace in client.get("/api/workspaces", headers=headers).json()


@pytest.mark.parametrize("field", ["icon", "color"])
def test_database_rejects_unknown_workspace_appearance(app, field):
    with app.state.session_factory() as session:
        session.add(Workspace(owner_id="alice", name="Invalid appearance", **{field: "unknown"}))
        with pytest.raises(IntegrityError) as failure:
            session.commit()
        assert failure.value.orig.diag.constraint_name == f"ck_workspaces_{field}"


def test_tasks_counts_filters_and_mutations_are_workspace_scoped(
    client, headers, create_workspace, token
):
    personal = client.post("/api/tasks", headers=headers, json={"title": "Personal task"}).json()
    work = create_workspace()
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Work task", "workspace_id": work["id"], "due_date": "2030-01-01"},
    ).json()
    workspace = {"workspace_id": work["id"]}
    params = {**workspace, "today": "2030-01-01"}
    page = client.get("/api/tasks", headers=headers, params=params).json()
    assert page["items"] == [task]
    assert page["counts"] == {
        "all": 1,
        "open": 1,
        "active": 1,
        "paused": 0,
        "completed": 0,
        "due_today": 1,
        "upcoming": 0,
        "overdue": 0,
    }
    summary = client.get("/api/tasks/counts", headers=headers, params=params)
    assert summary.json() == {"counts": page["counts"]}
    assert client.get("/api/tasks", headers=headers).json()["items"] == [personal]
    assert (
        client.get("/api/tasks", headers=headers, params={**params, "query": "Personal"}).json()[
            "total"
        ]
        == 0
    )
    path = f"/api/tasks/{task['id']}"
    for method in ["GET", "PATCH", "DELETE"]:
        kwargs = {"json": {"completed": True}} if method == "PATCH" else {}
        # The today override is only valid on the list and counts endpoints.
        assert (
            client.request(method, path, headers=headers, params=params, **kwargs).status_code
            == 422
        )
        assert (
            client.request(
                method,
                path,
                headers=headers,
                params={"workspace_id": personal["workspace_id"]},
                **kwargs,
            ).status_code
            == 404
        )
    assert (
        client.patch(path, headers=headers, params=workspace, json={"completed": True}).status_code
        == 200
    )
    assert (
        client.get("/api/tasks", headers=headers, params={**params, "view": "completed"}).json()[
            "total"
        ]
        == 1
    )
    assert (
        client.get("/api/tasks", headers=headers, params={"view": "completed"}).json()["total"] == 0
    )
    counts = {
        item["id"]: item["open_count"]
        for item in client.get("/api/workspaces", headers=headers).json()
    }
    assert counts == {personal["workspace_id"]: 1, work["id"]: 0}
    other = {"Authorization": f"Bearer {token('bob')}"}
    for workspace_id in [work["id"], str(uuid4())]:
        for endpoint in ("/api/tasks", "/api/tasks/counts"):
            response = client.get(
                endpoint, headers=other, params={**params, "workspace_id": workspace_id}
            )
            assert response.status_code == 404
        assert (
            client.post(
                "/api/tasks",
                headers=other,
                json={"title": "Intruder", "workspace_id": workspace_id},
            ).status_code
            == 404
        )
    assert client.delete(path, headers=headers, params=workspace).status_code == 204
    assert client.get("/api/tasks", headers=headers).json()["items"] == [personal]


def test_editing_a_task_can_move_it_between_owned_workspaces(client, headers, create_workspace):
    task = client.post(
        "/api/tasks", headers=headers, json={"title": "Move me", "due_date": "2030-01-01"}
    ).json()
    work = create_workspace()
    source = task["workspace_id"]
    path = f"/api/tasks/{task['id']}"
    response = client.patch(
        path,
        headers=headers,
        params={"workspace_id": source},
        json={"workspace_id": work["id"], "title": "Moved task"},
    )
    assert response.status_code == 200
    moved = response.json()
    assert moved == {
        **task,
        "workspace_id": work["id"],
        "title": "Moved task",
        "updated_at": moved["updated_at"],
    }
    assert (
        client.get("/api/tasks", headers=headers, params={"workspace_id": source}).json()["total"]
        == 0
    )
    destination = {"workspace_id": work["id"], "today": task["due_date"]}
    assert client.get("/api/tasks", headers=headers, params=destination).json()["items"] == [moved]
    counts = {
        item["id"]: item["open_count"]
        for item in client.get("/api/workspaces", headers=headers).json()
    }
    assert counts == {source: 0, work["id"]: 1}
    assert client.get(path, headers=headers, params={"workspace_id": source}).status_code == 404
    # Moving back keeps the same task and its details.
    assert client.patch(path, headers=headers, json={"workspace_id": source}).status_code == 200
    assert client.get(path, headers=headers).json()["workspace_id"] == source


def test_task_moves_reject_unavailable_workspaces_without_changing_the_task(
    client, headers, create_workspace, token
):
    task = client.post("/api/tasks", headers=headers, json={"title": "Private task"}).json()
    other = {"Authorization": f"Bearer {token('bob')}"}
    foreign = create_workspace(auth=other)
    mine = create_workspace()
    path = f"/api/tasks/{task['id']}"
    for destination, status in [
        (foreign["id"], 404),
        (str(uuid4()), 404),
        (None, 422),
        ("invalid", 422),
    ]:
        response = client.patch(
            path,
            headers=headers,
            json={"workspace_id": destination, "title": "Should not change"},
        )
        assert response.status_code == status
        assert client.get(path, headers=headers).json() == task
    # A valid destination cannot bypass ownership or the source-workspace check.
    assert (
        client.patch(path, headers=other, json={"workspace_id": foreign["id"]}).status_code == 404
    )
    assert (
        client.patch(
            path,
            headers=headers,
            params={"workspace_id": mine["id"]},
            json={"workspace_id": mine["id"]},
        ).status_code
        == 404
    )
    assert client.get(path, headers=headers).json() == task


def test_database_rejects_cross_account_task_assignment(app, create_workspace):
    workspace = create_workspace()
    with app.state.session_factory() as session:
        session.add(Task(owner_id="bob", workspace_id=workspace["id"], title="Cross-owner task"))
        with pytest.raises(IntegrityError) as failure:
            session.commit()
        assert failure.value.orig.diag.constraint_name == "fk_tasks_workspace_owner"


def test_workspace_quota_and_concurrent_duplicate_creation(client, headers, create_workspace):
    with ThreadPoolExecutor(max_workers=4) as executor:
        responses = list(
            executor.map(
                lambda _: client.post(
                    "/api/workspaces", headers=headers, json={"name": "Same name"}
                ),
                range(4),
            )
        )
    assert sorted(response.status_code for response in responses) == [201, 409, 409, 409]
    # Personal and the successfully created workspace count toward the same limit.
    for index in range(7):
        create_workspace(f"Workspace {index}")
    assert len(client.get("/api/workspaces", headers=headers).json()) == 9
    with ThreadPoolExecutor(max_workers=4) as executor:
        responses = list(
            executor.map(
                lambda index: client.post(
                    "/api/workspaces", headers=headers, json={"name": f"Final workspace {index}"}
                ),
                range(4),
            )
        )
    assert sorted(response.status_code for response in responses) == [201, 409, 409, 409]
    workspaces = client.get("/api/workspaces", headers=headers).json()
    assert len(workspaces) == 10
    assert sum(workspace["is_primary"] for workspace in workspaces) == 1
    response = client.post("/api/workspaces", headers=headers, json={"name": "One too many"})
    assert response.status_code == 409
    assert "10-workspace limit" in response.json()["detail"]
    removable = next(workspace for workspace in workspaces if not workspace["is_primary"])
    assert client.delete(f"/api/workspaces/{removable['id']}", headers=headers).status_code == 204
    assert (
        client.post(
            "/api/workspaces", headers=headers, json={"name": "Room for another"}
        ).status_code
        == 201
    )


def test_returning_user_lists_workspaces_and_counts_in_one_workspace_query(
    client, headers, create_workspace, capture_sql
):
    work = create_workspace()
    with capture_sql() as statements:
        response = client.get("/api/workspaces", headers=headers)
    assert response.json()[1] == work
    assert len([sql for sql in statements if "from workspaces" in sql]) == 1
