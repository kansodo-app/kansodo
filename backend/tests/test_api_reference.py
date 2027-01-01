import json
import re
from datetime import UTC, datetime
from urllib.parse import parse_qs
from uuid import uuid4

import pytest
from api_helpers import TASKS, create_token
from fastapi.testclient import TestClient
from kansodo.config import Settings
from kansodo.main import create_app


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


@pytest.fixture
def request_examples(spec):
    return {
        operation["operationId"]: operation["requestBody"]["content"]["application/json"]["example"]
        for methods in spec["paths"].values()
        for operation in methods.values()
        if "requestBody" in operation
    }


def sample_query(operation):
    # All three published languages must use the same query.
    queries = set()
    for sample in operation["x-codeSamples"]:
        match = re.search(r"""\?[^"'\s]+""", sample["source"])
        assert match, sample["lang"]
        queries.add(match.group())
    assert len(queries) == 1
    return queries.pop()


@pytest.fixture
def example_clock(monkeypatch):
    # The published January 2030 schedules and reminders must be in the future.
    now = datetime(2030, 1, 1, tzinfo=UTC)
    monkeypatch.setattr("kansodo.api.routes.tasks.local_today", lambda *_: now.date())
    monkeypatch.setattr("kansodo.api.dependencies.local_today", lambda *_: now.date())
    monkeypatch.setattr("kansodo.reminders.utc_now", lambda: now)


@pytest.mark.usefixtures("example_clock")
def test_public_api_examples_perform_the_documented_operations(
    client, headers, spec, request_examples
):
    pat, _ = create_token(client, headers, "full")

    def call(method, path, example=None, **overrides):
        kwargs = {"json": {**request_examples[example], **overrides}} if example else {}
        response = client.request(method, "/api/v1/" + path, headers=pat, **kwargs)
        assert response.is_success, response.text
        assert "x-ratelimit-remaining" in response.headers
        assert "retry-after" not in response.headers
        if response.status_code != 204:
            return response.json()

    preview = call("POST", "tasks/preview", "preview_recurrence")
    assert preview == ["2030-01-09", "2030-01-11", "2030-01-14"]
    schedule = call("POST", "tasks/schedule", "preview_schedule")
    assert schedule["dates"] == ["2030-01-07", preview[0]]
    assert schedule["remaining"] == 2 and schedule["final"] == preview[0]
    assert call("GET", "analytics")["tasks"] == []
    history_query = sample_query(spec["paths"]["/task-history"]["get"])
    assert call("GET", "task-history" + history_query)["total"] == 0
    workspace = call("POST", "workspaces", "create_workspace")
    ws = "workspaces/" + workspace["id"]
    assert (
        call("PATCH", ws, "update_workspace")["name"]
        == request_examples["update_workspace"]["name"]
    )
    tag = "tags/" + call("POST", "tags", "create_tag")["id"]
    edited = call("PATCH", tag, "update_tag")
    assert edited["color"] == request_examples["update_tag"]["color"]
    assert edited["name"] == request_examples["create_tag"]["name"]
    assert call("GET", tag + "/tasks") == {"total": 0, "items": [], "page": 1, "page_size": 25}
    call("DELETE", tag)
    created = call("POST", "tasks", "create_task", workspace_id=workspace["id"])
    assert created["workspace_id"] == workspace["id"]
    query = sample_query(spec["paths"]["/tasks"]["get"]).replace(
        request_examples["create_task"]["workspace_id"], workspace["id"]
    )
    assert call("GET", "tasks" + query)["items"][0]["id"] == created["id"]
    task = "tasks/" + created["id"]
    assert call("PATCH", task, "update_task")["completed"] is True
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
    assert [item["is_primary"] for item in example("/workspaces")] == [True, False]
    assert "is_primary" in spec["components"]["schemas"]["WorkspaceRead"]["required"]
    assert task["tag_ids"] == recurring["tag_ids"] == [tag["id"]]
    assert len({item["id"] for item in (task, recurring, tag, workspace)}) == 4
    assert example("/tasks/{task_id}") == {k: v for k, v in task.items() if k != "reminder_at"}
    assert task["due_time"] < recurring["due_time"]
    assert [row["id"] for row in example("/tags/{tag_id}/tasks")["items"]] == [
        task["id"],
        recurring["id"],
    ]
    assert (
        example("/tags/{tag_id}", "patch")["task_count"] == example("/tags")[0]["task_count"] == 2
    )
    assert (
        example("/workspaces/{workspace_id}", "patch")["open_count"] == workspace["open_count"] + 2
    )
    paused = example("/tasks/{task_id}/pause", "post")
    resumed = example("/tasks/{task_id}/resume", "post")
    assert recurring["updated_at"] < paused["updated_at"] < resumed["updated_at"]
    history = example("/task-history")["items"]
    report = example("/analytics")
    assert report["days"][0]["completed"] == len(history) == 1
    assert report["days"][0]["day"] == history[0]["occurred_at"][:10]
    assert history[0]["occurred_at"] == example("/tasks/{task_id}", "patch")["completed_at"]
    assert report["recurring"]["series"][0]["id"] == recurring["series_id"]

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


def test_guarded_task_samples_use_the_version_of_the_intended_occurrence(spec):
    paths = spec["paths"]
    items = paths["/tasks"]["get"]["responses"]["200"]["content"]["application/json"]["example"][
        "items"
    ]
    paused = paths["/tasks/{task_id}/pause"]["post"]["responses"]["200"]["content"][
        "application/json"
    ]["example"]
    for path, method, task in [
        ("/tasks/{task_id}", "patch", items[0]),
        ("/tasks/{task_id}", "delete", items[0]),
        ("/tasks/{task_id}/pause", "post", items[1]),
        ("/tasks/{task_id}/resume", "post", paused),
        ("/tasks/{task_id}/skip", "post", items[1]),
    ]:
        query = sample_query(paths[path][method])
        assert parse_qs(query[1:])["expected_updated_at"] == [task["updated_at"]]


def test_weekly_guide_preserves_the_rule_and_guards_against_skips(client, headers, spec):
    guide = (
        spec["info"]["description"]
        .split("## Automate a weekly review")[1]
        .split("## Activity reports")[0]
    )
    replacement = json.loads(re.search(r'`(\{"recurrence":\{.*?\}\})`', guide).group(1))
    token, _ = create_token(client, headers, "full")
    original = client.post(
        TASKS,
        headers=token,
        json={
            "title": "Weekly review",
            "due_date": "2030-01-07",
            "reminder": None,
            "recurrence": {"frequency": "week", "weekdays": [0], "remaining": 12},
        },
    ).json()
    path = f"{TASKS}/{original['id']}"
    updated = client.patch(path, headers=token, json=replacement).json()
    assert updated["recurrence"] == {**original["recurrence"], "interval": 2}
    version = {"expected_updated_at": updated["updated_at"]}
    client.post(
        path + "/skip",
        headers=token,
        params={**version, "scheduled_date": updated["scheduled_date"]},
    ).raise_for_status()
    assert (
        client.patch(path, headers=token, params=version, json={"completed": True}).status_code
        == 409
    )
    assert client.delete(path, headers=token, params=version).status_code == 409

    # PATCH is partial at the task level only. Omitting options in the rule resets them.
    result = client.patch(path, headers=token, json={"recurrence": {"frequency": "week"}}).json()
    assert result["recurrence"]["weekdays"] == []
    assert result["recurrence"]["remaining"] is None


def test_reference_explains_query_parameters(spec):
    queries = {}
    for methods in spec["paths"].values():
        for op in methods.values():
            for param in op["parameters"]:
                assert param.get("description"), param["name"]
                if param["in"] == "query":
                    assert {"type": "null"} not in param["schema"].get("anyOf", [])
                    key = op["operationId"], param["name"]
                    queries[key] = param["description"]
    assert "request body" in queries["update_task", "workspace_id"]
    assert "409" in queries["update_task", "expected_updated_at"]
    assert "inclusive" in queries["get_activity_report", "series_start"]
    assert "same date" in queries["list_task_history", "hour_index"]


def test_reference_documents_time_weekdays_and_authentication(spec):
    assert "UTC with a `Z` suffix" in spec["info"]["description"]
    assert "localhost" not in spec["info"]["description"]
    scheme = spec["components"]["securitySchemes"]["HTTPBearer"]
    assert scheme["x-displayName"] == "Bearer token"
    assert "personal access token" in scheme["description"]
    parameters = spec["paths"]["/task-history"]["get"]["parameters"]
    weekday = next(p for p in parameters if p["name"] == "weekday")
    assert weekday["schema"] == {"type": "integer", "minimum": 0, "maximum": 6}
    schemas = spec["components"]["schemas"]
    for name in ("RecurrencePreview", "SchedulePreview"):
        assert schemas[name]["additionalProperties"] is False
    for field in [
        weekday,
        schemas["Recurrence"]["properties"]["weekdays"],
        schemas["MonthlyWeekday"]["properties"]["weekday"],
        schemas["MonthlyWeekday"]["properties"]["working_days"],
    ]:
        assert "Monday = 0 through Sunday = 6" in field["description"]
    assert "weekday=0" in spec["info"]["description"]
    for name in ("TaskCreate", "TaskUpdate", "TaskRead", "TaskListItem"):
        due_time = schemas[name]["properties"]["due_time"]["anyOf"][0]
        assert "format" not in due_time
        for value in ("00:00", "09:30", "23:59"):
            assert re.fullmatch(due_time["pattern"], value)
        for value in ("9:30", "24:00", "12:60", "09:30:00"):
            assert not re.fullmatch(due_time["pattern"], value)


def test_guide_matches_public_api(client, headers, spec):

    from kansodo.api.reference import PERMISSIONS
    from kansodo.schemas import TaskPage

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
    tasks = TaskPage.model_validate(page["example"])
    assert tasks.total == len(tasks.items)
    assert any(task.recurrence and task.tag_ids for task in tasks.items)

    pat, _ = create_token(client, headers)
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


def test_reference_errors_match_public_operations(client, headers, spec):
    paths = spec["paths"]
    for path, methods in paths.items():
        for method, op in methods.items():
            responses = op["responses"]
            assert "text/plain" in responses["500"]["content"]
            if path == "/health":
                assert set(responses) == {"200", "422", "500", "503"}
                continue
            assert {"401", "403", "429", "503"} <= responses.keys()
            assert responses["401"]["headers"]["WWW-Authenticate"]["example"] == "Bearer"
            for case in (
                responses["422"]["content"]["application/json"].get("examples", {}).values()
            ):
                assert case["description"]
            for code in ("408", "413"):
                assert (code in responses) == ("requestBody" in op)
                if code in responses:
                    assert "headers" not in responses[code]
            if "413" in responses:
                content = responses["413"]["content"]
                assert content["text/plain"]["example"] == "Request Entity Too Large"
                assert "application/json" in content
            if path.startswith("/tasks/{task_id}") and method != "get":
                assert "future occurrences" in responses["404"]["description"]
            if method == "get" or path in {"/tasks/preview", "/tasks/schedule"}:
                assert "409" not in responses
            if path in {"/tasks/preview", "/tasks/schedule", "/tags", "/workspaces"}:
                assert "404" not in responses

    pat, _ = create_token(client, headers, "full")

    def check(method, path, status, resource_id="", **kwargs):
        url = path.replace("{workspace_id}", resource_id).replace("{task_id}", resource_id)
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
    check("get", "/tasks/{task_id}", 404, str(uuid4()))
    check("get", "/analytics", 422, params={"start": "2030-01-01"})
    check("get", "/analytics", 422, params={"priorty": "high"})
    check("get", "/analytics", 422, params={"series_start": "2030-01-01"})
    check("get", "/analytics", 422, params={"hourly": True})
    check(
        "get",
        "/task-history",
        422,
        params={"start": "2030-01-01", "end": "2030-01-02", "hour_index": 1},
    )
    check("post", "/tasks", 422, json={"title": "Review", "tag_ids": [str(uuid4())]})
    check(
        "post",
        "/tasks",
        422,
        json={
            "title": "Review",
            "due_date": "2030-01-02",
            "recurrence": {"frequency": "day", "until": "2030-01-01"},
        },
    )
    check("get", "/health", 422, params={"typo": "x"})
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
    check("patch", "/tasks/{task_id}", 422, series["id"], json={"due_date": None})
    check("patch", "/tasks/{task_id}", 422, series["id"], json={"due_time": None})
    task = client.post(TASKS, headers=pat, json={"title": "Review"}).json()
    check("post", "/tasks/{task_id}/resume", 409, task["id"])
    check(
        "patch",
        "/tasks/{task_id}",
        409,
        task["id"],
        params={"expected_updated_at": "2000-01-01T00:00:00Z"},
        json={"completed": True},
    )


def test_patch_schemas_distinguish_omission_from_null(spec):
    from kansodo.schemas import TaskUpdate, WorkspaceUpdate
    from pydantic import ValidationError

    schemas = spec["components"]["schemas"]
    for model, nullable in (
        (TaskUpdate, {"due_date", "due_time", "recurrence", "reminder"}),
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


@pytest.mark.usefixtures("example_clock")
def test_reference_response_shapes(client, headers, create_workspace, spec, request_examples):
    from kansodo.api import responses
    from pydantic import TypeAdapter

    pat, _ = create_token(client, headers, "full")

    def check(method, path, *, tag_id=None, **kwargs):
        op = spec["paths"][path][method]
        model = {
            "get_health": responses.Health,
            "preview_schedule": responses.Schedule,
            "get_activity_report": responses.ActivityReport,
            "list_task_history": responses.TaskHistory,
            "list_tagged_tasks": responses.TaggedTasks,
        }[op["operationId"]]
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
    check("post", "/tasks/schedule", json=request_examples["preview_schedule"])
    tag = client.post("/api/v1/tags", headers=pat, json=request_examples["create_tag"]).json()
    payload = {
        **request_examples["create_task"],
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


@pytest.mark.usefixtures("example_clock")
def test_guide_reminder_examples(client, headers, spec):
    pat, _ = create_token(client, headers, "write")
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


def test_guide_permission_error(client, headers, spec):
    guide = spec["info"]["description"]
    section = guide.split("## Error reference")[1].split("## Token management")[0]
    example = json.loads(section.split("```json")[1].split("```")[0])
    read_only, _ = create_token(client, headers)
    response = client.post(TASKS, headers=read_only, json={"title": "Read only"})
    assert response.status_code == 403
    assert response.json() == example


def test_guide_task_queries(client, headers, spec):
    guide = spec["info"]["description"]
    section = guide.split("## Filtering and pagination")[1].split("## Recurrence cookbook")[0]
    queries = re.findall(r"`GET /tasks\?([^`]+)`", section)
    assert queries
    read_only, _ = create_token(client, headers)
    for query in queries:
        response = client.get(f"{TASKS}?{query}", headers=read_only)
        assert response.status_code == 200, response.text


def test_creation_defaults_and_partial_tag_updates(spec):
    schemas = spec["components"]["schemas"]
    priority = schemas["TaskCreate"]["properties"]["priority"]
    assert "default" not in priority
    assert "account" in priority["description"]
    assert set(schemas["TagCreate"]["required"]) == {"name", "color"}
    assert not schemas["TagUpdate"].get("required")
    patch = spec["paths"]["/tags/{tag_id}"]["patch"]
    assert patch["requestBody"]["content"]["application/json"]["example"] == {"color": "ocean"}


def test_priority_contract_is_consistent(spec):
    for path in ["/tasks", "/tags/{tag_id}/tasks", "/analytics", "/task-history"]:
        op = spec["paths"][path]["get"]
        param = next(p for p in op["parameters"] if p["name"] == "priority")
        assert not param["required"]
        assert param["schema"]["type"] == "array"
        assert param["schema"]["maxItems"] == 3
        assert set(param["schema"]["items"]["enum"]) == {"high", "medium", "low", "all"}
        assert "Repeat" in param["description"]


def test_task_type_and_list_flags(spec):
    for path in ("/tasks", "/analytics", "/task-history"):
        params = spec["paths"][path]["get"]["parameters"]
        task_type = next(p for p in params if p["name"] == "task_type")
        assert task_type["schema"]["enum"] == ["all", "one_time", "recurring"]
        assert task_type["schema"]["default"] == "all"
        assert "`all`" in task_type["description"]
    item = spec["components"]["schemas"]["TaskListItem"]["properties"]
    assert "view=overdue" in item["overdue"]["description"]
    assert "series_status=final" in item["final_occurrence"]["description"]
    assert "first valid minute" in item["due_time"]["description"]


def test_status_contract_is_consistent(spec):
    for path in ("/tasks", "/analytics", "/task-history"):
        params = {p["name"]: p for p in spec["paths"][path]["get"]["parameters"]}
        assert "filter" not in params
        assert params["status"]["schema"]["enum"] == [
            "all",
            "open",
            "active",
            "paused",
            "completed",
        ]
        assert params["status"]["schema"]["default"] == "all"
        assert "paused" in params["status"]["description"]
    schemas = spec["components"]["schemas"]
    assert {"open", "active", "paused"} <= schemas["TaskCounts"]["properties"].keys()
    assert "open_count" in schemas["WorkspaceRead"]["properties"]


def test_stable_operation_ids_and_pagination(spec):
    operations = {op["operationId"] for path in spec["paths"].values() for op in path.values()}
    assert operations == {
        "list_tasks",
        "create_task",
        "get_task",
        "update_task",
        "delete_task",
        "preview_recurrence",
        "preview_schedule",
        "pause_series",
        "resume_series",
        "skip_occurrence",
        "list_workspaces",
        "create_workspace",
        "update_workspace",
        "delete_workspace",
        "list_tags",
        "create_tag",
        "update_tag",
        "delete_tag",
        "list_tagged_tasks",
        "get_activity_report",
        "list_task_history",
        "get_health",
    }
    assert len(operations) == sum(len(methods) for methods in spec["paths"].values())
    for anchor in re.findall(r"\(#operation/([a-z_]+)\)", spec["info"]["description"]):
        assert anchor in operations
    for path in ("/tasks", "/tags/{tag_id}/tasks", "/task-history"):
        op = spec["paths"][path]["get"]
        params = {p["name"]: p["schema"] for p in op["parameters"]}
        for name, default, maximum in [("page", 1, 1_000_000), ("page_size", 25, 100)]:
            assert params[name]["default"] == default
            assert params[name]["minimum"] == 1
            assert params[name]["maximum"] == maximum
        response = op["responses"]["200"]["content"]["application/json"]
        model = response["schema"]["$ref"].split("/")[-1]
        required = spec["components"]["schemas"][model]["required"]
        assert {"items", "total", "page", "page_size"} <= set(required)
        assert set(required) <= response["example"].keys()


def test_pagination_on_all_task_collections(client, headers, create_tag, today):
    tag = create_tag("Review")
    for title in ("First", "Second", "Third"):
        client.post(
            "/api/tasks", headers=headers, json={"title": title, "tag_ids": [tag]}
        ).raise_for_status()
    pat, _ = create_token(client, headers)
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        for path, filters in [
            ("/tasks", {}),
            (f"/tags/{tag}/tasks", {}),
            ("/task-history", {"start": today, "end": today, "kind": "created"}),
        ]:
            url = prefix + path
            first = client.get(url, headers=auth, params=filters).json()
            assert (first["page"], first["page_size"], first["total"]) == (1, 25, 3)
            for page, size in [(1, 2), (2, 2), (3, 2), (1_000_000, 100), (1, 1)]:
                params = {**filters, "page": page, "page_size": size}
                response = client.get(url, headers=auth, params=params)
                assert response.status_code == 200
                data = response.json()
                assert (data["page"], data["page_size"], data["total"]) == (page, size, 3)
                assert data["items"] == first["items"][(page - 1) * size : page * size]
            for invalid in [{"page": 0}, {"page": 1_000_001}, {"page_size": 0}, {"page_size": 101}]:
                assert (
                    client.get(url, headers=auth, params={**filters, **invalid}).status_code == 422
                )


def test_saved_rule_and_timed_examples_match_live_responses(spec, client, headers):
    schemas = spec["components"]["schemas"]
    assert schemas["Recurrence"]["required"] == ["frequency"]
    saved = schemas["SavedRecurrence"]
    assert set(saved["required"]) == set(saved["properties"])
    pat, _ = create_token(client, headers, "full")
    paths = spec["paths"]

    def example(path, method):
        return paths[path][method]["responses"]["200"]["content"]["application/json"]["example"]

    recurring = example("/tasks", "get")["items"][1]
    task = client.post(
        TASKS,
        headers=pat,
        json={
            "title": "Series",
            "due_date": recurring["due_date"],
            "due_time": recurring["due_time"],
            "recurrence": {"frequency": "week", "weekdays": [0, 2, 4]},
        },
    ).json()
    for row in [
        recurring,
        example("/tasks/{task_id}/pause", "post"),
        example("/tasks/{task_id}/resume", "post"),
    ]:
        assert row["recurrence"] == task["recurrence"]
        assert row["series_time"] == task["series_time"] == task["due_time"]
