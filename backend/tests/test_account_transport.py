import json
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from kansodo.account_service import AccountService
from kansodo.config import Settings
from kansodo.reminder_email import recipient_client, verified_address
from pydantic import SecretStr


@pytest.fixture
def identity_server():
    accepted, received = [], []

    class Server(ThreadingHTTPServer):
        def get_request(self):
            connection, address = super().get_request()
            accepted.append(address)
            return connection, address

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            received.append((self.headers.get("Authorization"), self.headers.get("Cookie")))
            self.send_response(204)
            self.send_header("Set-Cookie", "identity=private; Path=/")
            self.end_headers()

        def do_GET(self):
            received.append((self.headers.get("Authorization"), self.headers.get("Cookie")))
            if self.path == "/redirect/kansodo-account/profile":
                self.send_response(302)
                self.send_header("Location", "/unexpected-target")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            active = self.path.endswith("/active")
            body = (
                b""
                if active
                else json.dumps(
                    {
                        "first_name": self.headers["Authorization"],
                        "last_name": "",
                        "email": "test@example.com",
                    }
                ).encode()
            )
            self.send_response(204 if active else 200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Set-Cookie", "identity=private; Path=/")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = Server(("127.0.0.1", 0), Handler)
    worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    worker.start()
    account = AccountService(Settings(_env_file=None))
    account.base_url = f"http://127.0.0.1:{server.server_port}"
    try:
        yield account, accepted, received
    finally:
        account.close()
        server.shutdown()
        server.server_close()
        worker.join()


def test_worker_rechecks_recipients_on_one_connection_without_cookies(identity_server):
    account, accepted, received = identity_server
    settings = Settings(
        _env_file=None,
        keycloak_internal_url=account.base_url,
        reminder_client_secret=SecretStr("worker"),
    )
    with recipient_client() as http:
        for owner in ("alice", "bob"):
            assert verified_address(http, settings, owner) is None
    assert http.is_closed
    assert len(accepted) == 1
    assert received == [("Bearer worker", None)] * 2


def test_identity_calls_reuse_one_connection_without_retaining_user_cookies(identity_server):
    account, accepted, received = identity_server
    account.check_session("alice")
    assert account.read("alice").first_name == "Bearer alice"
    account.check_session("bob")
    assert account.read("bob").first_name == "Bearer bob"
    assert len(accepted) == 1
    assert received == [
        ("Bearer alice", None),
        ("Bearer alice", None),
        ("Bearer bob", None),
        ("Bearer bob", None),
    ]
    assert not account.client.cookies


def test_concurrent_identity_requests_keep_their_own_credentials(identity_server):
    account, _, received = identity_server
    tokens = [f"user-{index}" for index in range(12)]
    with ThreadPoolExecutor(max_workers=6) as executor:
        profiles = list(executor.map(account.read, tokens))
    assert [profile.first_name for profile in profiles] == [f"Bearer {token}" for token in tokens]
    assert all(cookie is None for _, cookie in received)


def test_upstream_redirects_do_not_forward_bearer_tokens(identity_server):
    account, _, received = identity_server
    account.base_url += "/redirect"
    with pytest.raises(HTTPException) as error:
        account.read("private-token")
    assert error.value.status_code == 502
    assert received == [("Bearer private-token", None)]


def test_application_shutdown_closes_the_identity_client(app):
    client = app.state.account_service.client
    with TestClient(app):
        assert not client.is_closed
    assert client.is_closed
