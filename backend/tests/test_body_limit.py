import asyncio
import json
import logging
from unittest.mock import AsyncMock

import pytest
from kansodo.api.auth import get_verified_user
from kansodo.api.middleware import RequestBodyLimitMiddleware
from starlette.requests import Request

LIMIT = 65536
# The body limit is global middleware; cover each supported body-bearing method.
BODY_ROUTES = [
    ("POST", "/api/account/password"),
    ("PATCH", "/api/account"),
    ("DELETE", "/api/account"),
]


def padded_task(size):
    body = b'{"title":"At the boundary"}'
    return body + b" " * (size - len(body))


def assert_rejected(response):
    assert response.status_code == 413
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"detail": "Your request is too large. Reduce it to 64 KiB or less."}


def test_declared_oversized_bodies_are_rejected_before_parsing_or_authentication(
    client, app, monkeypatch, caplog, subtests
):
    caplog.set_level(logging.DEBUG)

    async def unexpected_json(self):
        pytest.fail("Oversized bodies must not reach the JSON parser")

    def unexpected_authentication():
        pytest.fail("Oversized bodies must not reach authentication")

    monkeypatch.setattr(Request, "json", unexpected_json)
    app.dependency_overrides[get_verified_user] = unexpected_authentication
    secret = b"sec002-private-credential"
    for method, path in BODY_ROUTES:
        with subtests.test(method=method, path=path):
            response = client.request(
                method,
                path,
                content=secret + b"x" * LIMIT,
                headers={"Content-Type": "application/json", "Origin": "http://localhost:5173"},
            )
            assert_rejected(response)
            assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
            assert secret.decode() not in response.text
            assert secret.decode() not in caplog.text


def test_valid_request_at_the_limit_is_accepted(client, headers):
    response = client.post(
        "/api/tasks",
        content=padded_task(LIMIT),
        headers={**headers, "Content-Type": "application/json"},
    )
    assert response.status_code == 201
    assert response.json()["title"] == "At the boundary"


def test_largest_valid_task_with_escaped_unicode_fits_the_limit(client, headers):
    task = {"title": "🌱" * 200, "description": "🌱" * 5000}
    body = json.dumps(task).encode()
    assert len(body) < LIMIT
    response = client.post(
        "/api/tasks", content=body, headers={**headers, "Content-Type": "application/json"}
    )
    assert response.status_code == 201
    assert {key: response.json()[key] for key in task} == task


@pytest.mark.parametrize("declared_length", [None, b"1", b"invalid"])
@pytest.mark.parametrize("size,allowed", [(LIMIT, True), (LIMIT + 1, False)])
def test_streamed_bodies_count_actual_bytes(declared_length, size, allowed):
    """Exercise buffering directly; the routed limit test checks JSON/auth integration."""
    body = padded_task(size)
    chunks = [body[:16000], b"", body[16000:32000], body[32000:LIMIT], body[LIMIT:]]
    messages = [
        {
            "type": "http.request",
            "body": chunk,
            "more_body": not allowed or index < len(chunks) - 1,
        }
        for index, chunk in enumerate(chunks)
    ]
    # An oversized stream must stop before consuming the remainder.
    tail = (
        {"type": "http.disconnect"} if allowed else AssertionError("Must not read past the limit")
    )
    receive = AsyncMock(side_effect=[*messages, tail])
    send = AsyncMock()
    forwarded = []

    async def consume(scope, receive, send):
        message = await receive()
        assert message["more_body"] is False
        forwarded.append(message["body"])
        assert await receive() == {"type": "http.disconnect"}

    inner = AsyncMock(side_effect=consume)
    scope = {"type": "http", "headers": []}
    if declared_length is not None:
        scope["headers"].append((b"content-length", declared_length))
    asyncio.run(RequestBodyLimitMiddleware(inner)(scope, receive, send))
    if not allowed:
        assert receive.await_count == len(chunks)
        inner.assert_not_awaited()
        response = send.call_args_list[0].args[0]
        assert response["status"] == 413
        assert (b"cache-control", b"no-store") in response["headers"]
    else:
        assert receive.await_count == len(chunks) + 1
        inner.assert_awaited_once()
        assert forwarded == [body]


def test_declared_oversize_is_rejected_without_reading_any_body():
    inner = AsyncMock()
    receive = AsyncMock(side_effect=AssertionError("Must reject before reading"))
    send = AsyncMock()
    scope = {"type": "http", "headers": [(b"content-length", str(LIMIT + 1).encode())]}
    asyncio.run(RequestBodyLimitMiddleware(inner)(scope, receive, send))
    inner.assert_not_awaited()
    receive.assert_not_awaited()
    assert send.call_args_list[0].args[0]["status"] == 413


def test_disconnected_upload_does_not_start_application_work():
    inner = AsyncMock()
    receive = AsyncMock(
        side_effect=[
            {"type": "http.request", "body": b"partial", "more_body": True},
            {"type": "http.disconnect"},
        ]
    )
    send = AsyncMock()
    asyncio.run(RequestBodyLimitMiddleware(inner)({"type": "http", "headers": []}, receive, send))
    inner.assert_not_awaited()
    send.assert_not_awaited()


def test_stalled_partial_upload_times_out_before_routing(monkeypatch):
    monkeypatch.setattr("kansodo.api.middleware.BODY_TIMEOUT_SECONDS", 0.01)
    inner = AsyncMock()
    send = AsyncMock()
    started = False

    async def receive():
        nonlocal started
        if not started:
            started = True
            return {"type": "http.request", "body": b"private draft", "more_body": True}
        await asyncio.Event().wait()

    async def upload():
        async with asyncio.timeout(1):
            await RequestBodyLimitMiddleware(inner)({"type": "http", "headers": []}, receive, send)

    asyncio.run(upload())
    inner.assert_not_awaited()
    start, body = [call.args[0] for call in send.await_args_list]
    assert start["status"] == 408
    assert (b"cache-control", b"no-store") in start["headers"]
    assert b"private draft" not in body["body"]
