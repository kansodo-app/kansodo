import time
from collections.abc import Callable
from math import ceil
from threading import RLock

from fastapi import FastAPI, HTTPException, Request, Response
from limits import RateLimitItem, parse_many
from limits.storage import MemoryStorage
from limits.strategies import FixedWindowRateLimiter

RATE_LIMITS = {
    "developer": "1000/15 minutes",
    "reads": "200/minute",
    "writes": "100/minute",
    "sensitive": "5/minute",
    "exports": "1/minute;5/day",
    "anonymous": "100/minute",
}

SENSITIVE_ROUTES = {
    ("POST", "/api/account/password"),
    ("POST", "/api/account/email"),
    ("DELETE", "/api/account"),
    ("DELETE", "/api/account/sessions"),
    ("DELETE", "/api/account/sessions/{session_id}"),
}


def rate_limit_group(request: Request) -> str:
    if not getattr(request.state, "rate_limit_user_id", None):
        return "anonymous"
    path = request.scope["route"].path
    if getattr(request.state, "personal_token", False):
        return "developer"
    if path == "/api/account/export":
        return "exports"
    if (request.method, path) in SENSITIVE_ROUTES:
        return "sensitive"
    return "reads" if request.method in {"GET", "HEAD"} else "writes"


def configure_rate_limits(app: FastAPI) -> None:
    limiter = FixedWindowRateLimiter(MemoryStorage())
    groups = {group: parse_many(limit) for group, limit in RATE_LIMITS.items()}
    reservation_lock = RLock()

    def headers(limit: RateLimitItem, key: str, group: str) -> dict[str, str]:
        window = limiter.get_window_stats(limit, key, group)
        return {
            "X-RateLimit-Limit": str(limit.amount),
            "X-RateLimit-Remaining": str(window.remaining),
            "X-RateLimit-Reset": str(ceil(window.reset_time)),
            "Retry-After": str(max(0, ceil(window.reset_time - time.time()))),
        }

    def reserve(request: Request, response: Response) -> Callable[[], None]:
        group = rate_limit_group(request)
        user_id = getattr(request.state, "rate_limit_user_id", None)
        address = request.client.host if request.client else "127.0.0.1"
        key = f"user:{user_id}" if user_id else f"ip:{address}"
        limits = groups[group]
        with reservation_lock:
            # Reserve every window together before remote work or any mutation.
            for limit in limits:
                if not limiter.test(limit, key, group):
                    raise HTTPException(
                        429,
                        "Too many requests. Please try again later.",
                        headers=headers(limit, key, group),
                    )
            windows = []
            for limit in limits:
                limiter.hit(limit, key, group)
                storage_key = limit.key_for(key, group)
                windows.append((storage_key, limiter.storage.get_expiry(storage_key)))
            remaining = headers(min(limits), key, group)
            # Public API clients should only back off on a rejected request.
            if group == "developer":
                remaining.pop("Retry-After")
            response.headers.update(remaining)

        def refund() -> None:
            with reservation_lock:
                for storage_key, expiry in windows:
                    # A slow failed identity check must not refund a new window.
                    if limiter.storage.get_expiry(storage_key) == expiry:
                        limiter.storage.decr(storage_key)

        return refund

    # Authentication enforces quotas even when a request never reaches its endpoint.
    # Each application owns its counters; health checks and preflight stay exempt.
    def developer_usage(owner_id: str):
        limit = groups["developer"][0]
        with reservation_lock:
            window = limiter.get_window_stats(limit, f"user:{owner_id}", "developer")
            return {
                "limit": limit.amount,
                "remaining": window.remaining,
                "reset_at": ceil(window.reset_time) if window.remaining < limit.amount else None,
            }

    app.state.developer_usage = developer_usage
    app.state.reserve_rate_limit = reserve
