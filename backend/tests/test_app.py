import asyncio
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from kansodo import main
from kansodo.api.auth import CurrentUser
from kansodo.api.dependencies import get_session, lock_account
from kansodo.config import Settings
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError


def test_application_disposes_engine_when_lifespan_exits_with_an_error(monkeypatch):
    engine = Mock()
    monkeypatch.setattr(main, "make_engine", Mock(return_value=engine))
    app = main.create_app(Settings(_env_file=None))

    async def failing_lifespan():
        async with app.router.lifespan_context(app):
            raise RuntimeError("application failed")

    with pytest.raises(RuntimeError, match="application failed"):
        asyncio.run(failing_lifespan())
    engine.dispose.assert_called_once_with()


def test_public_health_reports_database_availability_without_leaking_errors(client, app):
    healthy = client.get("/api/health")
    assert healthy.status_code == 200
    assert healthy.json() == {"status": "ok"}

    session = Mock()
    session.execute.side_effect = SQLAlchemyError("private connection details")
    app.dependency_overrides[get_session] = lambda: session
    response = client.get("/api/health")
    assert response.status_code == 503
    assert response.json() == {
        "detail": "Kansodo is temporarily unavailable. Please try again later."
    }


def test_account_lock_timeout_rolls_back_and_allows_recovery(
    app, client, headers, owner_id, caplog, short_lock_timeout
):
    with app.state.session_factory() as blocker:
        lock_account(blocker, CurrentUser(owner_id, owner_id))
        assert blocker.scalar(text("SHOW statement_timeout")) == "10s"
        assert blocker.scalar(text("SHOW lock_timeout")) == "5s"
        response = client.post("/api/tasks", headers=headers, json={"title": "private draft"})
        assert response.status_code == 503
        assert response.json() == {
            "detail": "Kansodo is temporarily unavailable. Please try again later."
        }
        assert response.headers["cache-control"] == "no-store"
        assert "POST /api/tasks" in caplog.text
        assert "55P03" in caplog.text
        assert "private draft" not in caplog.text
    assert client.get("/api/tasks", headers=headers).json()["total"] == 0
    assert client.post("/api/tasks", headers=headers, json={"title": "retry"}).status_code == 201


def test_downloads_release_database_connection_before_sending(app, headers, seed_tasks):
    seed_tasks(1)
    pool = app.state.session_factory.kw["bind"].pool
    checked_out = []

    async def observe(scope, receive, send):
        async def send_response(message):
            if message["type"] == "http.response.start":
                checked_out.append(pool.checkedout())
            await send(message)

        await app(scope, receive, send_response)

    with TestClient(observe) as client:
        for path in ("/api/account/export", "/api/analytics"):
            client.get(path, headers=headers).raise_for_status()
    assert checked_out == [0, 0]


def test_access_log_uses_route_templates_without_query_or_path_values(client, caplog):
    caplog.set_level("INFO", logger="uvicorn")
    client.get("/api/health").raise_for_status()
    client.get("/api/tasks?query=private-search")
    client.post("/api/reminders/private-task/private-receipt/snooze")
    client.get("/api/v1/tasks/private-task")
    client.get("/private-path")
    messages = [record.message for record in caplog.records if record.name == "uvicorn"]
    assert any("GET /api/tasks 401" in msg for msg in messages)
    assert any("POST /api/reminders/{task_id}/{receipt}/snooze 401" in msg for msg in messages)
    assert any("GET /api/v1/tasks/{task_id} 401" in msg for msg in messages)
    assert all("private" not in msg and "health" not in msg for msg in messages)
