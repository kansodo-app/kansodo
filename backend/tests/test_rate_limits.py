import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import Mock

import httpx2
import pytest
from api_helpers import request_deletion
from fastapi import HTTPException, Request, Response
from fastapi.testclient import TestClient
from kansodo.api.rate_limits import RATE_LIMITS
from kansodo.db.models import DeletedAccount
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

READ_LIMIT = 4
WRITE_LIMIT = 3
ANONYMOUS_LIMIT = 3


@pytest.fixture(autouse=True)
def small_rate_limits(monkeypatch):
    # Exercise quota boundaries quickly, independently of production policy.
    monkeypatch.setitem(RATE_LIMITS, "reads", f"{READ_LIMIT}/minute")
    monkeypatch.setitem(RATE_LIMITS, "writes", f"{WRITE_LIMIT}/minute")
    monkeypatch.setitem(RATE_LIMITS, "anonymous", f"{ANONYMOUS_LIMIT}/minute")
    monkeypatch.setitem(RATE_LIMITS, "sensitive", "5/minute")
    monkeypatch.setitem(RATE_LIMITS, "exports", "1/minute;5/day")


def test_reads_share_a_user_quota_across_routes_tokens_and_addresses(
    client, app, headers, token, rate_clock
):
    check = app.state.account_service.check_session
    for index in range(READ_LIMIT - 1):
        response = client.get("/api/me", headers=headers)
        assert response.status_code == 200
        assert response.headers["x-ratelimit-limit"] == str(READ_LIMIT)
        assert response.headers["x-ratelimit-remaining"] == str(READ_LIMIT - index - 1)
        assert response.headers["retry-after"] == "60"
    assert client.get("/api/tasks", headers=headers).status_code == 200
    assert check.call_count == READ_LIMIT
    assert client.get("/api/workspaces", headers=headers).status_code == 429
    refreshed = {"Authorization": f"Bearer {token(preferred_username='renamed')}"}
    with closing(TestClient(app, client=("203.0.113.2", 12345))) as other_address:
        assert other_address.get("/api/me", headers=refreshed).status_code == 429
    assert check.call_count == READ_LIMIT
    bob = {"Authorization": f"Bearer {token('bob')}"}
    assert client.get("/api/me", headers=bob).status_code == 200


def test_writes_share_a_quota_and_rejected_requests_do_not_modify_data(client, headers):
    for index in range(WRITE_LIMIT):
        created = client.post("/api/tasks", headers=headers, json={"title": f"Task {index}"})
        assert created.status_code == 201
    path = f"/api/tasks/{created.json()['id']}"
    assert client.patch(path, headers=headers, json={"completed": True}).status_code == 429
    assert client.delete(path, headers=headers).status_code == 429
    response = client.get(path, headers=headers)
    assert response.status_code == 200
    assert response.json()["completed"] is False


def test_sensitive_actions_share_a_separate_quota(client, app, headers):
    service = Mock()
    app.state.account_service = service
    payload = {"current_password": "current", "new_password": "new-strong-password-123"}
    for _ in range(5):
        assert (
            client.post("/api/account/password", headers=headers, json=payload).status_code == 204
        )
    assert (
        client.post(
            "/api/account/email",
            headers=headers,
            json={"email": "new@example.com", "current_password": "current"},
        ).status_code
        == 429
    )
    assert client.delete("/api/account/sessions/other", headers=headers).status_code == 429
    assert client.delete("/api/account/sessions", headers=headers).status_code == 429
    assert request_deletion(client, headers, password="current").status_code == 429
    assert service.change_password.call_count == 5
    service.change_email.assert_not_called()
    service.sign_out_sessions.assert_not_called()
    service.deletion_provider.assert_not_called()
    assert (
        client.post("/api/tasks", headers=headers, json={"title": "Still allowed"}).status_code
        == 201
    )


def test_export_limit_is_independent_and_rejections_are_readable_by_browsers(
    client, headers, token, rate_clock
):
    assert client.get("/api/account/export", headers=headers).status_code == 200
    response = client.get(
        "/api/account/export", headers={**headers, "Origin": "http://localhost:5173"}
    )
    assert response.status_code == 429
    assert response.json() == {"detail": "Too many requests. Please try again later."}
    assert response.headers["retry-after"] == "60"
    assert response.headers["x-ratelimit-limit"] == "1"
    assert response.headers["x-ratelimit-remaining"] == "0"
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "Retry-After" in response.headers["access-control-expose-headers"]
    assert "content-disposition" not in response.headers
    assert client.get("/api/me", headers=headers).status_code == 200
    bob = {"Authorization": f"Bearer {token('bob')}"}
    assert client.get("/api/account/export", headers=bob).status_code == 200


@pytest.fixture
def rate_clock(monkeypatch):
    # Advance both quota accounting and Retry-After without expiring JWTs.
    clock = SimpleNamespace(now=int(time.time()))
    clock.time = lambda: clock.now
    monkeypatch.setattr("limits.storage.memory.time", clock)
    monkeypatch.setattr("kansodo.api.rate_limits.time", clock)
    return clock


def test_daily_export_limit_and_window_expiration(client, headers, rate_clock):
    start = rate_clock.now
    for _ in range(5):
        assert client.get("/api/account/export", headers=headers).status_code == 200
        assert client.get("/api/account/export", headers=headers).status_code == 429
        rate_clock.now += 61
    response = client.get("/api/account/export", headers=headers)
    assert response.status_code == 429
    assert response.headers["x-ratelimit-limit"] == "5"
    assert int(response.headers["retry-after"]) == 86400 - 5 * 61
    rate_clock.now = start + 3601
    assert client.get("/api/account/export", headers=headers).status_code == 429
    rate_clock.now = start + 86401
    assert client.get("/api/account/export", headers=headers).status_code == 200


def test_unauthenticated_requests_share_an_ip_quota_despite_changing_tokens_and_headers(
    client, app, headers
):
    for index in range(ANONYMOUS_LIMIT):
        response = client.get(
            "/api/me" if index % 2 else "/api/account/export",
            headers={
                "Authorization": f"Bearer forged-{index}",
                "X-Forwarded-For": f"192.0.2.{index + 1}",
                "X-Real-IP": f"192.0.2.{index + 1}",
            },
        )
        assert response.status_code == 401
    assert client.get("/api/tasks").status_code == 429
    assert client.get("/api/me", headers=headers).status_code == 200
    with closing(TestClient(app, client=("203.0.113.2", 12345))) as other_address:
        assert other_address.get("/api/me").status_code == 401


def test_trusted_proxy_client_addresses_have_independent_ip_quotas(app):
    proxy = ProxyHeadersMiddleware(app, trusted_hosts=["127.0.0.1"])
    with TestClient(proxy, client=("127.0.0.1", 12345)) as client:
        headers = {"X-Forwarded-For": "203.0.113.1"}
        for _ in range(ANONYMOUS_LIMIT):
            assert client.get("/api/me", headers=headers).status_code == 401
        assert client.get("/api/me", headers=headers).status_code == 429
        assert client.get("/api/me", headers={"X-Forwarded-For": "203.0.113.2"}).status_code == 401


def test_health_and_preflight_are_exempt_after_ip_quota_is_exhausted(client):
    for _ in range(ANONYMOUS_LIMIT):
        assert client.get("/api/me").status_code == 401
    assert client.get("/api/me").status_code == 429
    assert client.get("/api/health").status_code == 200
    assert (
        client.options(
            "/api/tasks",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
            },
        ).status_code
        == 200
    )


def test_export_quota_cannot_be_exceeded_by_concurrent_requests(client, headers):
    with ThreadPoolExecutor(max_workers=8) as executor:
        statuses = list(
            executor.map(
                lambda _: client.get("/api/account/export", headers=headers).status_code, range(8)
            )
        )
    assert statuses.count(200) == 1
    assert statuses.count(429) == 7


@pytest.mark.parametrize("rejection", ["deleted", "revoked"])
def test_signed_tokens_with_rejected_accounts_use_the_ip_quota(
    client, app, headers, rejection, owner_id
):
    if rejection == "deleted":
        with app.state.session_factory() as session:
            session.add(DeletedAccount(owner_id=owner_id))
            session.commit()
    else:
        app.state.account_service.check_session.side_effect = HTTPException(401, "Revoked")
    for _ in range(ANONYMOUS_LIMIT):
        assert client.get("/api/me", headers=headers).status_code == 401
    assert client.get("/api/me", headers=headers).status_code == 429

    if rejection == "revoked":
        # Even exhausting the IP quota with an old session must leave the
        # account's full read allowance available to a valid session.
        app.state.account_service.check_session.side_effect = None
        for _ in range(READ_LIMIT):
            assert client.get("/api/me", headers=headers).status_code == 200
        assert client.get("/api/me", headers=headers).status_code == 429


def test_profile_identity_failures_charge_the_ip_and_refund_writes(
    client, app, headers, capture_requests
):
    failures = [401, 403, 503]
    upstream = capture_requests(
        app.state.account_service, *(httpx2.Response(status) for status in failures)
    )
    for status in failures:
        result = client.patch("/api/account", headers=headers, json={"first_name": "Alex"})
        assert result.status_code == status
    assert upstream.call_count == len(failures)
    assert client.get("/api/me").status_code == 429
    for _ in range(WRITE_LIMIT):
        assert (
            client.post("/api/tasks", headers=headers, json={"title": "Valid"}).status_code == 201
        )
    assert client.post("/api/tasks", headers=headers, json={"title": "Excess"}).status_code == 429


def test_profile_write_quota_is_reserved_before_concurrent_identity_mutations(
    client, app, headers, capture_requests
):
    profile = {"first_name": "Alex", "last_name": "Green", "email": "alex@example.com"}
    upstream = capture_requests(
        app.state.account_service, *(httpx2.Response(200, json=profile) for _ in range(WRITE_LIMIT))
    )
    with ThreadPoolExecutor(max_workers=8) as executor:
        statuses = list(
            executor.map(
                lambda _: (
                    client.patch(
                        "/api/account",
                        headers=headers,
                        json={"first_name": "Alex", "last_name": "Green"},
                    ).status_code
                ),
                range(8),
            )
        )
    assert statuses.count(200) == WRITE_LIMIT
    assert statuses.count(429) == 8 - WRITE_LIMIT
    assert upstream.call_count == WRITE_LIMIT
    for call in upstream.call_args_list:
        request = call.args[0]
        assert request.method == "PATCH" and request.url.path.endswith("/profile")
        assert request.headers["Authorization"] == headers["Authorization"]
    app.state.account_service.check_session.assert_not_called()


def test_invalid_profile_bodies_still_consume_the_write_quota(
    client, app, headers, capture_requests
):
    upstream = capture_requests(app.state.account_service)
    for _ in range(WRITE_LIMIT):
        assert (
            client.patch("/api/account", headers=headers, json={"first_name": None}).status_code
            == 422
        )
    assert (
        client.patch("/api/account", headers=headers, json={"first_name": None}).status_code == 429
    )
    upstream.assert_not_called()


def test_old_identity_failure_cannot_refund_a_later_rate_limit_window(app, rate_clock):
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/me",
            "route": SimpleNamespace(path="/api/me"),
        }
    )
    request.state.rate_limit_user_id = "alice"
    refund = app.state.reserve_rate_limit(request, Response())
    rate_clock.now += 61
    for _ in range(READ_LIMIT):
        app.state.reserve_rate_limit(request, Response())
    refund()
    with pytest.raises(HTTPException) as error:
        app.state.reserve_rate_limit(request, Response())
    assert error.value.status_code == 429
