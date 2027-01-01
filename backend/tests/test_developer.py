from contextlib import closing
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from api_helpers import MANAGE, TASKS, create_token
from fastapi.testclient import TestClient
from kansodo.api.rate_limits import RATE_LIMITS
from kansodo.db.models import PersonalToken, Task, TokenActivity, TokenUsage
from sqlalchemy import event, insert
from sqlalchemy.exc import SQLAlchemyError


def test_personal_token_is_disclosed_once_and_invalidated_on_rotation_and_revocation(
    client, headers, app, token
):
    pat, info = create_token(client, headers)
    path = MANAGE + "/" + info["id"]
    assert info["last_used_at"] is None and info["expires_at"]
    assert info["suffix"] == pat["Authorization"][-4:]
    assert client.get(TASKS, headers=headers).status_code == 401
    for endpoint in (MANAGE, "/api/account", "/api/account/export", "/api/tasks"):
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
    read, _ = create_token(client, headers)
    write, _ = create_token(client, headers, "write")
    full, _ = create_token(client, headers, "full")
    other, _ = create_token(client, {"Authorization": "Bearer " + token("bob")}, "full")
    assert client.post(TASKS, headers=read, json={"title": "Test"}).status_code == 403
    assert client.post("/api/v1/workspaces", headers=write, json={"name": "New"}).status_code == 403
    response = client.post(TASKS, headers=write, json={"title": "Test"})
    assert response.status_code == 201
    path = TASKS + "/" + response.json()["id"]
    assert client.get(path, headers=read).json()["title"] == "Test"
    assert client.get(path, headers=other).status_code == 404
    assert client.get("/api/tasks", headers=headers).json()["total"] == 1
    assert client.patch(path, headers=write, json={"completed": True}).json()["completed"]
    assert client.delete(path, headers=write).status_code == 403
    assert client.delete(path, headers=full).status_code == 204
    assert client.get("/api/v1/account", headers=full).status_code == 404
    assert client.get(MANAGE, headers=full).status_code == 401


def test_personal_token_cannot_replace_a_pending_web_undo(client, headers):
    pat, _ = create_token(client, headers, "full")
    undo = str(uuid4())
    saved = client.post(
        "/api/tasks", headers=headers, params={"undo_id": undo}, json={"title": "Web task"}
    )
    assert saved.status_code == 201
    response = client.post(
        TASKS, headers=pat, params={"undo_id": str(uuid4())}, json={"title": "API task"}
    )
    assert response.status_code == 422
    assert client.get(TASKS, headers=pat).json()["items"] == [saved.json()]
    assert client.post("/api/tasks/undo/" + undo, headers=headers).status_code == 204
    assert client.get(TASKS, headers=pat).json()["total"] == 0


def test_token_validation_expiration_and_account_quota(client, headers, monkeypatch):
    now = datetime(2027, 1, 1, tzinfo=UTC)
    monkeypatch.setattr("kansodo.api.routes.tokens.utc_now", lambda: now)
    monkeypatch.setattr("kansodo.api.public.utc_now", lambda: now)
    past = now - timedelta(days=1)
    for payload in (
        {},
        {"name": None},
        {"name": " "},
        {"name": "x", "expires_at": past.isoformat()},
        {"name": "x", "expires_at": now.isoformat()},
        {"name": "x", "permission": "admin"},
    ):
        assert client.post(MANAGE, headers=headers, json=payload).status_code == 422
    expires = now + timedelta(days=1)
    pat, info = create_token(client, headers, expires_at="2027-01-02T05:30:00+05:30")
    assert info["expires_at"] == "2027-01-02T00:00:00Z"
    now = expires - timedelta(seconds=1)
    assert client.get(TASKS, headers=pat).status_code == 200
    now = expires
    assert client.get(TASKS, headers=pat).status_code == 401
    now += timedelta(seconds=1)
    assert client.get(TASKS, headers=pat).status_code == 401
    # An expired token occupies a slot until the owner revokes it.
    event = client.get(MANAGE + "/activity", headers=headers).json()[0]
    assert event["revoked"] is False
    assert event["occurred_at"].endswith("Z")
    history = client.get(MANAGE + "/usage/history", headers=headers).json()
    assert history["hour"].endswith("Z")
    assert history["series"][0]["revoked"] is False
    for i in range(9):
        create_token(client, headers, name=str(i))
    assert client.post(MANAGE, headers=headers, json={"name": "Overflow"}).status_code == 409
    assert client.delete(MANAGE + "/" + info["id"], headers=headers).status_code == 204
    create_token(client, headers, name="Replacement")


def test_shared_rate_limit(monkeypatch, request):
    monkeypatch.setitem(RATE_LIMITS, "developer", "1/15 minutes")
    client = request.getfixturevalue("client")
    headers = request.getfixturevalue("headers")
    first, _ = create_token(client, headers)
    second, _ = create_token(client, headers)
    success = client.get(TASKS, headers=first)
    assert success.status_code == 200
    assert success.headers["x-ratelimit-remaining"] == "0"
    assert "retry-after" not in success.headers
    response = client.get("/api/v1/tags", headers=second)
    assert response.status_code == 429 and int(response.headers["retry-after"]) > 0
    assert client.get("/api/tasks", headers=headers).status_code == 200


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
        "/api/tasks", headers=headers, json={"title": "Private", "tag_ids": [tag]}
    ).json()
    pat, info = create_token(client, headers, "full", workspace_ids=[work])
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
        "/api/tasks",
        headers=headers,
        json={"title": "Plan", "due_date": "2099-01-04", "recurrence": {"frequency": "day"}},
    ).json()
    path = TASKS + "/" + original["id"]
    moved = client.patch(
        "/api/tasks/" + original["id"],
        headers=headers,
        json={"workspace_id": work, "scope": "one"},
    ).json()
    assert moved["workspace_id"] == work
    pat, info = create_token(client, headers, "full", workspace_ids=[work])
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
    pat, _ = create_token(client, headers, "full", workspace_ids=[work])

    def tagged_task(title, **scope):
        saved = client.post(
            "/api/tasks", headers=headers, json={"title": title, "tag_ids": [tag], **scope}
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
        "page": 1,
        "page_size": 25,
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
    bob, _ = create_token(client, other)
    first, info = create_token(client, headers)
    second, _ = create_token(client, headers)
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
    pat, info = create_token(client, headers, ip_allowlist=ips)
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
    pat, _ = create_token(client, headers, "full")
    task = client.post(TASKS, headers=pat, json={"title": "Review"}).json()
    path = TASKS + "/" + task["id"]
    tag = "/api/v1/tags/" + create_tag("Review") + "/tasks"
    workspace = "/api/v1/workspaces/" + create_workspace()["id"]
    assert client.get(path, headers=pat, params={"query": "private"}).status_code == 422
    assert client.post(path + "/pause", headers=pat, json={}).status_code == 422
    assert client.get(tag, headers=pat).status_code == 200
    assert client.patch(workspace, headers=pat, json={"name": "Edited"}).status_code == 200
    assert client.get(TASKS + "/private", headers=pat).status_code == 422
    rows = client.get(MANAGE + "/activity", headers=headers).json()
    assert [row["endpoint"] for row in rows] == [
        TASKS + "/{task_id}",
        workspace,
        tag,
        path + "/pause",
        path,
        TASKS,
    ]
    assert "private" not in str(rows)
    usage = client.get(MANAGE + "/usage/history", headers=headers).json()["series"][0]
    assert "private" not in str(usage) and task["id"] not in str(usage)
    assert sum(d["endpoints"].get("GET /tasks/{task_id}", 0) for d in usage["daily"].values()) == 2


def test_activity_storage_failure_does_not_hide_a_committed_task(app, client, headers, caplog):
    pat, _ = create_token(client, headers, "write")
    factory = app.state.session_factory

    def fail_activity_insert(session, _context):
        if any(isinstance(row, TokenActivity) for row in session.new):
            raise SQLAlchemyError("private database details")

    event.listen(factory, "after_flush", fail_activity_insert)
    try:
        result = client.post(TASKS, headers=pat, json={"title": "Keep this task"})
    finally:
        event.remove(factory, "after_flush", fail_activity_insert)

    assert result.status_code == 201
    assert "private database details" not in result.text + caplog.text
    assert client.get("/api/tasks", headers=headers).json()["items"] == [result.json()]
    assert client.get(MANAGE + "/activity", headers=headers).json() == []
    assert client.get(MANAGE + "/usage/history", headers=headers).json()["series"] == []

    assert client.get(TASKS, headers=pat).status_code == 200
    [record] = client.get(MANAGE + "/activity", headers=headers).json()
    assert record["method"] == "GET" and record["status"] == 200
    [usage] = client.get(MANAGE + "/usage/history", headers=headers).json()["series"]
    assert sum(usage["days"]) == 1


def test_edit_permission_in_place(client, headers, token):
    pat, info = create_token(client, headers)
    path = MANAGE + "/" + info["id"]
    payload = {"permission": "write"}
    for name in [None, " ", "x" * 61]:
        assert client.patch(path, headers=headers, json={"name": name}).status_code == 422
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
    pat, info = create_token(client, headers)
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
    pat, _ = create_token(client, headers, expires_at=None)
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


@pytest.fixture
def login_clock(monkeypatch):
    # Freeze only the interactive login check. JWT issuance and expiry use the real clock.
    now = 1_800_000_000
    monkeypatch.setattr("kansodo.api.routes.tokens.time", lambda: now)
    return now


def test_token_creation_requires_recent_authentication(client, token, login_clock, subtests):
    now = login_clock
    for auth_time in (now - 300, now - 3600, now + 1, None, "invalid", True):
        with subtests.test(auth_time=auth_time):
            headers = {"Authorization": "Bearer " + token(auth_time=auth_time)}
            result = client.post(MANAGE, headers=headers, json={"name": "test", "expires_at": None})
            assert result.status_code == 403
            assert result.json()["detail"] == {"code": "reauthentication_required"}
            assert client.get(MANAGE, headers=headers).json() == []

    recent = {"Authorization": "Bearer " + token(auth_time=now - 299)}
    create_token(client, recent, expires_at=None)


def test_expanding_or_rotating_a_token_requires_fresh_login(
    client, token, create_workspace, login_clock
):
    now = login_clock
    recent = {"Authorization": "Bearer " + token(auth_time=now)}
    stale = {"Authorization": "Bearer " + token(auth_time=now - 600)}
    work = create_workspace()["id"]
    home = client.get("/api/workspaces", headers=recent).json()[0]["id"]
    pat, info = create_token(client, recent, "full", expires_at=None)
    assert info["expires_at"] is None
    path = MANAGE + "/" + info["id"]

    def edit(auth, **changes):
        return client.patch(path, headers=auth, json=changes)

    assert edit(stale, name="Updated").status_code == 200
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
        denied = edit(stale, name="Must not persist", **change)
        assert denied.status_code == 403, change
        assert denied.json()["detail"] == {"code": "reauthentication_required"}
    denied = client.post(path + "/regenerate", headers=stale, json={})
    assert denied.status_code == 403
    assert denied.json()["detail"] == {"code": "reauthentication_required"}
    assert client.get(MANAGE, headers=stale).json() == saved
    assert edit(recent, permission="full", workspace_ids=None, ip_allowlist=None).status_code == 200
    assert client.get(TASKS, headers=pat).status_code == 200
    assert (
        client.post(path + "/regenerate", headers=recent, json={"expires_at": None}).status_code
        == 200
    )
    assert client.delete(path, headers=stale).status_code == 204
    create_token(client, recent)
    assert client.delete(MANAGE, headers=stale).status_code == 204


@pytest.mark.parametrize("restored", [False, True])
@pytest.mark.parametrize("action", ["read", "create", "edit"])
def test_scoped_tag_visibility_advances_before_first_request(
    client, headers, app, create_workspace, create_tag, today, restored, action
):
    workspace = create_workspace()["id"]
    pat, _ = create_token(client, headers, "full", workspace_ids=[workspace])
    tag = create_tag("Seasonal")
    payload = {"title": "Report", "workspace_id": workspace}
    target = client.post("/api/tasks", headers=headers, json=payload).json()
    yesterday = str(today - timedelta(days=1))
    series = client.post(
        "/api/tasks",
        headers=headers,
        json={
            **payload,
            "tag_ids": [tag],
            "due_date": str(today) if restored else yesterday,
            "recurrence": {
                "frequency": "day",
                "overdue": "auto_skip",
                "remaining": 2 if restored else 1,
            },
        },
    ).json()
    if restored:
        client.patch(
            "/api/tasks/" + series["id"],
            headers=headers,
            json={"tag_ids": [], "due_date": yesterday},
        ).raise_for_status()
    if action == "read":
        response = client.get(f"/api/v1/tags/{tag}/tasks", headers=pat)
        assert response.status_code == (200 if restored else 404)
    else:
        if action == "create":
            response = client.post(TASKS, headers=pat, json={**payload, "tag_ids": [tag]})
        else:
            response = client.patch(
                TASKS + "/" + target["id"], headers=pat, json={"tag_ids": [tag]}
            )
        if restored:
            response.raise_for_status()
            assert response.json()["tag_ids"] == [tag]
        else:
            assert response.status_code == 422
            # A rejected write must also roll back the automatic skip.
            with app.state.session_factory() as session:
                assert session.get(Task, UUID(series["id"])) is not None
    assert [t["id"] for t in client.get("/api/v1/tags", headers=pat).json()] == (
        [tag] if restored else []
    )
    assert client.get(f"/api/v1/tags/{tag}/tasks", headers=pat).status_code == (
        200 if restored else 404
    )


def test_automatic_skip_blocks_unversioned_edit_and_delete(client, headers, today):
    pat, _ = create_token(client, headers, "full")
    task = client.post(
        TASKS,
        headers=pat,
        json={
            "title": "Expired",
            "due_date": str(today - timedelta(days=2)),
            "recurrence": {"frequency": "day", "overdue": "auto_skip", "remaining": 3},
        },
    ).json()
    for prefix, auth in [("/api/tasks", headers), (TASKS, pat)]:
        path = prefix + "/" + task["id"]
        assert client.patch(path, headers=auth, json={"priority": "high"}).status_code == 409
        assert client.delete(path, headers=auth).status_code == 409
    current = client.get(path, headers=pat).json()
    assert current["due_date"] == str(today)
    client.patch(path, headers=pat, json={"priority": "high"}).raise_for_status()
    assert client.get(path, headers=pat).json()["priority"] == "high"
