import asyncio
import logging
from time import perf_counter

from fastapi.responses import JSONResponse
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MAX_REQUEST_BODY_BYTES = 64 * 1024
BODY_TIMEOUT_SECONDS = 15
access_log = logging.getLogger("uvicorn")


class NoStoreMiddleware:
    """Apply the private API's cache policy to successful and rejected responses."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = perf_counter()

        async def send_no_store(message: Message) -> None:
            if message["type"] == "http.response.start":
                # Uvicorn's default access log includes raw searches, session IDs
                # and reminder receipts. Use the matched route template instead.
                path = getattr(scope.get("route"), "path", "<unmatched>")
                if message["status"] != 200 or path not in {"/api/health", "/health"}:
                    access_log.info(
                        "%s %s%s %d time_to_headers_ms=%.1f",
                        scope["method"],
                        scope.get("root_path", ""),
                        path,
                        message["status"],
                        (perf_counter() - started) * 1000,
                    )
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "no-store"
                # Explicit 204 and error responses bypass FastAPI's response dependency.
                headers.update(scope.get("state", {}).get("developer_headers", {}))
            await send(message)

        await self.app(scope, receive, send_no_store)


class RequestBodyLimitMiddleware:
    """Bound incoming bodies before routing, authentication, or JSON parsing."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def reject() -> None:
            response = JSONResponse(
                status_code=413,
                content={"detail": "Your request is too large. Reduce it to 64 KiB or less."},
                headers={"Cache-Control": "no-store"},
            )
            await response(scope, receive, send)

        content_length = Headers(scope=scope).get("content-length")
        if content_length is not None:
            try:
                declared_size = int(content_length)
            except ValueError:
                # The HTTP server validates framing. Always enforce actual bytes
                # as well, so a missing or inaccurate header cannot bypass this.
                declared_size = 0
            if declared_size > MAX_REQUEST_BODY_BYTES:
                await reject()
                return

        # Buffer at most the limit, independent of the number of ASGI chunks.
        # Check before appending so an oversized chunk is never copied here.
        body = bytearray()
        # One deadline for the entire upload, independent of chunk frequency.
        try:
            async with asyncio.timeout(BODY_TIMEOUT_SECONDS):
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    chunk = message.get("body", b"")
                    if len(body) + len(chunk) > MAX_REQUEST_BODY_BYTES:
                        body = None
                        break
                    body.extend(chunk)
                    if not message.get("more_body", False):
                        break
        except TimeoutError:
            response = JSONResponse(
                status_code=408,
                content={"detail": "The request body took too long to arrive."},
                headers={"Cache-Control": "no-store"},
            )
            await response(scope, receive, send)
            return
        if body is None:
            await reject()
            return

        buffered_body = bytes(body)
        del body
        delivered = False

        async def receive_buffered() -> Message:
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": buffered_body, "more_body": False}
            return await receive()

        await self.app(scope, receive_buffered, send)
