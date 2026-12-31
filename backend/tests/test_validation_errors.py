import logging
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

SECRET = "sec005-private-credential"
PASSWORD_CHANGE = {"current_password": SECRET, "new_password": SECRET}
CREDENTIAL_ROUTES = [
    (
        "POST",
        "/api/account/password",
        PASSWORD_CHANGE,
        "new_password",
    ),
    (
        "POST",
        "/api/account/email",
        {"current_password": SECRET, "email": "test@example.com"},
        "email",
    ),
    (
        "DELETE",
        "/api/account",
        {"current_password": SECRET, "confirmation": "DELETE"},
        "confirmation",
    ),
]


@pytest.fixture
def identity_service(app):
    service = Mock()
    app.state.account_service = service
    return service


def assert_sanitized(response, caplog, identity_service):
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "detail": "Some values are missing or invalid. Check your input and try again."
    }
    assert SECRET not in response.text
    assert SECRET not in caplog.text
    identity_service.change_password.assert_not_called()
    identity_service.change_email.assert_not_called()
    identity_service.deletion_provider.assert_not_called()


@pytest.mark.parametrize("method,path,valid,required", CREDENTIAL_ROUTES)
def test_credential_validation_does_not_disclose_input(
    client, headers, identity_service, caplog, method, path, valid, required, subtests
):
    caplog.set_level(logging.DEBUG)
    missing = valid.copy()
    del missing[required]
    for case, payload in [
        ("oversized", {**valid, "current_password": SECRET.ljust(1025, "x")}),
        ("missing", missing),
        # Validation locations can leak arbitrary field names.
        ("extra", {**valid, SECRET: SECRET}),
        ("another user", {**valid, "user_id": "someone-else"}),
        ("missing password", {required: valid[required]}),
    ]:
        with subtests.test(case=case):
            response = client.request(method, path, headers=headers, json=payload)
            assert_sanitized(response, caplog, identity_service)


def test_invalid_password_values_do_not_disclose_input(
    client, headers, identity_service, caplog, subtests
):
    caplog.set_level(logging.DEBUG)
    valid = PASSWORD_CHANGE
    for case, payload in [
        ("oversized new password", {**valid, "new_password": SECRET.ljust(1025, "x")}),
        ("object", {**valid, "current_password": {"nested": SECRET}}),
        ("list", {**valid, "current_password": [SECRET]}),
        ("root list", [valid]),
    ]:
        with subtests.test(case=case):
            response = client.post("/api/account/password", headers=headers, json=payload)
            assert_sanitized(response, caplog, identity_service)


def test_unparseable_credentials_do_not_disclose_input(
    client, headers, identity_service, caplog, subtests
):
    caplog.set_level(logging.DEBUG)
    for content_type, body in [
        ("application/json", f'{{"current_password":"{SECRET}","unfinished":'),
        ("text/plain", f"current_password={SECRET}"),
    ]:
        with subtests.test(content_type=content_type):
            response = client.post(
                "/api/account/password",
                headers={**headers, "Content-Type": content_type},
                content=body,
            )
            assert_sanitized(response, caplog, identity_service)


def test_non_credential_validation_is_also_sanitized(client, headers, caplog):
    caplog.set_level(logging.DEBUG)
    response = client.post(
        "/api/tasks", headers=headers, json={"title": SECRET, "priority": SECRET}
    )
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert SECRET not in response.text
    assert SECRET not in caplog.text


@pytest.mark.parametrize("status", [400, 503])
def test_account_errors_are_not_cached_and_preserve_details_and_headers(
    client, headers, identity_service, status
):
    identity_service.change_password.side_effect = HTTPException(
        status,
        "We couldn't update your account.",
        headers={"WWW-Authenticate": "Bearer", "Retry-After": "30"},
    )
    response = client.post("/api/account/password", headers=headers, json=PASSWORD_CHANGE)
    assert response.status_code == status
    assert response.json() == {"detail": "We couldn't update your account."}
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["www-authenticate"] == "Bearer"
    assert response.headers["retry-after"] == "30"


def test_account_routing_errors_are_not_cached(client, subtests):
    for path, status in [("/api/account/missing", 404), ("/api/account/password", 405)]:
        with subtests.test(path=path):
            response = client.get(path)
            assert response.status_code == status
            assert response.headers["cache-control"] == "no-store"
            if status == 405:
                assert response.headers["allow"] == "POST"


def test_unexpected_account_errors_are_not_cached(app, headers, identity_service):
    identity_service.change_password.side_effect = RuntimeError("private upstream details")
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post("/api/account/password", headers=headers, json=PASSWORD_CHANGE)
    assert response.status_code == 500
    assert response.headers["cache-control"] == "no-store"
    assert response.text == "Internal Server Error"


def test_database_text_rejects_embedded_nul(client, headers, create_tag):
    invalid = "pasted\x00text"
    tag = create_tag("Books")
    for route, data in [
        ("tasks", {"title": invalid}),
        ("tasks", {"title": "Task", "description": invalid}),
        ("workspaces", {"name": invalid}),
        ("tags", {"name": invalid, "color": "sage"}),
    ]:
        response = client.post(f"/api/{route}", headers=headers, json=data)
        assert response.status_code == 422
        assert "pasted" not in response.text
    for path in ["/api/tasks", f"/api/tags/{tag}/tasks"]:
        assert client.get(path, headers=headers, params={"query": invalid}).status_code == 422
    assert client.get("/api/tasks", headers=headers).json()["total"] == 0
