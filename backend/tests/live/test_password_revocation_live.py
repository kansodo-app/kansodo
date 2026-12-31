import os
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

import httpx2
import jwt
import pytest
from fastapi.testclient import TestClient
from kansodo.config import Settings
from kansodo.db.accounts import blocked
from kansodo.db.models import utc_now
from kansodo.deletion_provider import DeletionProvider
from kansodo.deletion_worker import ingest
from kansodo.deletions import finished, process_one
from kansodo.main import create_app

pytestmark = pytest.mark.skipif(
    not os.getenv("KANSODO_TEST_IDENTITY_URL"), reason="Requires disposable Keycloak"
)
CLIENT = os.getenv("KANSODO_TEST_WEB_CLIENT_ID", "kansodo-web")
PASSWORD = "Original-password-123!"
NEW_PASSWORD = "Updated-password-456!"


@pytest.fixture
def identity():
    with httpx2.Client(base_url=os.environ["KANSODO_TEST_IDENTITY_URL"], timeout=15) as http:
        token = http.post(
            "/realms/master/protocol/openid-connect/token",
            data={
                "grant_type": "password",
                "client_id": "admin-cli",
                "username": "admin",
                "password": os.getenv("KANSODO_TEST_ADMIN_PASSWORD", "sec003-test-admin"),
            },
        )
        token.raise_for_status()
        admin = {"Authorization": f"Bearer {token.json()['access_token']}"}
        realm = http.post(
            "/admin/realms",
            headers=admin,
            json={
                "realm": "kansodo",
                "enabled": True,
                "passwordPolicy": "length(12)",
                "bruteForceProtected": True,
            },
        )
        # Fail before entering cleanup if this is not a fresh disposable instance.
        assert realm.status_code == 201, "Refusing to reuse an existing realm"
        try:
            response = http.post(
                "/admin/realms/kansodo/clients",
                headers=admin,
                json={
                    "clientId": CLIENT,
                    "publicClient": True,
                    "fullScopeAllowed": False,
                    "directAccessGrantsEnabled": True,
                    "defaultClientScopes": ["basic", "profile", "email", "roles"],
                    "optionalClientScopes": ["offline_access"],
                    "protocolMappers": [
                        {
                            "name": "api-audience",
                            "protocol": "openid-connect",
                            "protocolMapper": "oidc-audience-mapper",
                            "config": {
                                "included.custom.audience": "kansodo-api",
                                "access.token.claim": "true",
                            },
                        }
                    ],
                },
            )
            assert response.status_code == 201

            def add_user():
                username = f"sec003-{uuid4().hex}@example.com"
                response = http.post(
                    "/admin/realms/kansodo/users",
                    headers=admin,
                    json={
                        "username": username,
                        "email": username,
                        "firstName": "Security",
                        "lastName": "Test",
                        "enabled": True,
                        "credentials": [
                            {"type": "password", "value": PASSWORD, "temporary": False}
                        ],
                    },
                )
                assert response.status_code == 201
                return username

            def grant(**data):
                return http.post(
                    "/realms/kansodo/protocol/openid-connect/token",
                    data={"client_id": CLIENT, **data},
                )

            def login(username, password=PASSWORD, offline=False):
                response = grant(
                    grant_type="password",
                    username=username,
                    password=password,
                    scope="openid offline_access" if offline else "openid",
                )
                response.raise_for_status()
                return response.json()

            yield http, admin, add_user, grant, login
        finally:
            response = http.delete("/admin/realms/kansodo", headers=admin)
            assert response.status_code == 204


@pytest.fixture
def live_api(identity, test_database_url):
    url = os.environ["KANSODO_TEST_IDENTITY_URL"].rstrip("/")
    settings = Settings(
        _env_file=None,
        database_url=test_database_url,
        keycloak_issuer=f"{url}/realms/kansodo",
        keycloak_internal_url=url,
        keycloak_audience="kansodo-api",
    )
    # Real signature validation and live session checks; no authentication mocks.
    with TestClient(create_app(settings)) as client:
        yield client


def headers(tokens):
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def assert_profile_denied(live_api, auth, status):
    assert live_api.get("/api/account", headers=auth).status_code == status
    update = live_api.patch("/api/account", headers=auth, json={"first_name": "Sam"})
    assert update.status_code == status


def enable_profile_access(http, admin):
    clients = http.get(
        "/admin/realms/kansodo/clients", params={"clientId": CLIENT}, headers=admin
    ).json()
    account = http.get(
        "/admin/realms/kansodo/clients", params={"clientId": "account"}, headers=admin
    ).json()[0]
    roles = http.get(f"/admin/realms/kansodo/clients/{account['id']}/roles", headers=admin).json()
    assert (
        http.post(
            f"/admin/realms/kansodo/clients/{clients[0]['id']}/scope-mappings/clients/{account['id']}",
            headers=admin,
            json=[role for role in roles if role["name"] in {"manage-account", "view-profile"}],
        ).status_code
        == 204
    )


def test_profile_operations_authenticate_once_and_preserve_unrelated_data(identity, live_api):
    http, admin, add_user, _, login = identity
    enable_profile_access(http, admin)
    profile = http.get("/admin/realms/kansodo/users/profile", headers=admin).json()
    for attribute in profile["attributes"]:
        if attribute["name"] in {"firstName", "lastName"}:
            attribute.pop("required", None)
    profile["attributes"].append(
        {
            "name": "privateNote",
            "permissions": {"view": ["admin"], "edit": ["admin"]},
        }
    )
    assert (
        http.put("/admin/realms/kansodo/users/profile", headers=admin, json=profile).status_code
        == 200
    )
    username, other = add_user(), add_user()
    user = http.get(
        "/admin/realms/kansodo/users", params={"username": username, "exact": "true"}, headers=admin
    ).json()[0]
    user_path = f"/admin/realms/kansodo/users/{user['id']}"
    user["attributes"] = {"privateNote": ["keep this"]}
    assert http.put(user_path, headers=admin, json=user).status_code == 204
    tokens = login(username)
    own_headers = headers(tokens)
    calls = []
    live_api.app.state.account_service.client.event_hooks["request"].append(
        lambda request: calls.append((request.method, request.url.path))
    )

    response = live_api.get("/api/account", headers=own_headers)
    assert response.status_code == 200
    assert response.json() == {"first_name": "Security", "last_name": "Test", "email": username}
    assert calls == [("GET", "/realms/kansodo/kansodo-account/profile")]
    calls.clear()
    response = live_api.patch("/api/account", headers=own_headers, json={"first_name": "  Sam  "})
    assert response.status_code == 200, response.text
    assert response.json() == {"first_name": "Sam", "last_name": "Test", "email": username}
    assert calls == [("PATCH", "/realms/kansodo/kansodo-account/profile")]
    stored = http.get(user_path, headers=admin).json()
    assert stored["attributes"]["privateNote"] == ["keep this"]
    assert stored["username"] == username

    # Realm profile rules must still be enforced by the consolidated operation.
    for attribute in profile["attributes"]:
        if attribute["name"] == "firstName":
            attribute.setdefault("validations", {})["length"] = {"max": 5}
    assert (
        http.put("/admin/realms/kansodo/users/profile", headers=admin, json=profile).status_code
        == 200
    )
    assert (
        live_api.patch(
            "/api/account", headers=own_headers, json={"first_name": "Too long"}
        ).status_code
        == 400
    )
    assert http.get(user_path, headers=admin).json()["firstName"] == "Sam"

    response = live_api.patch(
        "/api/account",
        headers=own_headers,
        json={"first_name": "", "last_name": "   "},
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"first_name": "", "last_name": "", "email": username}
    assert (
        live_api.patch(
            "/api/account", headers=own_headers, json={"email": "changed@example.com"}
        ).status_code
        == 422
    )
    assert (
        live_api.patch(
            "/api/account", headers=own_headers, json={"email": username, "id": "another-user"}
        ).status_code
        == 422
    )
    assert (
        http.patch(
            "/realms/kansodo/kansodo-account/profile",
            headers=own_headers,
            json={"email": username, "username": "injected"},
        ).status_code
        == 400
    )
    other_user = http.get(
        "/admin/realms/kansodo/users", params={"username": other, "exact": "true"}, headers=admin
    ).json()[0]
    assert other_user["firstName"] == "Security"

    sid = jwt.decode(tokens["access_token"], options={"verify_signature": False})["sid"]
    assert http.delete(f"/admin/realms/kansodo/sessions/{sid}", headers=admin).status_code == 204
    assert_profile_denied(live_api, own_headers, 401)
    assert live_api.get("/api/todos", headers=own_headers).status_code == 401
    assert http.get(user_path, headers=admin).json().get("firstName", "") == ""


def test_logout_and_deletion_immediately_reject_old_profile_tokens(identity, live_api):
    http, admin, add_user, grant, login = identity
    enable_profile_access(http, admin)
    username = add_user()
    tokens = login(username)
    own_headers = headers(tokens)
    assert live_api.get("/api/account", headers=own_headers).status_code == 200
    response = http.post(
        "/realms/kansodo/protocol/openid-connect/logout",
        data={"client_id": CLIENT, "refresh_token": tokens["refresh_token"]},
    )
    assert response.status_code == 204
    assert_profile_denied(live_api, own_headers, 401)
    tokens = login(username)
    own_headers = headers(tokens)
    assert live_api.get("/api/account", headers=own_headers).status_code == 200
    settings = live_api.app.state.account_service.settings
    worker = DeletionProvider(settings, http, settings.deletion_worker_secret)

    def recover():
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if process_one(live_api.app.state.session_factory, worker):
                return
            time.sleep(0.05)
        pytest.fail("No approved deletion became due")

    with ThreadPoolExecutor(max_workers=1) as pool:
        running = pool.submit(recover)
        response = live_api.request(
            "DELETE",
            "/api/account",
            headers=own_headers,
            json={"current_password": PASSWORD, "confirmation": "DELETE"},
        )
        running.result()
        assert response.status_code == 204
    assert_profile_denied(live_api, own_headers, 401)
    assert live_api.get("/api/todos", headers=own_headers).status_code == 401
    assert grant(grant_type="password", username=username, password=PASSWORD).status_code == 400


def test_profile_access_requires_the_existing_account_roles(identity, live_api):
    http, admin, add_user, _, login = identity
    username = add_user()
    assert_profile_denied(live_api, headers(login(username)), 403)
    enable_profile_access(http, admin)
    own_headers = headers(login(username))
    assert live_api.get("/api/account", headers=own_headers).status_code == 200
    user = http.get(
        "/admin/realms/kansodo/users", params={"username": username, "exact": "true"}, headers=admin
    ).json()[0]
    assert (
        http.put(
            f"/admin/realms/kansodo/users/{user['id']}", headers=admin, json={"enabled": False}
        ).status_code
        == 204
    )
    assert_profile_denied(live_api, own_headers, 401)


def test_password_change_revokes_current_other_and_offline_sessions(identity, live_api):
    http, admin, add_user, grant, login = identity
    enable_profile_access(http, admin)
    username = add_user()
    current, other, offline = login(username), login(username), login(username, offline=True)
    unaffected = login(add_user())
    # Keep only the two regular sessions, then prove the offline grant still works.
    # Keycloak may give an offline grant a different ID from its online session.
    claims = jwt.decode(offline["access_token"], options={"verify_signature": False})
    kept = {
        jwt.decode(tokens["access_token"], options={"verify_signature": False})["sid"]
        for tokens in [current, other]
    }
    path = f"/admin/realms/kansodo/users/{claims['sub']}/sessions"
    online = http.get(path, headers=admin)
    online.raise_for_status()
    for item in online.json():
        if item["id"] not in kept:
            assert (
                http.delete(
                    f"/admin/realms/kansodo/sessions/{item['id']}", headers=admin
                ).status_code
                == 204
            )
    assert {item["id"] for item in http.get(path, headers=admin).json()} == kept
    refreshed = grant(grant_type="refresh_token", refresh_token=offline["refresh_token"])
    refreshed.raise_for_status()
    offline = refreshed.json()
    assert (
        jwt.decode(offline["refresh_token"], options={"verify_signature": False})["typ"]
        == "Offline"
    )
    for tokens in [current, other, offline, unaffected]:
        assert live_api.get("/api/me", headers=headers(tokens)).status_code == 200

    response = live_api.post(
        "/api/account/password",
        headers=headers(current),
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert response.status_code == 204
    assert response.headers["cache-control"] == "no-store"
    for tokens in [current, other, offline]:
        assert live_api.get("/api/me", headers=headers(tokens)).status_code == 401
        assert live_api.get("/api/todos", headers=headers(tokens)).status_code == 401
        assert live_api.get("/api/account", headers=headers(tokens)).status_code == 401
        refresh = grant(grant_type="refresh_token", refresh_token=tokens["refresh_token"])
        assert refresh.status_code == 400
        assert refresh.json()["error"] == "invalid_grant"
    assert live_api.get("/api/me", headers=headers(unaffected)).status_code == 200
    assert (
        grant(grant_type="refresh_token", refresh_token=unaffected["refresh_token"]).status_code
        == 200
    )
    old_password = grant(grant_type="password", username=username, password=PASSWORD)
    assert old_password.status_code == 400
    assert old_password.json()["error"] == "invalid_grant"
    assert (
        live_api.get("/api/me", headers=headers(login(username, NEW_PASSWORD))).status_code == 200
    )


@pytest.mark.parametrize(
    "current_password,new_password",
    [("incorrect-password", NEW_PASSWORD), (PASSWORD, "too-short")],
)
def test_rejected_password_change_preserves_credentials_and_sessions(
    identity, live_api, current_password, new_password
):
    _, _, add_user, grant, login = identity
    username = add_user()
    sessions = [login(username), login(username), login(username, offline=True)]
    response = live_api.post(
        "/api/account/password",
        headers=headers(sessions[0]),
        json={"current_password": current_password, "new_password": new_password},
    )
    assert response.status_code == 400
    for tokens in sessions:
        assert live_api.get("/api/me", headers=headers(tokens)).status_code == 200
        assert (
            grant(grant_type="refresh_token", refresh_token=tokens["refresh_token"]).status_code
            == 200
        )
    assert live_api.get("/api/me", headers=headers(login(username))).status_code == 200


def test_deletion_recovery_and_admin_outbox(identity, live_api):
    http, admin, add_user, _, login = identity
    account = live_api.app.state.account_service
    factory = live_api.app.state.session_factory
    worker = DeletionProvider(account.settings, http, account.settings.deletion_worker_secret)
    monitor = DeletionProvider(account.settings, http, account.settings.deletion_monitor_secret)
    username = add_user()
    auth = headers(login(username))
    owner = live_api.get("/api/me", headers=auth).json()["id"]
    payload = {"confirmation": "DELETE", "current_password": PASSWORD}
    path = "/realms/kansodo/kansodo-account/"
    assert http.post(path + "delete", headers=auth, json=payload).status_code in (404, 405)
    op = uuid4()
    body = {
        "operation": str(op),
        "subject": owner,
        "deadline": int(utc_now().timestamp()) + 30,
        "currentPassword": PASSWORD,
        "confirmation": "DELETE",
    }
    api_headers = {**auth, "X-Kansodo-Service": os.environ["KANSODO_DELETION_API_SECRET"]}
    public = http.post(path + "deletion/authorize", headers=auth, json=body)
    assert public.status_code == 403
    wrong_owner = http.post(
        path + "deletion/authorize", headers=api_headers, json={**body, "subject": str(uuid4())}
    )
    assert wrong_owner.status_code == 400
    denied = http.post(
        path + "deletion/complete",
        headers=api_headers,
        json={"operation": str(op), "subject": owner},
    )
    assert denied.status_code == 403
    assert worker.request("close", op, owner) == "closed"
    late = http.post(path + "deletion/authorize", headers=api_headers, json=body)
    assert late.json()["state"] == "closed"
    assert worker.request("complete", op, owner) == "closed"
    assert worker.request("complete", op, str(uuid4())) == "conflict"

    def delete(password):
        return live_api.request(
            "DELETE", "/api/account", headers=auth, json={**payload, "current_password": password}
        )

    assert delete("bad").status_code == 400
    assert live_api.get("/api/me", headers=auth).status_code == 200
    response = delete(PASSWORD)
    assert response.status_code == 202
    approved = response.json()["reference"]
    assert live_api.get("/api/me", headers=auth).status_code == 401
    assert worker.request("status", approved, owner) == "approved"
    assert process_one(factory, worker)
    assert worker.request("complete", approved, owner) == "absent"
    with factory() as session:
        assert finished(session, owner)
    assert http.get(f"/admin/realms/kansodo/users/{owner}", headers=admin).status_code == 404

    # Reusing the email must not transfer a previous approval to the replacement.
    replacement = http.post(
        "/admin/realms/kansodo/users",
        headers=admin,
        json={"username": username, "email": username, "enabled": True},
    )
    assert replacement.status_code == 201
    other = replacement.headers["location"].rsplit("/", 1)[-1]
    assert worker.request("complete", approved, other) == "conflict"
    assert http.delete(f"/admin/realms/kansodo/users/{other}", headers=admin).status_code == 204
    with patch.object(monitor, "acknowledge", wraps=monitor.acknowledge) as ack:
        ingest(factory, monitor)
        ack.assert_called_once()
        assert {event.subject for event in ack.call_args.args[0]} == {owner, other}
    assert not monitor.events()
    assert process_one(factory, worker)
    with factory() as session:
        assert finished(session, other)


def test_first_authorization_and_closure_serialize(identity, live_api):
    http, _, add_user, _, login = identity
    auth = headers(login(add_user()))
    owner = live_api.get("/api/me", headers=auth).json()["id"]
    settings = live_api.app.state.account_service.settings
    worker = DeletionProvider(settings, http, settings.deletion_worker_secret)
    operation = uuid4()
    ready = Barrier(2, timeout=10)

    def authorize():
        ready.wait()
        response = http.post(
            "/realms/kansodo/kansodo-account/deletion/authorize",
            headers={**auth, "X-Kansodo-Service": os.environ["KANSODO_DELETION_API_SECRET"]},
            json={
                "operation": str(operation),
                "subject": owner,
                "currentPassword": PASSWORD,
                "confirmation": "DELETE",
                "deadline": int(utc_now().timestamp()) + 30,
            },
        )
        return response.json()["state"]

    with ThreadPoolExecutor(max_workers=1) as pool:
        decision = pool.submit(authorize)
        ready.wait()
        state = worker.request("close", operation, owner)
        assert state in {"approved", "closed"}
        assert decision.result() == state
        assert worker.request("status", operation, owner) == state
    if state == "approved":
        assert worker.request("complete", operation, owner) == "completed"
    else:
        assert worker.request("complete", operation, owner) == "closed"
        assert live_api.get("/api/me", headers=auth).status_code == 200


def test_unacknowledged_batch_does_not_hide_later_admin_deletions(identity, live_api):
    http, admin, _, _, _ = identity
    settings = live_api.app.state.account_service.settings
    monitor = DeletionProvider(settings, http, settings.deletion_monitor_secret)
    factory = live_api.app.state.session_factory
    owners = set()
    for _ in range(51):
        response = http.post(
            "/admin/realms/kansodo/users", headers=admin, json={"username": uuid4().hex}
        )
        assert response.status_code == 201
        owner = response.headers["location"].rsplit("/", 1)[-1]
        owners.add(owner)
        assert http.delete(f"/admin/realms/kansodo/users/{owner}", headers=admin).status_code == 204

    # Simulate a crashed monitor holding a whole page without acknowledging it.
    batch = monitor.events()
    assert len(batch) == 50
    (remaining,) = owners - {event.subject for event in batch}
    ingest(factory, monitor)
    with factory() as session:
        assert blocked(session, remaining)
    # Only the first batch should be redelivered when the claim expires.
    deadline = time.monotonic() + 40
    while not (replayed := monitor.events()) and time.monotonic() < deadline:
        time.sleep(1)
    assert {event.operation for event in replayed} == {event.operation for event in batch}
    monitor.acknowledge(replayed)
    monitor.acknowledge(replayed)  # Lost acknowledgment response is safe to replay.
    worker = DeletionProvider(settings, http, settings.deletion_worker_secret)
    assert process_one(factory, worker)
    with factory() as session:
        assert finished(session, remaining)
