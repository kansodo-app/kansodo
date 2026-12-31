import base64
import hashlib
import html
import os
import re
import shlex
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urljoin
from uuid import UUID, uuid4

import httpx2
import pytest
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[3]
ENV_FILE = Path(os.getenv("DEV_ENV_FILE", ROOT / "dev/.env"))
pytestmark = pytest.mark.skipif(
    os.getenv("KANSODO_TEST_EMAIL_LIMITS") != "1", reason="Requires local Keycloak and Mailpit"
)


def authenticate_admin(client):
    env = dotenv_values(ENV_FILE)
    response = client.post(
        "/realms/master/protocol/openid-connect/token",
        data={
            "grant_type": "password",
            "client_id": "admin-cli",
            "username": env.get("KEYCLOAK_ADMIN_USERNAME", "admin"),
            "password": env["KEYCLOAK_ADMIN_PASSWORD"],
        },
    )
    assert response.status_code == 200
    client.headers["Authorization"] = f"Bearer {response.json()['access_token']}"


@pytest.fixture(scope="module")
def quota_server():
    env = dotenv_values(ENV_FILE)
    url = env.get("KANSODO_AUTH_URL") or f"https://{env.get('KANSODO_HOST', 'localhost')}:8080"
    docker = shlex.split(os.getenv("KANSODO_TEST_DOCKER_COMMAND", "docker"))
    compose = [
        *docker,
        "compose",
        "--env-file",
        str(ENV_FILE),
        "-f",
        str(ROOT / "dev/compose.yaml"),
    ]
    if override := os.getenv("KANSODO_TEST_COMPOSE_OVERRIDE"):
        compose.extend(["-f", override])
    with httpx2.Client(base_url=url, verify=False, trust_env=False, timeout=30) as client:
        authenticate_admin(client)
        realm = client.get("/admin/realms/kansodo").json()
        assert realm["smtpServer"]["host"] == "mailpit", "Tests must capture emails locally"

        def sql(statement):
            result = subprocess.run(
                [
                    *compose,
                    "exec",
                    "-T",
                    "keycloak-db",
                    "psql",
                    "-U",
                    "keycloak",
                    "-d",
                    "keycloak",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-At",
                ],
                input=statement,
                text=True,
                capture_output=True,
                check=False,
            )
            assert result.returncode == 0, result.stderr
            return result.stdout.strip()

        yield client, sql, compose


@pytest.fixture
def quota_user(quota_server):
    client, sql, _ = quota_server
    email = f"email-quota-{uuid4().hex}@example.test"
    created = client.post(
        "/admin/realms/kansodo/users",
        json={"username": email, "email": email, "enabled": True, "emailVerified": False},
    )
    assert created.status_code == 201
    user_id = str(UUID(created.headers["location"].rsplit("/", 1)[-1]))
    try:
        yield user_id
    finally:
        assert client.delete(f"/admin/realms/kansodo/users/{user_id}").status_code == 204
        assert (
            sql(f"SELECT count(*) FROM kansodo_verification_email WHERE user_id='{user_id}';")
            == "0"
        )
        inbox = os.getenv("PLAYWRIGHT_MAILPIT_URL", "http://127.0.0.1:8025")
        with httpx2.Client(base_url=inbox, trust_env=False) as mail:
            messages = mail.get("/api/v1/search", params={"query": f"to:{email}"}).json()[
                "messages"
            ]
            if messages:
                assert mail.request(
                    "DELETE",
                    "/api/v1/messages",
                    json={"IDs": [message["ID"] for message in messages]},
                ).is_success


def send(client, user_id):
    return client.put(f"/admin/realms/kansodo/users/{user_id}/send-verify-email")


def seed(sql, user_id, timestamps):
    encoded = ",".join(str(int(timestamp)) for timestamp in timestamps)
    sql(
        "INSERT INTO kansodo_verification_email (user_id,sent_at) "
        f"VALUES ('{user_id}','{encoded}') "
        "ON CONFLICT (user_id) DO UPDATE SET sent_at=EXCLUDED.sent_at;"
    )


def history(sql, user_id):
    encoded = sql(f"SELECT sent_at FROM kansodo_verification_email WHERE user_id='{user_id}';")
    return [int(timestamp) for timestamp in encoded.split(",")] if encoded else []


def test_initial_email_counts_and_immediate_resend_is_rejected(quota_server, quota_user):
    client, sql, _ = quota_server
    assert send(client, quota_user).status_code == 204
    sent = history(sql, quota_user)
    assert len(sent) == 1
    rejected = send(client, quota_user)
    assert rejected.status_code == 429
    assert 0 < int(rejected.headers["Retry-After"]) <= 60
    assert history(sql, quota_user) == sent


def test_five_email_cap_and_rolling_expiry(quota_server, quota_user):
    client, sql, _ = quota_server
    now = int(time.time())
    seed(sql, quota_user, [now - 600, now - 480, now - 360, now - 240])
    assert send(client, quota_user).status_code == 204
    rejected = send(client, quota_user)
    assert rejected.status_code == 429
    assert int(rejected.headers["Retry-After"]) > 23 * 60 * 60
    assert len(history(sql, quota_user)) == 5

    # Expiring only the oldest timestamp frees exactly one allowance.
    seed(sql, quota_user, [now - 86_401, now - 600, now - 480, now - 360, now - 240])
    assert send(client, quota_user).status_code == 204
    assert len(history(sql, quota_user)) == 5


def test_concurrent_requests_cannot_spend_the_same_allowance(quota_server, quota_user):
    client, sql, _ = quota_server
    now = int(time.time())
    seed(sql, quota_user, [now - 600, now - 480, now - 360, now - 240])
    with ThreadPoolExecutor(max_workers=6) as pool:
        statuses = list(pool.map(lambda _: send(client, quota_user).status_code, range(6)))
    assert statuses.count(204) == 1
    assert statuses.count(429) == 5
    assert len(history(sql, quota_user)) == 5


def test_verification_page_explains_limits_and_existing_link_still_works(quota_server, quota_user):
    client, sql, _ = quota_server
    password = f"Quota-{uuid4().hex}!"
    user = client.get(f"/admin/realms/kansodo/users/{quota_user}").json()
    assert (
        client.put(
            f"/admin/realms/kansodo/users/{quota_user}/reset-password",
            json={"type": "password", "value": password, "temporary": False},
        ).status_code
        == 204
    )
    client_id = dotenv_values(ENV_FILE).get("KANSODO_WEB_CLIENT_ID") or "kansodo-web"
    clients = client.get("/admin/realms/kansodo/clients", params={"clientId": client_id}).json()
    redirect = clients[0]["baseUrl"]
    verifier = uuid4().hex + uuid4().hex
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    )

    # Only intercept the CI frontend origin. Local runs still reach the dev app.
    def app_callback(request):
        assert request.url.copy_with(query=None, fragment=None) == httpx2.URL(redirect)
        assert request.url.params.get("code") and "error" not in request.url.params
        return httpx2.Response(200)

    with httpx2.Client(
        base_url=client.base_url,
        verify=False,
        trust_env=False,
        follow_redirects=True,
        mounts={"https://app.example.test": httpx2.MockTransport(app_callback)},
    ) as browser:
        page = browser.get(
            "/realms/kansodo/protocol/openid-connect/auth",
            params={
                "client_id": client_id,
                "response_type": "code",
                "scope": "openid",
                "redirect_uri": redirect,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            },
        )
        action = re.search(r'<form id="kc-form-login"[^>]+action="([^"]+)"', page.text)
        assert action, "Keycloak renders the login form"
        page = browser.post(
            html.unescape(action[1]), data={"username": user["username"], "password": password}
        )
        assert 'data-page-id="login-login-verify-email"' in page.text
        assert "Please verify your email address to activate your account." in page.text
        assert "to resend verification email." in page.text
        assert len(history(sql, quota_user)) == 1

        def resend(page):
            link = re.search(r'<a id="kc-resend" href="([^"]+)"', page.text)
            assert link, "The waiting page offers verification resend"
            return browser.get(urljoin(str(page.url), html.unescape(link[1])))

        page = resend(page)
        assert page.status_code == 429
        assert "seconds before requesting another verification email" in page.text
        assert 0 < int(page.headers["Retry-After"]) <= 60
        now = int(time.time())
        seed(sql, quota_user, [now - 600, now - 480, now - 360, now - 240, now - 120])
        page = resend(page)
        assert page.status_code == 429
        limit_page = html.unescape(page.text)
        assert "You've reached the limit of five verification emails" in limit_page
        assert re.search(r"can request another in [0-9]+ hours?", limit_page)
        assert int(page.headers["Retry-After"]) > 23 * 60 * 60

        inbox = os.getenv("PLAYWRIGHT_MAILPIT_URL", "http://127.0.0.1:8025")
        with httpx2.Client(base_url=inbox, trust_env=False) as mail:
            messages = mail.get("/api/v1/search", params={"query": f"to:{user['email']}"}).json()[
                "messages"
            ]
            assert len(messages) == 1
            message = mail.get(f"/api/v1/message/{messages[0]['ID']}").json()
            assert message["Subject"] == "Verify your email for Kansodo"
            for body in (message["Text"], html.unescape(message["HTML"])):
                assert "Welcome to Kansodo." in body
                assert "Confirm your email address to finish setting up your account." in body
                assert "This link expires in " in body
                assert (
                    "If you didn't sign up for Kansodo, you can safely ignore this email." in body
                )
                assert "Someone has created" not in body
            links = re.findall(r'href="([^"]+)"', message["HTML"])
            link = next(html.unescape(link) for link in links if "/login-actions/" in link)
        assert browser.get(link).is_success
        verified = client.get(f"/admin/realms/kansodo/users/{quota_user}").json()
        assert verified["emailVerified"] is True


@pytest.mark.skipif(
    os.getenv("KANSODO_TEST_EMAIL_LIMITS_RESTART") != "1",
    reason="Explicitly opt into a Keycloak restart",
)
def test_daily_cap_survives_a_keycloak_restart(quota_server, quota_user):
    client, sql, compose = quota_server
    now = int(time.time())
    seed(sql, quota_user, [now - 600, now - 480, now - 360, now - 240, now - 120])
    subprocess.run([*compose, "restart", "keycloak"], check=True, capture_output=True)
    subprocess.run(
        [*compose, "up", "-d", "--wait", "--no-deps", "keycloak"], check=True, capture_output=True
    )
    # Startup can take longer than the master realm access token lifetime.
    authenticate_admin(client)
    response = send(client, quota_user)
    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 23 * 60 * 60
    assert len(history(sql, quota_user)) == 5
