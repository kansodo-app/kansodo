import json
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from kansodo.api.rate_limits import RATE_LIMITS
from kansodo.config import Settings
from kansodo.db.models import PersonalToken, TokenUsage
from kansodo.main import create_app
from sqlalchemy import insert

MANAGE = "/api/account/tokens"
TASKS = "/api/v1/tasks"


def create(client, headers, permission="read", **kwargs):
    response = client.post(
        MANAGE, headers=headers, json={"name": "Daily planner", "permission": permission, **kwargs}
    )
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    return {"Authorization": "Bearer " + body["secret"]}, body["token"]


def test_personal_token_is_disclosed_once_and_invalidated_on_rotation_and_revocation(
    client, headers, app, token
):
    pat, info = create(client, headers)
    path = MANAGE + "/" + info["id"]
    assert info["last_used_at"] is None and info["expires_at"]
    assert info["suffix"] == pat["Authorization"][-4:]
    assert client.get(TASKS, headers=headers).status_code == 401
    for endpoint in (MANAGE, "/api/account", "/api/account/export", "/api/todos"):
        assert client.get(endpoint, headers=pat).status_code == 401
    other = {"Authorization": "Bearer " + token("bob")}
    assert client.get(MANAGE, headers=other).json() == []
    assert client.delete(path, headers=other).status_code == 404
    assert client.post(path + "/regenerate", headers=other, json={}).status_code == 404
    app.state.account_service.check_session.reset_mock()
    response = client.get(TASKS, headers=pat)
    assert response.status_code == 200
    assert response.headers["X-RateLimit-Limit"] == "1000"
    app.state.account_service.check_session.assert_not_called()
    listed = client.get(MANAGE, headers=headers).json()[0]
    assert listed["last_used_at"] and "secret" not in listed and "digest" not in listed
    with app.state.session_factory() as db:
        assert db.query(PersonalToken).one().digest != pat["Authorization"].split()[1]
    new = client.post(path + "/regenerate", headers=headers, json={"expires_at": None}).json()
    assert new["token"]["expires_at"] is None
    assert client.get(TASKS, headers=pat).status_code == 401
    rotated = {"Authorization": "Bearer " + new["secret"]}
    assert client.get(TASKS, headers=rotated).status_code == 200
    assert client.delete(path, headers=headers).status_code == 204
    assert client.get(TASKS, headers=rotated).status_code == 401


def test_task_permissions_and_account_isolation(client, headers, token):
    read, _ = create(client, headers)
    write, _ = create(client, headers, "write")
    full, _ = create(client, headers, "full")
    other, _ = create(client, {"Authorization": "Bearer " + token("bob")}, "full")
    assert client.post(TASKS, headers=read, json={"title": "Test"}).status_code == 403
    assert client.post("/api/v1/workspaces", headers=write, json={"name": "New"}).status_code == 403
    response = client.post(TASKS, headers=write, json={"title": "Test"})
    assert response.status_code == 201
    path = TASKS + "/" + response.json()["id"]
    assert client.get(path, headers=read).json()["title"] == "Test"
    assert client.get(path, headers=other).status_code == 404
    assert client.get("/api/todos", headers=headers).json()["total"] == 1
    assert client.patch(path, headers=write, json={"completed": True}).json()["completed"]
    assert client.delete(path, headers=write).status_code == 403
    assert client.delete(path, headers=full).status_code == 204
    assert client.get("/api/v1/account", headers=full).status_code == 404
    assert client.get(MANAGE, headers=full).status_code == 401


def test_personal_token_cannot_replace_a_pending_web_undo(client, headers):
    pat, _ = create(client, headers, "full")
    undo = str(uuid4())
    saved = client.post(
        "/api/todos", headers=headers, params={"undo_id": undo}, json={"title": "Web task"}
    )
    assert saved.status_code == 201
    response = client.post(
        TASKS, headers=pat, params={"undo_id": str(uuid4())}, json={"title": "API task"}
    )
    assert response.status_code == 422
    assert client.get(TASKS, headers=pat).json()["items"] == [saved.json()]
    assert client.post("/api/todos/undo/" + undo, headers=headers).status_code == 204
    assert client.get(TASKS, headers=pat).json()["total"] == 0


def test_token_validation_expiration_and_account_quota(client, headers, monkeypatch):
    now = datetime(2027, 1, 1, tzinfo=UTC)
    monkeypatch.setattr("kansodo.api.routes.tokens.utc_now", lambda: now)
    monkeypatch.setattr("kansodo.api.public.utc_now", lambda: now)
    past = now - timedelta(days=1)
    for payload in (
        {"name": " "},
        {"name": "x", "expires_at": past.isoformat()},
        {"name": "x", "expires_at": now.isoformat()},
        {"name": "x", "permission": "admin"},
    ):
        assert client.post(MANAGE, headers=headers, json=payload).status_code == 422
    expires = now + timedelta(days=1)
    pat, info = create(client, headers, expires_at=expires.isoformat())
    now = expires - timedelta(seconds=1)
    assert client.get(TASKS, headers=pat).status_code == 200
    now = expires
    assert client.get(TASKS, headers=pat).status_code == 401
    now += timedelta(seconds=1)
    assert client.get(TASKS, headers=pat).status_code == 401
    # An expired token occupies a slot until the owner revokes it.
    assert client.get(MANAGE + "/activity", headers=headers).json()[0]["revoked"] is False
    history = client.get(MANAGE + "/usage/history", headers=headers).json()
    assert history["series"][0]["revoked"] is False
    for i in range(9):
        create(client, headers, name=str(i))
    assert client.post(MANAGE, headers=headers, json={"name": "Overflow"}).status_code == 409
    assert client.delete(MANAGE + "/" + info["id"], headers=headers).status_code == 204
    create(client, headers, name="Replacement")


def test_shared_rate_limit(monkeypatch, request):
    monkeypatch.setitem(RATE_LIMITS, "developer", "1/15 minutes")
    client = request.getfixturevalue("client")
    headers = request.getfixturevalue("headers")
    first, _ = create(client, headers)
    second, _ = create(client, headers)
    success = client.get(TASKS, headers=first)
    assert success.status_code == 200
    assert success.headers["x-ratelimit-remaining"] == "0"
    assert "retry-after" not in success.headers
    response = client.get("/api/v1/tags", headers=second)
    assert response.status_code == 429 and int(response.headers["retry-after"]) > 0
    assert client.get("/api/todos", headers=headers).status_code == 200


@pytest.fixture(scope="module")
def reference_document(test_database_url):
    # Generate the real reference once. Each test decodes its own copy.
    settings = Settings(_env_file=None, database_url=test_database_url)
    with TestClient(create_app(settings)) as client:
        response = client.get("/api/v1/openapi.json")
        response.raise_for_status()
        return response.content


@pytest.fixture
def spec(reference_document):
    return json.loads(reference_document)


def test_public_reference_excludes_account_routes_and_documents_authentication(client, spec):
    assert client.get("/docs").status_code == 404
    assert client.get("/api/v1/docs").status_code == 404
    assert client.get("/api/v1/health").status_code == 200
    assert spec == client.get("/openapi.json").json()
    assert all("account" not in path for path in spec["paths"])
    for path, methods in spec["paths"].items():
        for method, operation in methods.items():
            assert len(operation["x-codeSamples"]) == 3
            assert operation["description"]
            if path != "/health":
                assert operation["security"]
                assert client.request(method, "/api/v1" + path).status_code == 401


def test_public_api_examples_perform_the_documented_operations(client, headers, monkeypatch):
    from kansodo.api.reference import BODIES, QUERIES, WORKSPACE_ID

    pat, _ = create(client, headers, "full")

    def call(method, path, example=None, **overrides):
        kwargs = {"json": {**BODIES[example], **overrides}} if example else {}
        response = client.request(method, "/api/v1/" + path, headers=pat, **kwargs)
        assert response.is_success, response.text
        assert "x-ratelimit-remaining" in response.headers
        assert "retry-after" not in response.headers
        if response.status_code != 204:
            return response.json()

    # Keep the examples' January 2030 schedule in the future.
    monkeypatch.setattr("kansodo.api.routes.todos.local_today", lambda *_: date(2030, 1, 1))
    monkeypatch.setattr("kansodo.api.dependencies.local_today", lambda *_: date(2030, 1, 1))
    preview = call("POST", "tasks/preview", "preview")
    assert preview == ["2030-01-09", "2030-01-11", "2030-01-14"]
    schedule = call("POST", "tasks/schedule", "schedule")
    assert schedule["dates"] == ["2030-01-07", preview[0]]
    assert schedule["remaining"] == 2 and schedule["final"] == preview[0]
    assert call("GET", "analytics")["tasks"] == []
    assert call("GET", "task-history" + QUERIES["details"])["total"] == 0
    workspace = call("POST", "workspaces", "create_workspace")
    ws = "workspaces/" + workspace["id"]
    assert call("PATCH", ws, "update_workspace")["name"] == BODIES["update_workspace"]["name"]
    tag = "tags/" + call("POST", "tags", "create_tag")["id"]
    assert call("PATCH", tag, "update_tag")["color"] == BODIES["update_tag"]["color"]
    assert call("GET", tag + "/tasks") == {"total": 0, "items": []}
    call("DELETE", tag)
    created = call("POST", "tasks", "create_todo", workspace_id=workspace["id"])
    assert created["workspace_id"] == workspace["id"]
    query = QUERIES["list_todos"].replace(WORKSPACE_ID, workspace["id"])
    assert call("GET", "tasks" + query)["items"][0]["id"] == created["id"]
    task = "tasks/" + created["id"]
    assert call("PATCH", task, "update_todo")["completed"] is True
    call("DELETE", task)
    call("DELETE", ws)

    series = client.post(
        "/api/v1/tasks",
        headers=pat,
        json={"title": "Scheduled", "due_date": "2030-01-07", "recurrence": {"frequency": "week"}},
    ).json()
    path = "tasks/" + series["id"]
    assert call("POST", path + "/pause", "pause_series")["paused"] is True
    assert call("POST", path + "/resume")["paused"] is False
    current = call("GET", path)
    call("POST", path + "/skip?scheduled_date=" + current["scheduled_date"])
    assert call("GET", path)["scheduled_date"] == "2030-01-14"


def test_reference_uses_matching_resource_ids(spec):
    paths = spec["paths"]

    def example(path, method="get"):
        responses = paths[path][method]["responses"]
        return responses["201" if "201" in responses else "200"]["content"]["application/json"][
            "example"
        ]

    task, recurring = example("/tasks")["items"]
    tag = example("/tags", "post")
    workspace = example("/workspaces", "post")
    assert task["id"] == example("/tasks", "post")["id"]
    payload = paths["/tasks"]["post"]["requestBody"]["content"]["application/json"]["example"]
    assert payload["workspace_id"] == task["workspace_id"] == workspace["id"]
    assert example("/tasks", "post")["workspace_id"] == workspace["id"]
    assert workspace["id"] == example("/workspaces")[1]["id"]
    assert task["tag_ids"] == recurring["tag_ids"] == [tag["id"]]
    assert len({item["id"] for item in (task, recurring, tag, workspace)}) == 4

    for path, methods in paths.items():
        if "{" not in path:
            continue
        resource = {
            "/tasks": recurring if path.endswith(("/pause", "/resume", "/skip")) else task,
            "/workspaces": workspace,
            "/tags": tag,
        }[path.split("/{")[0]]
        for method, operation in methods.items():
            for sample in operation["x-codeSamples"]:
                assert resource["id"] in sample["source"]
            if method != "delete" and not path.endswith(("/skip", "/tasks")):
                assert example(path, method)["id"] == resource["id"]


def test_reference_explains_query_parameters(spec):
    queries = {}
    for methods in spec["paths"].values():
        for op in methods.values():
            for param in op["parameters"]:
                if param["in"] == "query":
                    key = op["operationId"], param["name"]
                    assert param.get("description"), key
                    queries[key] = param["description"]
    assert "request body" in queries["update_todo", "workspace_id"]
    assert "409" in queries["update_todo", "expected_updated_at"]
    assert "inclusive" in queries["report", "series_start"]
    assert "same date" in queries["details", "hour_index"]


def test_reference_documents_time_weekdays_and_authentication(spec):
    import re

    assert "localhost" not in spec["info"]["description"]
    scheme = spec["components"]["securitySchemes"]["HTTPBearer"]
    assert scheme["x-displayName"] == "Bearer token"
    assert "personal access token" in scheme["description"]
    parameters = spec["paths"]["/task-history"]["get"]["parameters"]
    weekday = next(p for p in parameters if p["name"] == "weekday")
    assert "Sunday = 0" in weekday["description"]
    schemas = spec["components"]["schemas"]
    assert "Monday = 0" in schemas["Recurrence"]["properties"]["weekdays"]["description"]
    for name in ("TodoCreate", "TodoUpdate", "TodoRead", "TodoListItem"):
        due_time = schemas[name]["properties"]["due_time"]["anyOf"][0]
        assert "format" not in due_time
        for value in ("00:00", "09:30", "23:59"):
            assert re.fullmatch(due_time["pattern"], value)
        for value in ("9:30", "24:00", "12:60", "09:30:00"):
            assert not re.fullmatch(due_time["pattern"], value)


def test_guide_matches_public_api(client, headers, spec):
    import re

    from kansodo.api.reference import PERMISSIONS
    from kansodo.schemas import TodoPage

    guide = spec["info"]["description"]
    retry = guide.split("## Handling rate limits")[1].split("## Error reference")[0]
    assert "Retry-After" in retry and "X-RateLimit-Remaining" in retry
    example = retry.split("```python\n")[1].split("```")[0]
    compile(example, "retry-example", "exec")
    javascript = retry.split("```javascript\n")[1].split("```")[0]
    assert "Retry-After" in javascript and "429" in javascript
    for title, steps in [
        ("Daily agenda", 1),
        ("Automate a weekly review", 2),
        ("Activity reports", 1),
    ]:
        section = guide.split(f"## {title}\n")[1].split("## ")[0]
        snippets = re.findall(r"```(\w+)\n(.*?)```", section, re.S)
        assert [lang for lang, _ in snippets] == ["python", "javascript"] * steps
        if title == "Automate a weekly review":
            assert 'os.environ["WORKSPACE_ID"]' in snippets[0][1]
            assert "process.env.WORKSPACE_ID" in snippets[1][1]
            assert "if (!workspaceId)" in snippets[1][1]
        for lang, source in snippets:
            if lang == "python":
                compile(source, title, "exec")
    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            permission = PERMISSIONS[op["x-permission"]]
            requires_all = method != "get" and path.startswith(("/tags", "/workspaces"))
            assert op["x-all-workspaces-required"] == requires_all
            if requires_all:
                permission += " · All workspaces"
                assert permission in op["description"]
            link = f"[`{method.upper()} {path}`](#operation/{op['operationId']})"
            assert f"| {link} | {permission} |" in guide
    page = spec["paths"]["/tasks"]["get"]["responses"]["200"]["content"]["application/json"]
    tasks = TodoPage.model_validate(page["example"])
    assert tasks.total == len(tasks.items)
    assert any(task.recurrence and task.tag_ids for task in tasks.items)

    pat, _ = create(client, headers)
    recipes = re.findall(r"```json\n(.*?)\n```", guide.split("## Recurrence cookbook")[1], re.S)
    assert len(recipes) == 9
    for recipe in recipes:
        data = json.loads(recipe)
        if "frequency" in data:
            data = {
                "due_date": "2030-01-07",
                "scheduled_date": "2030-01-07",
                "anchor_day": 7,
                "recurrence": data,
            }
        result = client.post(TASKS + "/schedule", headers=pat, json=data)
        assert result.status_code == 200
        assert result.json()["dates"]


def test_scoped_token(client, headers, token, create_workspace, create_tag):
    other = {"Authorization": "Bearer " + token("bob")}
    work = create_workspace()["id"]
    foreign = create_workspace(auth=other)["id"]
    home = client.get("/api/workspaces", headers=headers).json()[0]["id"]
    for ids in ([], [foreign], [work, work]):
        assert (
            client.post(
                MANAGE, headers=headers, json={"name": "test", "workspace_ids": ids}
            ).status_code
            == 422
        )
    tag = create_tag("Home")
    hidden = client.post(
        "/api/todos", headers=headers, json={"title": "Private", "tag_ids": [tag]}
    ).json()
    pat, info = create(client, headers, "full", workspace_ids=[work])
    path = MANAGE + "/" + info["id"]
    assert client.patch(path, headers=other, json={"name": "other"}).status_code == 404
    # A rejected scope change must also roll back the other fields in the edit.
    invalid = {"name": "Changed", "permission": "read", "workspace_ids": [home, foreign]}
    assert client.patch(path, headers=headers, json=invalid).status_code == 422
    assert client.get(MANAGE, headers=headers).json() == [info]
    assert client.patch(path, headers=headers, json={"name": "Renamed"}).json()[
        "workspace_ids"
    ] == [work]
    assert [w["id"] for w in client.get("/api/v1/workspaces", headers=pat).json()] == [work]
    assert client.get(TASKS, headers=pat, params={"workspace_id": home}).status_code == 404
    assert client.get(TASKS + "/" + hidden["id"], headers=pat).status_code == 404
    assert client.delete(TASKS + "/" + hidden["id"], headers=pat).status_code == 404
    assert client.get("/api/v1/tags", headers=pat).json() == []
    assert (
        client.post("/api/v1/tags", headers=pat, json={"name": "New", "color": "sage"}).status_code
        == 403
    )
    assert (
        client.post(TASKS, headers=pat, json={"title": "Wrong", "tag_ids": [tag]}).status_code
        == 422
    )
    task = client.post(TASKS, headers=pat, json={"title": "Report"}).json()
    assert task["workspace_id"] == work
    assert (
        client.patch(TASKS + "/" + task["id"], headers=pat, json={"workspace_id": home}).status_code
        == 404
    )
    report = client.get("/api/v1/analytics", headers=pat).json()
    assert [t["title"] for t in report["tasks"]] == ["Report"]
    rotated = client.post(path + "/regenerate", headers=headers, json={}).json()
    assert rotated["token"]["workspace_ids"] == [work]
    pat = {"Authorization": "Bearer " + rotated["secret"]}
    assert client.delete("/api/workspaces/" + work, headers=headers).status_code == 204
    assert client.get(TASKS, headers=pat).status_code == 404
    assert client.get("/api/v1/workspaces", headers=pat).json() == []
    assert (
        client.patch(path, headers=headers, json={"name": "All", "workspace_ids": None}).status_code
        == 200
    )
    assert client.get(TASKS, headers=pat).json()["total"] == 2


def test_scoped_token_cannot_mutate_a_series_with_a_hidden_successor(
    client, headers, create_workspace
):
    work = create_workspace()["id"]
    original = client.post(
        "/api/todos",
        headers=headers,
        json={"title": "Plan", "due_date": "2099-01-04", "recurrence": {"frequency": "day"}},
    ).json()
    path = TASKS + "/" + original["id"]
    moved = client.patch(
        "/api/todos/" + original["id"],
        headers=headers,
        json={"workspace_id": work, "scope": "one"},
    ).json()
    assert moved["workspace_id"] == work
    pat, info = create(client, headers, "full", workspace_ids=[work])
    assert client.get(path, headers=pat).json() == moved
    assert client.patch(path, headers=pat, json={"completed": True}).status_code == 404
    assert client.delete(path, headers=pat).status_code == 404
    skip = path + "/skip"
    params = {"scheduled_date": moved["scheduled_date"]}
    assert client.post(skip, headers=pat, params=params).status_code == 404
    assert client.get(path, headers=pat).json() == moved

    # Granting both workspaces lets the same token advance the series exactly once.
    client.patch(
        MANAGE + "/" + info["id"],
        headers=headers,
        json={"name": info["name"], "workspace_ids": [work, original["workspace_id"]]},
    ).raise_for_status()
    assert client.post(skip, headers=pat, params=params).status_code == 204
    successor = client.get(path, headers=pat).json()
    assert successor["workspace_id"] == original["workspace_id"]
    assert successor["scheduled_date"] == "2099-01-05"


def test_scoped_token_only_counts_and_searches_visible_tag_assignments(
    client, headers, create_workspace, create_tag
):
    work = create_workspace()["id"]
    tag = create_tag("Shared")
    tasks = f"/api/v1/tags/{tag}/tasks"
    pat, _ = create(client, headers, "full", workspace_ids=[work])

    def tagged_task(title, **scope):
        saved = client.post(
            "/api/todos", headers=headers, json={"title": title, "tag_ids": [tag], **scope}
        )
        assert saved.status_code == 201
        return saved.json()

    tagged_task("Private")
    visible = tagged_task("Report", workspace_id=work)

    [shared] = client.get("/api/v1/tags", headers=pat).json()
    assert shared["id"] == tag and shared["task_count"] == 1
    page = client.get(tasks, headers=pat).json()
    assert page["total"] == 1
    assert [item["id"] for item in page["items"]] == [visible["id"]]
    assert client.get(tasks, headers=pat, params={"query": "Private"}).json() == {
        "total": 0,
        "items": [],
    }
    assert client.delete(f"/api/v1/tags/{tag}", headers=pat).status_code == 403
    assert client.get("/api/tags", headers=headers).json()[0]["task_count"] == 2

    # Removing the last visible assignment must also revoke direct access by tag ID.
    assert client.delete(TASKS + "/" + visible["id"], headers=pat).status_code == 204
    assert client.get(tasks, headers=pat).status_code == 404
    assert client.get("/api/v1/tags", headers=pat).json() == []
    assert client.get("/api/tags", headers=headers).json()[0]["task_count"] == 1


def test_account_usage_history_and_revoke_all(client, headers, token, monkeypatch):
    monkeypatch.setattr("kansodo.api.token_events.HISTORY_LIMIT", 2)
    other = {"Authorization": "Bearer " + token("bob")}
    bob, _ = create(client, other)
    first, info = create(client, headers)
    second, _ = create(client, headers)
    usage = MANAGE + "/usage"
    activity = MANAGE + "/activity"
    assert client.get(usage, headers=headers).json() == {
        "limit": 1000,
        "remaining": 1000,
        "reset_at": None,
    }
    assert client.get(TASKS, headers=first).status_code == 200
    assert client.get(TASKS, headers=second, params={"query": "sensitive"}).status_code == 200
    denied = client.post(TASKS, headers=first, json={"title": "sensitive"})
    assert denied.status_code == 403
    counters = client.get(usage, headers=headers).json()
    assert counters["remaining"] == 997 and counters["reset_at"]
    assert client.get(activity, headers=other).json() == []
    assert client.delete(MANAGE, headers=headers).status_code == 204
    rows = client.get(activity, headers=headers).json()
    assert [row["status"] for row in rows] == [403, 200]
    assert all(row["revoked"] for row in rows)
    assert rows[0]["token_id"] == info["id"] and rows[0]["endpoint"] == TASKS
    assert "sensitive" not in str(rows) and "knd_" not in str(rows)
    for pat in first, second:
        assert client.get(TASKS, headers=pat).status_code == 401
    assert client.get(TASKS, headers=bob).status_code == 200


def test_token_ip_allowlist(client, headers, app):
    for entries in [[], ["bad"], ["192.0.2.17/24"], ["fe80::1%eth0"], ["::/129"]]:
        assert (
            client.post(
                MANAGE, headers=headers, json={"name": "x", "ip_allowlist": entries}
            ).status_code
            == 422
        )
    ips = ["192.0.2.18", "198.51.100.0/28", "2001:db8::/64"]
    pat, info = create(client, headers, ip_allowlist=ips)
    path = MANAGE + "/" + info["id"]
    assert (
        client.patch(path, headers=headers, json={"name": "Updated"}).json()["ip_allowlist"] == ips
    )
    assert client.get(TASKS, headers={**pat, "X-Forwarded-For": ips[0]}).status_code == 403
    for host, status in [
        ("192.0.2.18", 200),
        ("198.51.100.15", 200),
        ("2001:db8::1", 200),
        ("192.0.2.19", 403),
        ("198.51.100.16", 403),
        ("2001:db8:0:1::1", 403),
    ]:
        # The client fixture already owns the application lifespan.
        with closing(TestClient(app, client=(host, 1234))) as remote:
            assert remote.get(TASKS, headers=pat).status_code == status, host
    assert client.get(MANAGE, headers=headers).json()[0]["last_used_ip"] == "2001:db8::1"
    assert client.get(MANAGE + "/activity", headers=headers).json()[0]["status"] == 403
    rotated = client.post(path + "/regenerate", headers=headers, json={}).json()
    assert rotated["token"]["ip_allowlist"] == ips
    new = {"Authorization": "Bearer " + rotated["secret"]}
    assert client.get(TASKS, headers=new).status_code == 403
    assert (
        client.patch(
            path, headers=headers, json={"name": "Updated", "ip_allowlist": None}
        ).status_code
        == 200
    )
    assert client.get(TASKS, headers=new).status_code == 200


def test_activity_records_resource_ids_without_raw_input(
    client, headers, create_tag, create_workspace
):
    pat, _ = create(client, headers, "full")
    task = client.post(TASKS, headers=pat, json={"title": "Review"}).json()
    path = TASKS + "/" + task["id"]
    tag = "/api/v1/tags/" + create_tag("Review") + "/tasks"
    workspace = "/api/v1/workspaces/" + create_workspace()["id"]
    assert client.get(path, headers=pat, params={"query": "private"}).status_code == 200
    assert client.post(path + "/pause", headers=pat, json={}).status_code == 422
    assert client.get(tag, headers=pat).status_code == 200
    assert client.patch(workspace, headers=pat, json={"name": "Edited"}).status_code == 200
    assert client.get(TASKS + "/private", headers=pat).status_code == 422
    rows = client.get(MANAGE + "/activity", headers=headers).json()
    assert [row["endpoint"] for row in rows] == [
        TASKS + "/{todo_id}",
        workspace,
        tag,
        path + "/pause",
        path,
        TASKS,
    ]
    assert "private" not in str(rows)
    usage = client.get(MANAGE + "/usage/history", headers=headers).json()["series"][0]
    assert "private" not in str(usage) and task["id"] not in str(usage)
    assert sum(d["endpoints"].get("GET /tasks/{todo_id}", 0) for d in usage["daily"].values()) == 2


def test_edit_permission_in_place(client, headers, token):
    pat, info = create(client, headers)
    path = MANAGE + "/" + info["id"]
    payload = {"name": info["name"], "permission": "write"}
    assert (
        client.patch(
            path, headers={"Authorization": "Bearer " + token("bob")}, json=payload
        ).status_code
        == 404
    )
    assert (
        client.patch(path, headers=headers, json={**payload, "permission": "admin"}).status_code
        == 422
    )
    updated = client.patch(path, headers=headers, json=payload).json()
    assert updated == {**info, "permission": "write"}
    assert (
        client.patch(path, headers=headers, json={"name": "Renamed"}).json()["permission"]
        == "write"
    )
    assert client.post(TASKS, headers=pat, json={"title": "Test"}).status_code == 201
    assert (
        client.patch(path, headers=headers, json={**payload, "permission": "read"}).status_code
        == 200
    )
    assert client.post(TASKS, headers=pat, json={"title": "Test"}).status_code == 403


def test_usage_counts_outlive_activity_and_tokens(client, headers, token, monkeypatch):
    monkeypatch.setattr("kansodo.api.token_events.HISTORY_LIMIT", 1)
    path = MANAGE + "/usage/history"
    assert client.get(path, headers=headers).json()["series"] == []
    pat, info = create(client, headers)
    for _ in range(2):
        assert client.get(TASKS, headers=pat).status_code == 200
    assert client.post(TASKS, headers=pat, json={}).status_code == 403
    rows = client.get(MANAGE + "/activity", headers=headers).json()
    assert len(rows) == 1 and rows[0]["duration_ms"] >= 0
    assert rows[0]["revoked"] is False
    assert client.get(path, headers=headers).json()["series"][0]["revoked"] is False
    assert client.delete(MANAGE + "/" + info["id"], headers=headers).status_code == 204
    assert client.get(MANAGE + "/activity", headers=headers).json()[0]["revoked"] is True
    (item,) = client.get(path, headers=headers).json()["series"]
    assert item["revoked"] is True
    assert item["token_id"] == info["id"]
    assert len(item["hours"]) == 24 and len(item["days"]) == 30
    assert sum(item["hours"]) == sum(item["days"]) == 3
    for window in ("hourly", "daily"):
        details = list(item[window].values())
        assert sum(d["failures"] for d in details) == 1
        assert sum(sum(d["durations"].values()) for d in details) == 3
        assert sum(d["endpoints"].get("GET /tasks", 0) for d in details) == 2
        assert sum(d["endpoints"].get("POST /tasks", 0) for d in details) == 1
    assert (
        client.get(path, headers={"Authorization": "Bearer " + token("bob")}).json()["series"] == []
    )


def test_usage_local_midnight(client, headers, monkeypatch):
    when = datetime(2026, 12, 1, 18, 14, tzinfo=UTC)
    pat, _ = create(client, headers, expires_at=None)
    monkeypatch.setattr("kansodo.api.public.utc_now", lambda: when)
    monkeypatch.setattr("kansodo.api.routes.tokens.utc_now", lambda: when)
    client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": "Asia/Kathmandu"}
    ).raise_for_status()
    assert client.get(TASKS, headers=pat).status_code == 200
    when += timedelta(minutes=2)
    assert client.get(TASKS, headers=pat).status_code == 200
    history = client.get(MANAGE + "/usage/history", headers=headers).json()
    assert history["today"] == "2026-12-02"
    assert history["series"][0]["days"][-2:] == [1, 1]
    assert history["series"][0]["hours"][-2:] == [1, 1]

    # At each window boundary only the request after local midnight remains.
    when += timedelta(hours=23)
    series = client.get(MANAGE + "/usage/history", headers=headers).json()["series"][0]
    assert series["hours"] == [1] + [0] * 23
    assert set(series["hourly"]) == {"0"}
    when += timedelta(days=29)
    series = client.get(MANAGE + "/usage/history", headers=headers).json()["series"][0]
    assert series["days"] == [1] + [0] * 29
    assert set(series["daily"]) == {"0"}
    assert not series["hourly"]


def test_reference_errors_match_public_operations(client, headers, spec):
    paths = spec["paths"]
    for path, methods in paths.items():
        for method, op in methods.items():
            responses = op["responses"]
            if path == "/health":
                assert set(responses) == {"200", "503"}
                continue
            assert {"401", "403", "429", "503"} <= responses.keys()
            assert ("413" in responses) == ("requestBody" in op)
            if "413" in responses:
                content = responses["413"]["content"]
                assert content["text/plain"]["example"] == "Request Entity Too Large"
                assert "application/json" in content
            if path.startswith("/tasks/{todo_id}") and method != "get":
                assert "future occurrences" in responses["404"]["description"]
            if method == "get" or path in {"/tasks/preview", "/tasks/schedule"}:
                assert "409" not in responses
            if path in {"/tasks/preview", "/tasks/schedule", "/tags", "/workspaces"}:
                assert "404" not in responses

    pat, _ = create(client, headers, "full")

    def check(method, path, status, resource_id="", **kwargs):
        url = path.replace("{workspace_id}", resource_id).replace("{todo_id}", resource_id)
        result = client.request(method, "/api/v1" + url, headers=pat, **kwargs)
        assert result.status_code == status
        response = paths[path][method]["responses"][str(status)]
        media = response["content"]["application/json"]
        if "examples" in media:
            assert result.json() in [item["value"] for item in media["examples"].values()]
        else:
            assert result.json() == media["example"]

    home = client.get("/api/v1/workspaces", headers=pat).json()[0]
    check("delete", "/workspaces/{workspace_id}", 409, home["id"])
    check("post", "/workspaces", 409, json={"name": home["name"]})
    check("get", "/tasks/{todo_id}", 404, str(uuid4()))
    check("get", "/analytics", 422, params={"start": "2030-01-01"})
    check("post", "/tasks", 413, content=b" " * 65537)
    check("post", "/tasks", 422, json={"title": "Review", "reminder": 15})
    series = client.post(
        TASKS,
        headers=pat,
        json={
            "title": "Standup",
            "due_date": "2099-01-07",
            "due_time": "09:30",
            "reminder": 15,
            "recurrence": {"frequency": "day"},
        },
    ).json()
    check("patch", "/tasks/{todo_id}", 422, series["id"], json={"due_date": None})
    check("patch", "/tasks/{todo_id}", 422, series["id"], json={"due_time": None})
    task = client.post(TASKS, headers=pat, json={"title": "Review"}).json()
    check("post", "/tasks/{todo_id}/resume", 409, task["id"])
    check(
        "patch",
        "/tasks/{todo_id}",
        409,
        task["id"],
        params={"expected_updated_at": "2000-01-01T00:00:00Z"},
        json={"completed": True},
    )


def test_patch_schemas_distinguish_omission_from_null(spec):
    from kansodo.schemas import TodoUpdate, WorkspaceUpdate
    from pydantic import ValidationError

    schemas = spec["components"]["schemas"]
    for model, nullable in (
        (TodoUpdate, {"due_date", "due_time", "recurrence", "reminder"}),
        (WorkspaceUpdate, set()),
    ):
        schema = schemas[model.__name__]
        assert not schema.get("required")
        model.model_validate({})
        for key, prop in schema["properties"].items():
            assert "title" not in prop
            if key in nullable:
                assert {"type": "null"} in prop["anyOf"]
                model.model_validate({key: None})
            else:
                assert {"type": "null"} not in prop.get("anyOf", [])
                with pytest.raises(ValidationError):
                    model.model_validate({key: None})

    overdue = schemas["Recurrence"]["properties"]["overdue"]
    assert "default" not in overdue
    assert "account default" in overdue["description"]
    assert "current policy" in overdue["description"]


def test_reference_response_shapes(client, headers, create_workspace, spec):
    from kansodo.api.reference import BODIES
    from kansodo.api.reference_responses import RESPONSES
    from pydantic import TypeAdapter

    pat, _ = create(client, headers, "full")

    def check(method, path, *, tag_id=None, **kwargs):
        op = spec["paths"][path][method]
        model = RESPONSES[op["operationId"]]
        media = op["responses"]["200"]["content"]["application/json"]
        assert media["schema"] == {"$ref": f"#/components/schemas/{model.__name__}"}
        assert spec["components"]["schemas"][model.__name__]["properties"]
        adapter = TypeAdapter(model)
        adapter.validate_python(media["example"], extra="forbid")
        response = client.request(
            method, "/api/v1" + path.format(tag_id=tag_id), headers=pat, **kwargs
        )
        assert response.status_code == 200
        adapter.validate_json(response.content, extra="forbid")
        return response.json()

    check("get", "/health")
    check("post", "/tasks/schedule", json=BODIES["schedule"])
    tag = client.post("/api/v1/tags", headers=pat, json=BODIES["create_tag"]).json()
    payload = {
        **BODIES["create_todo"],
        "workspace_id": create_workspace()["id"],
        "tag_ids": [tag["id"]],
    }
    task = client.post(TASKS, headers=pat, json=payload).json()
    assert check("get", "/tags/{tag_id}/tasks", tag_id=tag["id"])["total"] == 1
    day = task["created_at"][:10]
    for compact in (True, False):
        params = {"start": day, "end": day, "compact": compact}
        report = check("get", "/analytics", params={**params, "hourly": True})
        assert report["tasks"] and report["days"] and report["hours"]
        assert check("get", "/task-history", params=params)["items"]
    assert client.delete(f"{TASKS}/{task['id']}", headers=pat).status_code == 204
    history = check("get", "/task-history", params={"start": day, "end": day})
    assert history["items"][0]["id"] is None


def test_usage_history_combines_multiple_cursor_batches(
    app, client, headers, owner_id, monkeypatch
):
    now = datetime(2026, 12, 15, 12, tzinfo=UTC)
    monkeypatch.setattr("kansodo.api.routes.tokens.utc_now", lambda: now)
    token_id = uuid4()
    with app.state.session_factory() as session:
        session.execute(
            insert(TokenUsage),
            [
                dict(
                    owner_id=owner_id,
                    token_id=token_id,
                    name="Latest" if i == 0 else "Original",
                    bucket=now - timedelta(minutes=15 * i),
                    requests=2,
                    durations={"20": 2},
                )
                for i in range(501)
            ],
        )
        session.commit()
    (series,) = client.get(MANAGE + "/usage/history", headers=headers).json()["series"]
    assert series["name"] == "Latest"
    assert sum(series["days"]) == 1002
    assert sum(series["hours"]) == 2 * (23 * 4 + 1)
    assert sum(row["durations"]["20"] for row in series["daily"].values()) == 1002


def test_guide_reminder_examples(client, headers, spec):
    import re

    pat, _ = create(client, headers, "write")
    section = spec["info"]["description"].split("## Email reminders")[1].split("## ")[0]
    examples = re.findall(r"```json\n(.*?)\n```", section, re.S)
    assert len(examples) == 2
    for example in examples:
        data = json.loads(example)
        task = client.post(TASKS, headers=pat, json=data).json()
        path = TASKS + "/" + task["id"]
        assert task["reminder"] == data["reminder"]
        assert (
            client.patch(path, headers=pat, json={"title": "Renamed"}).json()["reminder"]
            == data["reminder"]
        )
        result = client.patch(path, headers=pat, json={"reminder": None})
        assert result.status_code == 200 and result.json().get("reminder") is None
    assert not any("snooze" in path for path in spec["paths"])


@pytest.mark.parametrize("age", [300, 3600, -600, None, "invalid", True])
def test_token_creation_requires_recent_authentication(client, token, age):
    auth_time = int(datetime.now(UTC).timestamp()) - age if type(age) is int else age
    headers = {"Authorization": "Bearer " + token(auth_time=auth_time)}
    result = client.post(MANAGE, headers=headers, json={"name": "test", "expires_at": None})
    assert result.status_code == 403
    assert result.json()["detail"]["code"] == "reauthentication_required"
    assert client.get(MANAGE, headers=headers).json() == []


def test_token_reauthentication_matrix(client, token, create_workspace):
    now = int(datetime.now(UTC).timestamp())
    recent = {"Authorization": "Bearer " + token(auth_time=now - 250)}
    stale = {"Authorization": "Bearer " + token(auth_time=now - 600)}
    work = create_workspace()["id"]
    home = client.get("/api/workspaces", headers=recent).json()[0]["id"]
    pat, info = create(client, recent, "full", expires_at=None)
    assert info["expires_at"] is None
    path = MANAGE + "/" + info["id"]

    def edit(auth, **changes):
        return client.patch(path, headers=auth, json={"name": "Updated", **changes})

    assert edit(stale).status_code == 200
    assert (
        edit(
            stale,
            permission="write",
            workspace_ids=[work],
            ip_allowlist=["192.0.2.0/25", "192.0.2.128/25", "2001:db8::/32", "127.0.0.1"],
        ).status_code
        == 200
    )
    assert edit(stale, ip_allowlist=["192.0.2.0/24", "2001:db8::1"]).status_code == 200
    assert edit(stale, ip_allowlist=["192.0.2.1"]).status_code == 200
    saved = client.get(MANAGE, headers=stale).json()
    for change in [
        {"permission": "full"},
        {"workspace_ids": None},
        {"workspace_ids": [home]},
        {"workspace_ids": [work, home], "permission": "read"},
        {"ip_allowlist": None},
        {"ip_allowlist": ["192.0.2.0/24"]},
        {"ip_allowlist": ["192.0.2.1", "::1"]},
    ]:
        assert edit(stale, **change).status_code == 403
    assert client.post(path + "/regenerate", headers=stale, json={}).status_code == 403
    assert client.get(MANAGE, headers=stale).json() == saved
    assert edit(recent, permission="full", workspace_ids=None, ip_allowlist=None).status_code == 200
    assert client.get(TASKS, headers=pat).status_code == 200
    assert (
        client.post(path + "/regenerate", headers=recent, json={"expires_at": None}).status_code
        == 200
    )
    assert client.delete(path, headers=stale).status_code == 204
    create(client, recent)
    assert client.delete(MANAGE, headers=stale).status_code == 204
