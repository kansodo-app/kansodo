"""Redacted request history."""

import logging
from datetime import timedelta
from time import perf_counter

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from kansodo.api.auth import CurrentUser
from kansodo.api.dependencies import lock_account
from kansodo.db.models import TokenActivity, TokenUsage

logger = logging.getLogger(__name__)
HISTORY_LIMIT = 100


def record(factory, entry, status, route):
    try:
        with factory() as session:
            # Serialize pruning and account deletion, even after a token was revoked.
            lock_account(session, CurrentUser(entry.owner_id, entry.owner_id))
            entry.status = status
            # Quarter hours preserve local day boundaries in fractional-offset zones.
            at = entry.occurred_at
            bucket = at.replace(minute=at.minute // 15 * 15, second=0, microsecond=0)
            # The account lock serializes these increments. Retain frequencies, not IDs
            # or individual requests, so percentiles can be computed across buckets.
            usage = session.get(TokenUsage, (entry.owner_id, bucket, entry.token_id))
            if usage is None:
                usage = TokenUsage(
                    owner_id=entry.owner_id,
                    bucket=bucket,
                    token_id=entry.token_id,
                    requests=0,
                    failures=0,
                    endpoints={},
                    durations={},
                )
                session.add(usage)
            usage.name = entry.name
            usage.requests += 1
            if status >= 400:
                usage.failures += 1
            endpoint = f"{entry.method} {route}"
            usage.endpoints = {**usage.endpoints, endpoint: usage.endpoints.get(endpoint, 0) + 1}
            if entry.duration_ms is not None:
                ms = str(entry.duration_ms)
                usage.durations = {**usage.durations, ms: usage.durations.get(ms, 0) + 1}
            session.execute(
                delete(TokenUsage).where(
                    TokenUsage.owner_id == entry.owner_id,
                    TokenUsage.bucket < bucket - timedelta(days=31),
                )
            )
            session.add(entry)
            session.flush()
            older = (
                select(TokenActivity.id)
                .where(TokenActivity.owner_id == entry.owner_id)
                .order_by(TokenActivity.id.desc())
                .offset(HISTORY_LIMIT)
            )
            session.execute(
                delete(TokenActivity)
                .where(TokenActivity.id.in_(older))
                .execution_options(synchronize_session=False)
            )
            session.commit()
    except HTTPException:
        # The account was deleted while the request was in flight.
        return
    except SQLAlchemyError:
        logger.warning("Unable to store token activity.")


class TokenActivityMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        started = perf_counter()

        async def capture(message):
            if message["type"] == "http.response.start":
                entry = scope.get("state", {}).pop("token_activity", None)
                if entry is not None:
                    entry.duration_ms = round((perf_counter() - started) * 1000)
                    await run_in_threadpool(
                        record,
                        scope["app"].state.session_factory,
                        entry,
                        message["status"],
                        scope["route"].path,
                    )
            await send(message)

        await self.app(scope, receive, capture)
