import html
import os
import re
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit
from uuid import uuid4

import httpx2
import jwt
import pytest
from fastapi.testclient import TestClient
from kansodo.config import Settings
from kansodo.main import create_app

pytestmark = pytest.mark.skipif(
    not os.getenv("KANSODO_TEST_EMAIL_IDENTITY_URL"), reason="Requires disposable email stack"
)
PASSWORD = "Email-confirmation-password-123!"
CLIENT = "kansodo-web"


@pytest.fixture(scope="module")
def email_server():
    url = os.environ["KANSODO_TEST_EMAIL_IDENTITY_URL"].rstrip("/")
    inbox = os.environ["KANSODO_TEST_EMAIL_INBOX_URL"]
    with (
        httpx2.Client(base_url=url, timeout=20, trust_env=False) as http,
        httpx2.Client(base_url=inbox, timeout=10, trust_env=False) as mail,
    ):
        response = http.post(
            "/realms/master/protocol/openid-connect/token",
            data={
                "grant_type": "password",
                "client_id": "admin-cli",
                "username": "admin",
                "password": os.getenv("KANSODO_TEST_ADMIN_PASSWORD", "sec005-test-admin"),
            },
        )
        response.raise_for_status()
        admin = {"Authorization": f"Bearer {response.json()['access_token']}"}
        smtp = {"host": "mailpit", "port": "1025", "from": "noreply@kansodo.test"}
        response = http.post(
            "/admin/realms",
            headers=admin,
            json={
                "realm": "kansodo",
                "enabled": True,
                "sslRequired": "none",
                "emailTheme": "kansodo",
                "loginTheme": "kansodo",
                "duplicateEmailsAllowed": False,
                "registrationEmailAsUsername": True,
                "loginWithEmailAllowed": True,
                "smtpServer": smtp,
            },
        )
        assert response.status_code == 201, "Refusing to reuse an existing realm"
        try:
            response = http.post(
                "/admin/realms/kansodo/clients",
                headers=admin,
                json={
                    "clientId": CLIENT,
                    "publicClient": True,
                    "standardFlowEnabled": True,
                    "directAccessGrantsEnabled": True,
                    "defaultClientScopes": ["basic", "profile", "email", "roles"],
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
            action = http.get(
                "/admin/realms/kansodo/authentication/required-actions/UPDATE_EMAIL",
                headers=admin,
            ).json()
            action["enabled"] = True
            action.setdefault("config", {})["verifyEmail"] = "true"
            assert (
                http.put(
                    "/admin/realms/kansodo/authentication/required-actions/UPDATE_EMAIL",
                    headers=admin,
                    json=action,
                ).status_code
                == 204
            )
            yield SimpleNamespace(http=http, mail=mail, admin=admin, url=url, smtp=smtp)
        finally:
            assert http.delete("/admin/realms/kansodo", headers=admin).status_code == 204


@pytest.fixture
def email_account(email_server, test_database_url):
    server = email_server
    prefix = f"email-change-{uuid4().hex}"
    old_email = f"{prefix}@example.test"
    response = server.http.post(
        "/admin/realms/kansodo/users",
        headers=server.admin,
        json={
            "username": old_email,
            "email": old_email,
            "emailVerified": True,
            "firstName": "Email",
            "lastName": "Test",
            "enabled": True,
            "credentials": [{"type": "password", "value": PASSWORD, "temporary": False}],
        },
    )
    assert response.status_code == 201
    user_path = urlsplit(response.headers["location"]).path
    tokens = server.http.post(
        "/realms/kansodo/protocol/openid-connect/token",
        data={
            "grant_type": "password",
            "client_id": CLIENT,
            "username": old_email,
            "password": PASSWORD,
        },
    )
    tokens.raise_for_status()
    settings = Settings(
        _env_file=None,
        database_url=test_database_url,
        keycloak_issuer=f"{server.url}/realms/kansodo",
        keycloak_internal_url=server.url,
    )
    try:
        with TestClient(create_app(settings)) as api:
            api.headers["Authorization"] = f"Bearer {tokens.json()['access_token']}"
            yield SimpleNamespace(
                api=api,
                server=server,
                old_email=old_email,
                new_email=f"{prefix}-new@example.test",
                other_email=f"{prefix}-other@example.test",
                user_path=user_path,
                tokens=tokens.json(),
                prefix=prefix,
            )
    finally:
        assert server.http.delete(user_path, headers=server.admin).status_code == 204
        messages = server.mail.get("/api/v1/search", params={"query": f"to:{prefix}"}).json()[
            "messages"
        ]
        if messages:
            assert server.mail.request(
                "DELETE", "/api/v1/messages", json={"IDs": [m["ID"] for m in messages]}
            ).is_success


def state(account):
    response = account.server.http.get(account.user_path, headers=account.server.admin)
    response.raise_for_status()
    return response.json()


def send(account, email=None, password=PASSWORD):
    return account.api.post(
        "/api/account/email",
        json={"email": email or account.new_email, "current_password": password},
    )


def confirmation_link(account, email=None):
    mail = account.server.mail
    for _ in range(40):
        messages = mail.get(
            "/api/v1/search", params={"query": f"to:{email or account.new_email}"}
        ).json()["messages"]
        if messages:
            break
        time.sleep(0.1)
    assert len(messages) == 1
    message = mail.get(f"/api/v1/message/{messages[0]['ID']}").json()
    assert message["Subject"] == "Confirm your new email for Kansodo"
    assert (email or account.new_email) in message["Text"]
    assert "Confirm your new email address." in message["Text"]
    return next(
        html.unescape(link)
        for link in re.findall(r'href="([^"]+)"', message["HTML"])
        if "/login-actions/" in link
    )


def confirm(link):
    # A separate browser has no pre-existing login/authentication session.
    with httpx2.Client(follow_redirects=True, trust_env=False, timeout=20) as browser:
        return browser.get(link)


def test_email_stays_active_until_confirmation_and_link_cannot_be_reused(email_account):
    account = email_account
    response = send(account)
    assert response.status_code == 200
    assert response.json()["email"] == account.old_email
    assert response.headers["cache-control"] == "no-store"
    assert state(account)["email"] == account.old_email
    assert state(account)["emailVerified"] is True
    assert account.api.get("/api/account").json()["email"] == account.old_email
    # An unconfirmed change must not stop the owner signing in with the old address.
    login = account.server.http.post(
        "/realms/kansodo/protocol/openid-connect/token",
        data={
            "client_id": CLIENT,
            "grant_type": "password",
            "username": account.old_email,
            "password": PASSWORD,
        },
    )
    assert login.status_code == 200
    # Saving an unrelated profile edit must not clear pending confirmation.
    assert account.api.patch("/api/account", json={"first_name": "Edited"}).is_success
    link = confirmation_link(account)
    assert confirm(link).is_success
    assert state(account)["email"] == account.new_email
    assert state(account)["emailVerified"] is True
    assert account.api.get("/api/account").json()["email"] == account.new_email
    # Names can be saved after confirmation without resubmitting a stale address.
    updated = account.api.patch("/api/account", json={"first_name": "After confirmation"})
    assert updated.status_code == 200
    assert updated.json() == {
        "first_name": "After confirmation",
        "last_name": "Test",
        "email": account.new_email,
    }
    refresh = account.server.http.post(
        "/realms/kansodo/protocol/openid-connect/token",
        data={
            "client_id": CLIENT,
            "grant_type": "refresh_token",
            "refresh_token": account.tokens["refresh_token"],
        },
    )
    refresh.raise_for_status()
    claims = jwt.decode(refresh.json()["access_token"], options={"verify_signature": False})
    assert claims["email"] == account.new_email
    assert claims["email_verified"] is True
    assert not confirm(link).is_success
    assert state(account)["email"] == account.new_email


def test_wrong_password_and_rate_limit_preserve_the_existing_address(email_account):
    account = email_account
    assert send(account, password="incorrect-password").status_code == 400
    assert state(account)["email"] == account.old_email
    assert send(account).is_success
    # Signup verification and address changes draw from the same per-account budget.
    assert (
        account.server.http.put(
            f"{account.user_path}/send-verify-email", headers=account.server.admin
        ).status_code
        == 429
    )
    response = send(account, account.other_email)
    assert response.status_code == 429
    assert "60 seconds" in response.json()["detail"]
    assert 0 < int(response.headers["Retry-After"]) <= 60
    assert state(account)["email"] == account.old_email
    # A rejected resend must leave the already delivered link usable.
    assert confirm(confirmation_link(account)).is_success
    assert state(account)["email"] == account.new_email


def test_pending_confirmation_does_not_bypass_an_administrators_required_action(email_account):
    account = email_account
    assert send(account).is_success
    assert (
        account.server.http.put(
            account.user_path,
            headers=account.server.admin,
            json={"requiredActions": ["UPDATE_EMAIL"]},
        ).status_code
        == 204
    )
    login = account.server.http.post(
        "/realms/kansodo/protocol/openid-connect/token",
        data={
            "client_id": CLIENT,
            "grant_type": "password",
            "username": account.old_email,
            "password": PASSWORD,
        },
    )
    assert login.status_code == 400
    assert login.json()["error"] == "invalid_grant"
    assert state(account)["email"] == account.old_email


def test_tampered_link_does_not_change_the_address_or_consume_the_valid_link(email_account):
    account = email_account
    assert send(account).is_success
    link = confirmation_link(account)
    parts = urlsplit(link)
    query = parse_qs(parts.query)
    segments = query["key"][0].split(".")
    segments[1] = ("a" if segments[1][0] != "a" else "b") + segments[1][1:]
    query["key"] = [".".join(segments)]
    tampered = urlunsplit(parts._replace(query=urlencode(query, doseq=True)))
    assert not confirm(tampered).is_success
    assert state(account)["email"] == account.old_email
    assert confirm(link).is_success
    assert state(account)["email"] == account.new_email


def test_expired_link_does_not_change_the_address(email_account):
    account = email_account
    server = account.server
    realm_path = "/admin/realms/kansodo"
    lifetime = "actionTokenGeneratedByUserLifespan"
    previous = server.http.get(realm_path, headers=server.admin).json()[lifetime]
    server.http.put(realm_path, headers=server.admin, json={lifetime: 2}).raise_for_status()
    try:
        assert send(account).is_success
        link = confirmation_link(account)
        encoded = parse_qs(urlsplit(link).query)["key"][0]
        payload = jwt.decode(encoded, options={"verify_signature": False})
        assert payload["exp"] - payload["iat"] == 2
        # Allow for Keycloak's whole-second clock even with slow mail delivery.
        time.sleep(max(0, payload["exp"] + 1 - time.time()))
        assert not confirm(link).is_success
        assert state(account)["email"] == account.old_email
    finally:
        server.http.put(
            realm_path, headers=server.admin, json={lifetime: previous}
        ).raise_for_status()


def test_address_claimed_after_sending_is_rejected_at_confirmation(email_account):
    account = email_account
    assert send(account).is_success
    link = confirmation_link(account)
    server = account.server
    created = server.http.post(
        "/admin/realms/kansodo/users",
        headers=server.admin,
        json={"username": account.other_email, "email": account.new_email, "enabled": True},
    )
    assert created.status_code == 201
    try:
        assert not confirm(link).is_success
        assert state(account)["email"] == account.old_email
    finally:
        assert (
            server.http.delete(created.headers["location"], headers=server.admin).status_code == 204
        )


def test_failed_delivery_keeps_the_account_unchanged_and_spends_no_allowance(email_account):
    account = email_account
    server = account.server
    assert (
        server.http.put(
            "/admin/realms/kansodo",
            headers=server.admin,
            json={"smtpServer": {**server.smtp, "port": "1"}},
        ).status_code
        == 204
    )
    try:
        response = send(account)
        assert response.status_code == 503
        assert "couldn't send" in response.json()["detail"]
        assert state(account)["email"] == account.old_email
        assert not state(account).get("attributes")
    finally:
        assert (
            server.http.put(
                "/admin/realms/kansodo", headers=server.admin, json={"smtpServer": server.smtp}
            ).status_code
            == 204
        )
    # Failed delivery spends no verification allowance.
    assert send(account).is_success
    assert confirm(confirmation_link(account)).is_success
