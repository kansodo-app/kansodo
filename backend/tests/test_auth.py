from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException
from jwt import PyJWKClientConnectionError
from kansodo.api.auth import TokenVerifier


def test_no_token_is_unauthorized(client, subtests):
    key = "00000000-0000-0000-0000-000000000001"
    task = f"/api/tasks/{key}"
    tag = f"/api/tags/{key}"
    tag_data = {"name": "Private", "color": "sage"}
    occurrence = {"scheduled_date": "2027-01-04"}
    preview = {**occurrence, "anchor_day": 4, "recurrence": {"frequency": "day"}}
    for method, path, kwargs in [
        ("GET", "/api/me", {}),
        ("GET", "/api/tasks", {}),
        ("GET", "/api/tasks/counts", {"params": {"workspace_id": key, "today": "2027-01-04"}}),
        ("GET", "/api/analytics", {}),
        ("GET", "/api/task-history?start=2026-03-01&end=2026-03-01", {}),
        ("GET", "/api/workspaces", {}),
        ("POST", "/api/workspaces", {"json": {"name": "Private"}}),
        (
            "PATCH",
            f"/api/workspaces/{key}",
            {"json": {"name": "Private"}},
        ),
        ("DELETE", f"/api/workspaces/{key}", {}),
        ("GET", "/api/tags", {}),
        ("POST", "/api/tags", {"json": tag_data}),
        ("PATCH", tag, {"json": tag_data}),
        ("DELETE", tag, {}),
        ("GET", tag + "/tasks", {}),
        ("POST", f"/api/tasks/undo/{key}", {}),
        ("POST", f"/api/reminders/{key}/{key}/snooze", {}),
        ("POST", f"/api/reminders/{key}/{key}/complete", {}),
        ("GET", task, {}),
        ("POST", "/api/tasks", {"json": {"title": "No"}}),
        ("PATCH", task, {"json": {"completed": True}}),
        ("DELETE", task, {}),
        ("POST", task + "/pause", {"json": occurrence}),
        ("POST", task + "/resume", {}),
        ("POST", task + "/skip", {"params": occurrence}),
        ("POST", "/api/tasks/preview", {"json": preview}),
        ("POST", "/api/tasks/schedule", {"json": {**preview, "due_date": "2027-01-04"}}),
        ("GET", "/api/account", {}),
        (
            "PATCH",
            "/api/account",
            {"json": {"first_name": "Alex", "last_name": "Green"}},
        ),
        (
            "POST",
            "/api/account/email",
            {"json": {"email": "new@example.com", "current_password": "old"}},
        ),
        (
            "POST",
            "/api/account/password",
            {"json": {"current_password": "old", "new_password": "new"}},
        ),
        ("GET", "/api/account/preferences", {}),
        ("POST", "/api/account/preferences", {"json": {"timezone": "UTC"}}),
        ("PATCH", "/api/account/preferences", {"json": {}}),
        ("GET", "/api/account/export", {}),
        ("GET", "/api/account/limits", {}),
        ("GET", "/api/account/tokens", {}),
        ("GET", "/api/account/tokens/activity", {}),
        ("GET", "/api/account/tokens/usage", {}),
        ("GET", "/api/account/tokens/usage/history", {}),
        ("POST", "/api/account/tokens", {"json": {"name": "Private"}}),
        ("PATCH", f"/api/account/tokens/{key}", {"json": {"name": "Renamed"}}),
        ("POST", f"/api/account/tokens/{key}/regenerate", {"json": {}}),
        ("DELETE", f"/api/account/tokens/{key}", {}),
        ("DELETE", "/api/account/tokens", {}),
        ("GET", "/api/account/sessions", {}),
        ("DELETE", "/api/account/sessions", {}),
        ("DELETE", "/api/account/sessions/other-session", {}),
        ("DELETE", "/api/account", {"json": {}}),
        ("DELETE", "/api/account", {"json": {"current_password": "old", "confirmation": "DELETE"}}),
    ]:
        with subtests.test(method=method, path=path):
            response = client.request(method, path, **kwargs)
            assert response.status_code == 401
            assert response.headers["www-authenticate"] == "Bearer"
            assert response.headers["cache-control"] == "no-store"


def test_access_tokens_accept_multiple_audiences_and_fall_back_to_subject(
    client, headers, token, owner_id
):
    assert client.get("/api/me", headers=headers).json() == {"id": owner_id, "username": owner_id}
    named = token("user-id", preferred_username="alex")
    assert client.get("/api/me", headers={"Authorization": f"Bearer {named}"}).json() == {
        "id": "user-id",
        "username": "alex",
    }
    access = token("user-id", preferred_username=None, aud=["other-api", "kansodo-api"])
    response = client.get("/api/me", headers={"Authorization": f"Bearer {access}"})
    assert response.json() == {"id": "user-id", "username": "user-id"}


def test_invalid_tokens_are_rejected_before_contacting_identity(client, app, token, subtests):
    def unexpected_session_check(_token):
        pytest.fail("Unverified credentials reached the identity provider")

    app.state.account_service.check_session = unexpected_session_check

    def assert_rejected(path, access):
        response = client.get(path, headers={"Authorization": f"Bearer {access}"})
        assert response.status_code == 401
        assert response.headers["www-authenticate"] == "Bearer"
        assert response.headers["cache-control"] == "no-store"

    now = datetime.now(UTC)
    for overrides in [
        {"exp": now - timedelta(minutes=1)},
        {"aud": "another-api"},
        {"aud": None},
        {"iss": None},
        {"nbf": now + timedelta(days=1)},
        {"iss": "https://untrusted.example/realms/kansodo"},
        {"sub": ""},
        {"sub": None},
        {"exp": None},
        {"iat": None},
        {"typ": "ID"},
        {"typ": None},
    ]:
        with subtests.test(claims=overrides):
            assert_rejected("/api/tasks", token(**overrides))

    claims = jwt.decode(token(), options={"verify_signature": False})
    other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    for reason, access in [
        ("wrong signing key", jwt.encode(claims, other_key, algorithm="RS256")),
        (
            "wrong algorithm",
            jwt.encode(claims, "untrusted-secret-of-at-least-32-bytes", algorithm="HS256"),
        ),
        ("malformed", "nonsense"),
    ]:
        with subtests.test(reason=reason):
            assert_rejected("/api/me", access)


def test_identity_provider_failure_returns_service_unavailable(client, app, headers, monkeypatch):
    def fail(token):
        raise PyJWKClientConnectionError("Offline")

    monkeypatch.setattr(app.state.token_verifier.jwks, "get_signing_key_from_jwt", fail)
    response = client.get("/api/tasks", headers=headers)
    assert response.status_code == 503
    assert response.json() == {
        "detail": "We couldn't connect to the sign-in service. Please try again."
    }
    assert response.headers["cache-control"] == "no-store"
    assert "www-authenticate" not in response.headers


def test_cors_allows_only_frontend(client):
    allowed = client.options(
        "/api/tasks",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert allowed.status_code == 200
    assert allowed.headers["access-control-allow-origin"] == "http://localhost:5173"
    denied = client.options(
        "/api/tasks",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert "access-control-allow-origin" not in denied.headers


@pytest.mark.parametrize("failure", [TimeoutError(), ValueError("private upstream body")])
def test_key_fetch_failure_is_shared_then_recovers(settings, token, signing_key, failure, caplog):
    verifier = TokenVerifier(settings)
    claims = jwt.decode(token(), options={"verify_signature": False})
    access = jwt.encode(claims, signing_key, algorithm="RS256", headers={"kid": "current"})
    key = jwt.algorithms.RSAAlgorithm.to_jwk(signing_key.public_key(), as_dict=True)
    with (
        patch("kansodo.api.auth.monotonic", return_value=10) as clock,
        patch(
            "jwt.PyJWKClient.fetch_data",
            side_effect=[failure, {"keys": [{**key, "kid": "current"}]}],
        ) as fetch,
    ):
        for _ in range(2):
            with pytest.raises(HTTPException) as error:
                verifier.verify(access)
            assert error.value.status_code == 503
        fetch.assert_called_once()
        clock.return_value += 1
        assert verifier.verify(access).id == claims["sub"]
        assert fetch.call_count == 2
    assert "private upstream body" not in caplog.text
    assert access not in caplog.text
