import os
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import httpx2
import jwt
import pytest
from alembic import command
from alembic.config import Config
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from kansodo.api.auth import CurrentUser
from kansodo.api.dependencies import find_workspace, get_session
from kansodo.api.routes import todos
from kansodo.config import Settings
from kansodo.db.models import Todo
from kansodo.main import create_app
from sqlalchemy import create_engine, event, insert, text
from sqlalchemy.engine import make_url


@pytest.fixture(scope="session")
def test_database_url():
    """Run real migrations in a unique schema, never touching the app's tables."""
    url = make_url(os.getenv("TEST_DATABASE_URL", Settings().database_url)).set(
        drivername="postgresql+psycopg"
    )
    engine = create_engine(url, connect_args={"connect_timeout": 5})
    schema = f"test_{uuid4().hex}"
    try:
        with engine.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    except Exception as exc:
        pytest.fail(
            f"Test PostgreSQL unavailable. Start backend-db or set TEST_DATABASE_URL: {exc}"
        )
    isolated_url = url.update_query_dict({"options": f"-csearch_path={schema}"}).render_as_string(
        hide_password=False
    )
    patch = pytest.MonkeyPatch()
    patch.setenv("KANSODO_DATABASE_URL", isolated_url)
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    try:
        command.upgrade(config, "head")
        yield isolated_url
    finally:
        patch.undo()
        with engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        engine.dispose()


@pytest.fixture(scope="session")
def signing_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture
def settings(test_database_url):
    return Settings(
        _env_file=None,
        database_url=test_database_url,
        keycloak_issuer="http://localhost:8080/realms/kansodo",
        keycloak_audience="kansodo-api",
        keycloak_internal_url="http://localhost:8080",
        deletion_api_secret=uuid4().hex,
        cors_origins=["http://localhost:5173"],
    )


@pytest.fixture
def app(settings, signing_key, monkeypatch):
    app = create_app(settings)
    account_service = app.state.account_service
    account_service.check_session = Mock(return_value=None)
    monkeypatch.setattr(
        app.state.token_verifier.jwks,
        "get_signing_key_from_jwt",
        lambda token: SimpleNamespace(key=signing_key.public_key()),
    )
    with app.state.session_factory() as session:
        engine = session.get_bind()
        # One round trip. Deleting tasks fires triggers, so clear activity afterwards.
        session.execute(
            text("""
            DELETE FROM personal_tokens;
            DELETE FROM token_activity;
            DELETE FROM token_usage;
            DELETE FROM todos;
            DELETE FROM reminder_deliveries;
            DELETE FROM tags;
            DELETE FROM task_undo;
            DELETE FROM task_activity;
            DELETE FROM account_preferences;
            DELETE FROM workspaces;
            DELETE FROM account_deletions;
            DELETE FROM deleted_accounts
        """)
        )
        session.commit()
    try:
        yield app
    finally:
        # Some tests replace the service or bypass the application lifespan.
        account_service.close()
        engine.dispose()


@pytest.fixture
def capture_sql(app):
    """Record only statements executed during the operation under test."""
    with app.state.session_factory() as session:
        engine = session.get_bind()

    @contextmanager
    def capture():
        statements = []

        def record(_conn, _cursor, statement, *_args):
            statements.append(statement.lower())

        event.listen(engine, "before_cursor_execute", record)
        try:
            yield statements
        finally:
            event.remove(engine, "before_cursor_execute", record)

    return capture


@pytest.fixture
def capture_requests():
    """Keep the real account service, replacing only its outbound HTTP transport."""

    def capture(account, *responses):
        upstream = Mock(side_effect=responses)
        account.client.close()
        account.client = httpx2.Client(transport=httpx2.MockTransport(upstream))
        return upstream

    return capture


@pytest.fixture
def today(client, headers):
    # PostgreSQL timestamps activity with its own clock. Keep both clocks well
    # away from local midnight for workflows that must fit in a single day.
    now = datetime.now(UTC)
    zone = "UTC" if 6 <= now.hour < 18 else "Pacific/Tarawa"
    client.patch(
        "/api/account/preferences", headers=headers, json={"timezone": zone}
    ).raise_for_status()
    return now.astimezone(ZoneInfo(zone)).date()


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield client


@pytest.fixture
def owner_id():
    # PostgreSQL advisory locks are database-wide, even across isolated test schemas.
    return str(uuid4())


@pytest.fixture
def token(signing_key, owner_id):
    def make_token(user=owner_id, **overrides):
        now = datetime.now(UTC)
        claims = {
            "sub": user,
            "preferred_username": user,
            "iss": "http://localhost:8080/realms/kansodo",
            "aud": "kansodo-api",
            "iat": now,
            "auth_time": int(now.timestamp()),
            "exp": now + timedelta(minutes=5),
            "typ": "Bearer",
        }
        claims.update(overrides)
        claims = {key: value for key, value in claims.items() if value is not None}
        return jwt.encode(claims, signing_key, algorithm="RS256")

    return make_token


@pytest.fixture
def headers(token):
    return {"Authorization": f"Bearer {token()}"}


@pytest.fixture
def small_task_quota(monkeypatch):
    # The account-wide boundary test exercises the real 10,000-task limit.
    monkeypatch.setattr(todos, "TASK_QUOTA", 3)
    return todos.TASK_QUOTA


@pytest.fixture
def seed_tasks(app, owner_id):
    def seed(count, owner=owner_id, **values):
        with app.state.session_factory() as session:
            workspace = find_workspace(session, CurrentUser(id=owner, username=owner))
            rows = [
                dict(owner_id=owner, workspace_id=workspace.id, title=f"Task {index:04}", **values)
                for index in range(count)
            ]
            # Keep defaults and activity triggers, without loading thousands of ORM objects.
            ids = session.scalars(insert(Todo).returning(Todo.id), rows).all()
            session.commit()
            return [str(task_id) for task_id in ids]

    return seed


@pytest.fixture
def short_lock_timeout(app, monkeypatch):
    # Shorten only API transactions. The blocking session still sees production defaults.
    def session_with_timeout():
        with app.state.session_factory() as session:
            session.execute(text("SET LOCAL lock_timeout = '100ms'"))
            yield session

    monkeypatch.setitem(app.dependency_overrides, get_session, session_with_timeout)


@pytest.fixture
def create_workspace(client, headers):
    def create(name="Work", *, auth=headers, **appearance):
        response = client.post("/api/workspaces", headers=auth, json={"name": name, **appearance})
        assert response.status_code == 201, response.text
        workspace = response.json()
        assert workspace["name"] == name.strip()
        assert workspace["color"] == appearance.get("color", "sage")
        assert workspace["icon"] == appearance.get("icon", "folder")
        return workspace

    return create


@pytest.fixture
def create_tag(client, headers):
    def create(name, color="sage", *, auth=headers):
        response = client.post("/api/tags", headers=auth, json={"name": name, "color": color})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    return create


@pytest.fixture
def deletion_transport(app, monkeypatch):
    """Exercise the real HTTP contract and queue, with a controllable Keycloak peer."""
    import json

    from kansodo import deletions

    def configure(*states, run_worker=False):
        responses = iter(states)

        def respond(request):
            data = json.loads(request.content)
            with app.state.session_factory() as session:
                job = session.get(deletions.AccountDeletion, UUID(data["operation"]))
                assert job and job.owner_id == data["subject"]
            state = next(responses)
            if isinstance(state, Exception):
                raise state
            return httpx2.Response(
                200,
                json={
                    "operation": data["operation"],
                    "subject": data["subject"],
                    "state": state,
                },
            )

        service = app.state.account_service
        upstream = Mock(side_effect=respond)
        service.client.close()
        service.client = httpx2.Client(transport=httpx2.MockTransport(upstream))
        monkeypatch.setattr(deletions, "WAIT_SECONDS", 0)
        if run_worker:
            wait = deletions.await_cleanup

            def complete(session, owner):
                assert deletions.process_one(app.state.session_factory, service.deletion_provider())
                return wait(session, owner)

            monkeypatch.setattr(deletions, "await_cleanup", complete)
        return upstream

    return configure
