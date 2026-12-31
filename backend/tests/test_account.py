import json
from uuid import uuid4

import httpx2
import pytest
from fastapi import HTTPException
from kansodo.account_service import AccountService
from kansodo.config import Settings
from kansodo.schemas import PasswordChange

PROFILE = {
    "first_name": "Alex",
    "last_name": "Green",
    "email": "alex@example.com",
}


@pytest.fixture
def account():
    service = AccountService(Settings(_env_file=None, keycloak_internal_url="http://keycloak:8080"))
    try:
        yield service
    finally:
        service.close()


def test_profile_read_forwards_the_token_without_a_second_session_check(
    client, app, headers, capture_requests
):
    account = app.state.account_service
    upstream = capture_requests(account, httpx2.Response(200, json=PROFILE))
    response = client.get("/api/account", headers=headers)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == PROFILE
    account.check_session.assert_not_called()
    upstream.assert_called_once()
    request = upstream.call_args.args[0]
    assert request.headers["Authorization"] == headers["Authorization"]
    assert (request.method, request.url.path) == ("GET", "/realms/kansodo/kansodo-account/profile")
    assert not request.content


def test_password_change_checks_session_and_sends_credentials_only_to_password_endpoint(
    client, app, headers, capture_requests
):
    account = app.state.account_service
    upstream = capture_requests(account, httpx2.Response(204))
    payload = {"current_password": "old-private", "new_password": "new-private"}
    assert "private" not in repr(PasswordChange(**payload))
    response = client.post("/api/account/password", headers=headers, json=payload)
    assert response.status_code == 204
    assert response.headers["cache-control"] == "no-store"
    account.check_session.assert_called_once_with(headers["Authorization"].removeprefix("Bearer "))
    upstream.assert_called_once()
    request = upstream.call_args.args[0]
    assert request.headers["Authorization"] == headers["Authorization"]
    assert (request.method, request.url.path) == (
        "POST",
        "/realms/kansodo/kansodo-account/password",
    )
    assert not request.url.query
    assert json.loads(request.content) == {
        "currentPassword": "old-private",
        "newPassword": "new-private",
    }


def test_profile_updates_reject_identity_and_email_changes(client, app, headers, capture_requests):
    upstream = capture_requests(app.state.account_service)
    for field in [{"id": "someone-else"}, {"email": "other@example.com"}]:
        response = client.patch(
            "/api/account", headers=headers, json={"first_name": "Alex", **field}
        )
        assert response.status_code == 422, field
    upstream.assert_not_called()


def test_profile_patch_forwards_only_supplied_names(
    client, app, headers, capture_requests, subtests
):
    account = app.state.account_service
    for changes, expected in [
        ({"first_name": "Sam", "last_name": "Green"}, {"first_name": "Sam", "last_name": "Green"}),
        ({"first_name": ""}, {"first_name": ""}),
        ({"last_name": ""}, {"last_name": ""}),
        ({"first_name": "", "last_name": ""}, {"first_name": "", "last_name": ""}),
        ({"first_name": "   ", "last_name": "   "}, {"first_name": "", "last_name": ""}),
    ]:
        with subtests.test(changes=changes):
            saved = {**PROFILE, **expected}
            upstream = capture_requests(account, httpx2.Response(200, json=saved))
            response = client.patch("/api/account", headers=headers, json=changes)
            assert response.status_code == 200
            assert response.json() == saved
            account.check_session.assert_not_called()
            upstream.assert_called_once()
            request = upstream.call_args.args[0]
            assert request.method == "PATCH"
            assert request.url.path == "/realms/kansodo/kansodo-account/profile"
            assert request.headers["Authorization"] == headers["Authorization"]
            assert json.loads(request.content) == expected


@pytest.mark.parametrize(
    "status,body,expected",
    [
        (400, {"detail": "Your current password is incorrect."}, "current password"),
        (400, {"detail": "Use at least 12 characters for your password."}, "at least 12"),
        (429, {"detail": "Too many attempts. Please wait."}, "Too many attempts"),
        (401, {"detail": "private token details"}, "session has expired"),
        (403, {"detail": "private role details"}, "couldn't update your account"),
        (409, {"detail": "That email address is already in use."}, "already in use"),
        (500, {"detail": "private upstream details"}, "temporarily unavailable"),
    ],
)
def test_password_errors_are_safe_and_actionable(account, status, body, expected, capture_requests):
    response = httpx2.Response(status, json=body, headers={"Retry-After": "60"})
    capture_requests(account, response)
    with pytest.raises(HTTPException) as error:
        account.change_password("token", PasswordChange(current_password="old", new_password="new"))
    assert error.value.status_code == (502 if status == 500 else status)
    assert expected in error.value.detail
    assert "private" not in error.value.detail
    if status in {400, 409, 429}:
        assert error.value.detail == body["detail"]
    assert error.value.headers == ({"Retry-After": "60"} if status == 429 else None)


@pytest.mark.parametrize(
    "status,content",
    [
        (400, b""),
        (400, b'{"detail": {}}'),
        (400, b'{"detail": "  "}'),
        (429, b"private upstream details"),
    ],
)
def test_unusable_identity_errors_preserve_only_safe_retry_guidance(
    account, status, content, capture_requests
):
    capture_requests(
        account, httpx2.Response(status, content=content, headers={"Retry-After": "60"})
    )
    with pytest.raises(HTTPException) as error:
        account.read("private-token")
    assert error.value.status_code == status
    assert error.value.detail == "We couldn't update your account."
    assert error.value.headers == ({"Retry-After": "60"} if status == 429 else None)


@pytest.mark.parametrize(
    "error", [httpx2.ConnectTimeout, httpx2.ReadTimeout, httpx2.WriteTimeout, httpx2.PoolTimeout]
)
def test_identity_timeouts_are_safe_and_writes_are_not_retried(account, error, capture_requests):
    upstream = capture_requests(account, error("private request details"))
    with pytest.raises(HTTPException) as failure:
        account.change_password(
            "private-token", PasswordChange(current_password="old", new_password="new")
        )
    assert failure.value.status_code == 503
    assert failure.value.detail == "We couldn't reach your account. Please try again."
    upstream.assert_called_once()
    assert upstream.call_args.args[0].method == "POST"


def test_identity_provider_outage_does_not_expose_request_details(
    account, capture_requests, caplog
):
    capture_requests(account, httpx2.ConnectError("secret upstream details"))
    with pytest.raises(HTTPException) as error:
        account.sign_out_sessions("private-token", "private-session")
    assert error.value.status_code == 503
    assert error.value.detail == "We couldn't reach your account. Please try again."
    assert "Account service failure on DELETE sessions (ConnectError)" in caplog.text
    assert "private" not in caplog.text
    assert "secret" not in caplog.text


@pytest.mark.parametrize(
    "operation,body",
    [
        (AccountService.read, None),
        (AccountService.read, {}),
        (AccountService.read, {**PROFILE, "first_name": []}),
        (AccountService.sessions, None),
        (AccountService.sessions, [{}]),
        (AccountService.sessions, [{"id": "session", "started": 10**30, "lastAccess": 0}]),
    ],
)
def test_invalid_identity_responses_become_safe_upstream_errors(
    account, operation, body, capture_requests
):
    capture_requests(account, httpx2.Response(200, content=json.dumps(body)))
    with pytest.raises(HTTPException) as error:
        operation(account, "private-token")
    assert error.value.status_code == 502
    assert error.value.detail == "Account settings are temporarily unavailable."


def test_session_list_and_revocation_use_only_the_callers_token(
    client, app, headers, capture_requests
):
    raw = {
        "id": "session",
        "browser": None,
        "device": "",
        "ipAddress": None,
        "started": 0,
        "lastAccess": 60,
        "current": True,
    }
    targets = [str(uuid4()), "opaque_session-id_123456"]
    upstream = capture_requests(
        app.state.account_service,
        httpx2.Response(200, json=[]),
        httpx2.Response(200, json=[raw]),
        httpx2.Response(204),
        httpx2.Response(204),
        httpx2.Response(204),
    )
    path = "/api/account/sessions"
    assert client.get(path, headers=headers).json() == []
    assert client.get(path, headers=headers).json() == [
        {
            "id": raw["id"],
            "browser": "Unknown browser",
            "device": "Unknown device",
            "ip_address": "Unknown address",
            "started": "1970-01-01T00:00:00Z",
            "last_access": "1970-01-01T00:01:00Z",
            "current": True,
        }
    ]
    app.state.account_service.check_session.assert_not_called()
    assert client.delete(path, headers=headers).status_code == 204
    for target in targets:
        assert client.delete(f"{path}/{target}", headers=headers).status_code == 204
    assert client.delete(f"{path}/not:a:session", headers=headers).status_code == 422

    requests = [call.args[0] for call in upstream.call_args_list]
    sessions = "/realms/kansodo/kansodo-account/sessions"
    assert [(request.method, request.url.path) for request in requests] == [
        ("GET", sessions),
        ("GET", sessions),
        ("DELETE", sessions),
        *(("DELETE", f"{sessions}/{target}") for target in targets),
    ]
    for request in requests:
        assert request.headers["Authorization"] == headers["Authorization"]
        assert not request.content and not request.url.query


def test_email_changes_request_confirmation_and_return_the_current_profile(
    client, app, headers, capture_requests
):
    account = app.state.account_service
    upstream = capture_requests(account, httpx2.Response(200, json=PROFILE), httpx2.Response(204))
    result = client.post(
        "/api/account/email",
        headers=headers,
        json={"email": "new@example.com", "current_password": "private-password"},
    )
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    assert result.json() == PROFILE
    account.check_session.assert_called_once_with(headers["Authorization"].removeprefix("Bearer "))
    read, change = [call.args[0] for call in upstream.call_args_list]
    assert (
        change.headers["Authorization"] == read.headers["Authorization"] == headers["Authorization"]
    )
    assert (change.method, change.url.path) == ("POST", "/realms/kansodo/kansodo-account/email")
    assert not change.url.query and not read.url.query
    assert json.loads(change.content) == {
        "email": "new@example.com",
        "currentPassword": "private-password",
    }
    assert (read.method, read.url.path) == ("GET", "/realms/kansodo/kansodo-account/profile")
    assert not read.content


def test_session_listing_rejects_a_revoked_session_in_one_call(
    client, app, headers, capture_requests
):
    service = app.state.account_service
    upstream = capture_requests(service, httpx2.Response(401))
    response = client.get("/api/account/sessions", headers=headers)
    assert response.status_code == 401
    service.check_session.assert_not_called()
    upstream.assert_called_once()
    assert upstream.call_args.args[0].url.path.endswith("/kansodo-account/sessions")


def test_profile_outage_cannot_hide_an_already_sent_confirmation(
    client, app, headers, capture_requests
):
    upstream = capture_requests(app.state.account_service)
    upstream.side_effect = lambda request: httpx2.Response(503 if request.method == "GET" else 204)
    response = client.post(
        "/api/account/email",
        headers=headers,
        json={"email": "new@example.com", "current_password": "private-password"},
    )
    assert response.status_code == 503
    assert [call.args[0].method for call in upstream.call_args_list] == ["GET"]


def test_account_limits_count_only_owned_resources(
    client, headers, token, create_workspace, create_tag, seed_tasks
):
    path = "/api/account/limits"
    other = {"Authorization": "Bearer " + token("bob")}
    assert client.get(path).status_code == 401
    create_workspace()
    create_tag("Home")
    seed_tasks(2, completed=True)
    seed_tasks(1)
    issued = client.post(
        "/api/account/tokens", headers=headers, json={"name": "Planner", "permission": "read"}
    ).json()
    assert (
        client.get(path, headers={"Authorization": "Bearer " + issued["secret"]}).status_code == 401
    )
    assert client.get(path, headers=other).json() == {
        "workspaces": {"used": 1, "limit": 10},
        "tasks": {"used": 0, "limit": 10_000},
        "tags": {"used": 0, "limit": 100},
        "tokens": {"used": 0, "limit": 10},
    }
    response = client.get(path, headers=headers)
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "workspaces": {"used": 2, "limit": 10},
        "tasks": {"used": 3, "limit": 10_000},
        "tags": {"used": 1, "limit": 100},
        "tokens": {"used": 1, "limit": 10},
    }
    client.delete("/api/account/tokens/" + issued["token"]["id"], headers=headers)
    assert client.get(path, headers=headers).json()["tokens"]["used"] == 0
