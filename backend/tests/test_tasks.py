from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from unittest.mock import patch

from api_helpers import create_token
from fastapi.testclient import TestClient
from kansodo.db.models import Task
from kansodo.main import create_app
from sqlalchemy import func, select


def test_priority_defaults_only_on_creation_when_omitted(client, headers, token):
    pat, _ = create_token(client, headers, "write")
    prefs = "/api/account/preferences"
    task = {"title": "Review"}
    original = client.post("/api/tasks", headers=headers, json=task).json()
    assert original["priority"] == "medium"
    client.patch(
        prefs, headers=headers, json={"default_priority": "high", "default_timed_reminder": 15}
    ).raise_for_status()
    dated = {**task, "due_date": "2099-01-01", "due_time": "09:00"}
    for path, auth in [("/api/tasks", headers), ("/api/v1/tasks", pat)]:
        assert client.post(path, headers=auth, json=task).json()["priority"] == "high"
        created = client.post(path, headers=auth, json=dated).json()
        assert (created["priority"], created["reminder"]) == ("high", 15)
        for value in ("low", "medium"):
            explicit = client.post(path, headers=auth, json={**dated, "priority": value}).json()
            assert (explicit["priority"], explicit["reminder"]) == (value, 15)
        assert client.post(path, headers=auth, json={**task, "priority": None}).status_code == 422

    client.patch(prefs, headers=headers, json={"default_priority": "low"}).raise_for_status()
    assert client.post("/api/v1/tasks", headers=pat, json=task).json()["priority"] == "low"
    updated = client.patch("/api/v1/tasks/" + original["id"], headers=pat, json={"title": "Edited"})
    assert updated.json()["priority"] == "medium"
    other = {"Authorization": f"Bearer {token('bob')}"}
    assert client.post("/api/tasks", headers=other, json=task).json()["priority"] == "medium"


def test_task_lifecycle(client, headers):
    assert client.get("/api/tasks", headers=headers).json()["items"] == []
    response = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "  Plant something  ",
            "description": "Basil for the kitchen",
            "priority": "high",
            "due_date": "2027-01-15",
        },
    )
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    task = response.json()
    assert task["title"] == "Plant something"
    assert task["description"] == "Basil for the kitchen"
    assert task["due_date"] == "2027-01-15"
    assert task["priority"] == "high"
    assert task["completed"] is False
    assert "owner_id" not in task
    assert task["created_at"].endswith("Z")
    path = f"/api/tasks/{task['id']}"
    read = client.get(path, headers=headers)
    assert read.json() == task
    assert read.headers["cache-control"] == "no-store"
    listed = client.get("/api/tasks", headers=headers, params={"today": task["due_date"]}).json()
    assert listed["items"] == [task]
    assert listed["counts"]["due_today"] == 1
    updated = client.patch(
        path,
        headers=headers,
        json={
            "title": "Grow basil",
            "completed": True,
            "due_date": None,
            "description": "",
        },
    )
    assert updated.status_code == 200
    assert updated.headers["cache-control"] == "no-store"
    assert updated.json()["title"] == "Grow basil"
    assert updated.json()["completed"] is True
    assert updated.json()["completed_at"] is not None
    assert updated.json() == client.get(path, headers=headers).json()
    assert updated.json()["due_date"] is None
    assert updated.json()["priority"] == "high"
    assert updated.json()["description"] == ""
    assert datetime.fromisoformat(updated.json()["updated_at"]) >= datetime.fromisoformat(
        task["updated_at"]
    )
    reopened = client.patch(path, headers=headers, json={"completed": False}).json()
    assert reopened["completed"] is False
    assert reopened["completed_at"] is None
    deleted = client.delete(path, headers=headers)
    assert deleted.status_code == 204
    assert deleted.headers["cache-control"] == "no-store"
    assert client.get(path, headers=headers).status_code == 404
    assert client.get("/api/tasks", headers=headers).json()["items"] == []


def test_other_users_cannot_list_read_edit_or_delete_tasks(client, headers, token):
    task = client.post("/api/tasks", headers=headers, json={"title": "Private task"}).json()
    other = {"Authorization": f"Bearer {token('bob')}"}
    path = f"/api/tasks/{task['id']}"
    assert client.get("/api/tasks", headers=other).json()["items"] == []
    assert client.get(path, headers=other).status_code == 404
    assert client.patch(path, headers=other, json={"title": "Stolen"}).status_code == 404
    assert client.delete(path, headers=other).status_code == 404
    assert client.get(path, headers=headers).json()["title"] == "Private task"


def test_data_survives_new_app_instance(client, app, settings, headers):
    task = client.post("/api/tasks", headers=headers, json={"title": "Still here tomorrow"}).json()
    restarted = create_app(settings)
    restarted.state.token_verifier = app.state.token_verifier
    restarted.state.account_service.check_session = app.state.account_service.check_session
    with TestClient(restarted) as other_client:
        assert other_client.get("/api/tasks", headers=headers).json()["items"] == [task]


def test_invalid_task_writes_leave_saved_data_unchanged(client, headers):
    for invalid in [
        {"title": "   "},
        {"title": "x" * 201},
        {"title": "Valid", "priority": "urgent"},
        {"title": "Valid", "owner_id": "bob"},
        {"title": "Valid", "completed": True},
        {"title": "Valid", "description": "x" * 5001},
        {"title": "Valid", "due_date": "yesterday"},
    ]:
        assert client.post("/api/tasks", headers=headers, json=invalid).status_code == 422
    task = client.post("/api/tasks", headers=headers, json={"title": "Valid"}).json()
    path = f"/api/tasks/{task['id']}"
    for invalid in [
        {"title": " "},
        {"title": None},
        {"completed": None},
        {"priority": None},
        {"description": None},
        {"owner_id": "bob"},
    ]:
        assert client.patch(path, headers=headers, json=invalid).status_code == 422
    assert client.get("/api/tasks", headers=headers).json()["items"] == [task]
    assert client.get("/api/tasks/not-a-uuid", headers=headers).status_code == 422


def test_pagination_is_bounded_stable_and_owner_scoped(client, seed_tasks, headers):
    own_ids = seed_tasks(61, created_at=datetime(2026, 1, 1, tzinfo=UTC))
    seed_tasks(30, owner="bob")
    pages = [client.get(f"/api/tasks?page={page}", headers=headers).json() for page in (1, 2, 3)]
    assert [len(page["items"]) for page in pages] == [25, 25, 11]
    assert {page["total"] for page in pages} == {61}
    paged_ids = [item["id"] for page in pages for item in page["items"]]
    assert set(paged_ids) == set(own_ids)
    assert pages[0] == client.get("/api/tasks", headers=headers).json()
    assert pages[0]["counts"] == {
        "all": 61,
        "open": 61,
        "active": 61,
        "paused": 0,
        "completed": 0,
        "upcoming": 0,
        "overdue": 0,
        "due_today": 0,
    }
    full_page = client.get("/api/tasks?page_size=100", headers=headers).json()
    assert [item["id"] for item in full_page["items"]] == paged_ids
    for page in (4, 1_000_000):
        result = client.get("/api/tasks", headers=headers, params={"page": page}).json()
        assert result["items"] == []
        assert result["total"] == 61
    # Shared page and page_size boundaries are covered for every collection in
    # test_pagination_on_all_task_collections.
    for query in [
        "page=-1",
        "page_size=1000000",
        "view=bogus",
        "status=bogus",
        "filter=active",
        "sort=bogus",
        "query=" + "x" * 201,
    ]:
        assert client.get(f"/api/tasks?{query}", headers=headers).status_code == 422


def test_views_filters_search_and_sort_apply_before_pagination(client, seed_tasks, headers):
    # A wildcard interpretation of either % or _ would also match these rows.
    seed_tasks(28, completed=True, priority="low")
    for description in ["100more_match", "100%Xmatch"]:
        seed_tasks(1, completed=True, priority="low", description=description)
    seed_tasks(30, due_date=date(2027, 1, 2), priority="high")
    seed_tasks(1, due_date=date(2027, 1, 1))
    seed_tasks(1, due_date=date(2026, 12, 31))
    seed_tasks(1, description="Literal 100%_match", priority="high")
    for view, due in [("today", "2027-01-01"), ("overdue", "2026-12-31")]:
        result = client.get(f"/api/tasks?view={view}&today=2027-01-01", headers=headers).json()
        assert result["total"] == 1
        assert result["items"][0]["due_date"] == due
    for view, total in [("all", 63), ("completed", 30), ("upcoming", 30)]:
        result = client.get(
            f"/api/tasks?view={view}&today=2027-01-01&page=2", headers=headers
        ).json()
        assert result["total"] == total
        assert len(result["items"]) == min(25, total - 25)
        assert result["counts"] == {
            "all": 63,
            "open": 33,
            "active": 33,
            "paused": 0,
            "completed": 30,
            "upcoming": 30,
            "overdue": 1,
            "due_today": 1,
        }
    result = client.get("/api/tasks?status=open&priority=high&page=2", headers=headers).json()
    assert result["total"] == 31
    assert len(result["items"]) == 6
    result = client.get("/api/tasks", params={"query": "100%_MATCH"}, headers=headers).json()
    assert result["total"] == 1
    assert result["items"][0]["description"] == "Literal 100%_match"
    result = client.get("/api/tasks?sort=due&page_size=100", headers=headers).json()
    assert [item["due_date"] for item in result["items"][:2]] == ["2026-12-31", "2027-01-01"]
    assert result["items"][-1]["due_date"] is None
    result = client.get("/api/tasks?sort=priority&page_size=100", headers=headers).json()
    assert [item["priority"] for item in result["items"]] == ["high"] * 31 + ["medium"] * 2 + [
        "low"
    ] * 30


def test_combined_filters_keep_counts_unfiltered_and_respect_view_precedence(
    client, seed_tasks, headers, subtests
):
    seed_tasks(2, completed=True, priority="high", due_date=date(2027, 1, 2))
    seed_tasks(3, priority="high", due_date=date(2027, 1, 2))
    seed_tasks(4, priority="low", due_date=date(2026, 12, 31))
    seed_tasks(5, owner="bob", priority="high", due_date=date(2027, 1, 2))
    for view, status_filter, completed in [
        ("all", "active", False),
        ("completed", "active", True),
        ("upcoming", "completed", False),
    ]:
        with subtests.test(view=view, status_filter=status_filter):
            result = client.get(
                "/api/tasks",
                headers=headers,
                params={
                    "view": view,
                    "status": status_filter,
                    "priority": "high",
                    "query": "  TASK  ",
                    "today": "2027-01-01",
                    "page_size": 1,
                    "page": 2,
                    "sort": "due",
                },
            ).json()
            assert result["total"] == (2 if completed else 3)
            assert len(result["items"]) == 1
            assert result["items"][0]["completed"] is completed
            assert result["counts"] == {
                "all": 9,
                "open": 7,
                "active": 7,
                "paused": 0,
                "completed": 2,
                "upcoming": 3,
                "overdue": 4,
                "due_today": 0,
            }


def test_quota_counts_completed_tasks_across_workspaces_and_allows_recovery(
    client, seed_tasks, create_workspace, headers, token
):
    ids = seed_tasks(10_000, completed=True)
    # A separate workspace cannot bypass the account-wide quota.
    work = create_workspace()
    blocked = client.post(
        "/api/tasks", json={"title": "Overflow", "workspace_id": work["id"]}, headers=headers
    )
    assert blocked.status_code == 409
    response = client.post("/api/tasks", json={"title": "Too many"}, headers=headers)
    assert response.status_code == 409
    assert "10,000-task limit" in response.json()["detail"]
    assert (
        client.patch(f"/api/tasks/{ids[0]}", json={"completed": False}, headers=headers).status_code
        == 200
    )
    assert (
        client.post(
            "/api/tasks",
            json={"title": "Bob's task"},
            headers={"Authorization": f"Bearer {token('bob')}"},
        ).status_code
        == 201
    )
    assert client.delete(f"/api/tasks/{ids[0]}", headers=headers).status_code == 204
    assert (
        client.post("/api/tasks", json={"title": "Room again"}, headers=headers).status_code == 201
    )


def test_concurrent_creates_cannot_exceed_quota(client, app, headers, seed_tasks, small_task_quota):
    seed_tasks(small_task_quota - 1)
    with ThreadPoolExecutor(max_workers=4) as executor:
        responses = list(
            executor.map(
                lambda index: client.post(
                    "/api/tasks", json={"title": f"Concurrent {index}"}, headers=headers
                ),
                range(4),
            )
        )
    assert sorted(response.status_code for response in responses) == [201, 409, 409, 409]
    with app.state.session_factory() as session:
        assert session.scalar(select(func.count()).select_from(Task)) == small_task_quota


def test_search_matches_exact_unicode_text_in_titles_and_descriptions(client, headers):
    task = {"title": "İstanbul", "description": "ΚΟΣΜΟΣ"}
    client.post("/api/tasks", headers=headers, json=task).raise_for_status()
    client.post("/api/tasks", headers=headers, json={"title": "Unrelated"}).raise_for_status()
    for term in task.values():
        result = client.get("/api/tasks", headers=headers, params={"query": term})
        assert result.json()["total"] == 1
        assert result.json()["items"][0]["title"] == task["title"]


def test_deadlines_default_to_the_accounts_local_day_unless_today_is_supplied(
    client, headers, seed_tasks
):
    client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": "America/Los_Angeles"}
    ).raise_for_status()
    local = seed_tasks(1, due_date=date(2026, 12, 31))
    utc = seed_tasks(1, due_date=date(2027, 1, 1))
    instant = datetime(2027, 1, 1, 2, tzinfo=UTC)
    with patch("kansodo.api.dependencies.datetime") as clock:
        clock.now.side_effect = instant.astimezone
        for params, ids, overdue, upcoming in [
            ({}, local, 0, 1),
            ({"today": "2027-01-01"}, utc, 1, 0),
        ]:
            page = client.get(
                "/api/tasks", headers=headers, params={"view": "today", **params}
            ).json()
            assert [item["id"] for item in page["items"]] == ids
            assert page["total"] == page["counts"]["due_today"] == 1
            assert page["counts"]["overdue"] == overdue
            assert page["counts"]["upcoming"] == upcoming


def test_common_views_reuse_counts_and_writes_do_not_read_after_commit(
    client, headers, capture_sql
):
    with capture_sql() as statements:
        created = client.post("/api/tasks", headers=headers, json={"title": "Read"}).json()
    assert statements[-1].startswith("insert into tasks")
    path = f"/api/tasks/{created['id']}"
    with capture_sql() as statements:
        updated = client.patch(path, headers=headers, json={"completed": True}).json()
    assert updated["completed_at"]
    assert statements[-1].startswith("update tasks")

    for params, total in [
        ({"status": "active"}, 0),
        ({"task_type": "all"}, 1),
        ({"status": "completed", "query": "  "}, 1),
        ({"view": "completed", "status": "active"}, 1),
    ]:
        with capture_sql() as statements:
            page = client.get("/api/tasks", headers=headers, params=params).json()
        assert page["total"] == total
        assert sum("count(" in sql for sql in statements) == 1
        assert any("as tag_ids" in sql for sql in statements) == bool(total)

    for params, total in [({"query": "no match"}, 0), ({"page": 2}, 1)]:
        with capture_sql() as statements:
            page = client.get("/api/tasks", headers=headers, params=params).json()
        assert page["items"] == []
        assert page["total"] == total
        assert not any("as tag_ids" in sql for sql in statements)


def test_json_scalars_and_text_limits_match_on_both_apis(client, headers):
    pat, _ = create_token(client, headers, "full")
    for path, auth in [("/api/tasks", headers), ("/api/v1/tasks", pat)]:
        payload = {"title": "📝" * 200, "due_date": "2030-01-01"}
        for invalid in [
            {"title": payload["title"] + "a"},
            {"due_date": 0},
            {"due_date": "2026-01-01T00:00:00"},
            {"recurrence": {"frequency": "day", "interval": True}},
            {"recurrence": {"frequency": "day", "remaining": "2"}},
            {"recurrence": {"frequency": "week", "weekdays": [True]}},
            {"recurrence": {"frequency": "month", "last_day": 1}},
            {
                "recurrence": {
                    "frequency": "month",
                    "monthly_weekday": {"weekday": 1, "position": True},
                }
            },
            {"recurrence": {"frequency": "year", "months": [1.0]}},
        ]:
            assert client.post(path, headers=auth, json={**payload, **invalid}).status_code == 422
        task = client.post(path, headers=auth, json=payload).json()
        assert task["title"] == payload["title"]
        item = path + "/" + task["id"]
        assert client.patch(item, headers=auth, json={"completed": "yes"}).status_code == 422
        assert client.get(item, headers=auth).json() == task
        assert (
            client.get(path, headers=auth, params={"page": "1", "page_size": "10"}).status_code
            == 200
        )
