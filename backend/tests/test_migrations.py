from pathlib import Path

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from kansodo.db.engine import Base
from kansodo.db.models import AccountDeletion, ReminderDelivery
from sqlalchemy import create_engine, inspect, select


def test_schema_migration_round_trip(test_database_url):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        assert inspect(engine).get_table_names() == ["alembic_version"]
        command.upgrade(config, "head")
        assert set(inspect(engine).get_table_names()) == {
            "alembic_version",
            "personal_tokens",
            "token_activity",
            "token_usage",
            "tasks",
            "tags",
            "task_tags",
            "task_activity",
            "task_undo",
            "reminder_deliveries",
            "account_preferences",
            "account_deletions",
            "deleted_accounts",
            "workspaces",
        }
        with engine.connect() as connection:
            revision = MigrationContext.configure(connection).get_current_revision()
            assert revision == ScriptDirectory.from_config(config).get_current_head()
    finally:
        command.upgrade(config, "head")
        engine.dispose()


def test_downgrade_preserves_pending_deletions(app, owner_id):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    factory = app.state.session_factory
    with factory.begin() as session:
        job = AccountDeletion(owner_id=owner_id, source="self_service", state="authorized")
        session.add(job)
    try:
        with pytest.raises(RuntimeError, match="account deletions are pending"):
            command.downgrade(config, "base")
        with factory() as session:
            assert session.get(AccountDeletion, job.operation_id).state == "authorized"
    finally:
        with factory.begin() as session:
            session.delete(session.get(AccountDeletion, job.operation_id))


def test_repeated_migration_upgrade_preserves_data(client, headers):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    preferences = client.patch(
        "/api/account/preferences",
        headers=headers,
        json={
            "default_view": "today",
            "theme": "system",
            "default_sort": "due",
            "default_priority": "high",
            "timezone": "America/New_York",
            "week_starts_on": "wednesday",
            "date_format": "DD/MM/YYYY",
            "list_density": "compact",
            "show_description_preview": False,
            "hidden_sidebar_views": ["completed", "analytics"],
            "hidden_task_counts": ["today"],
        },
    ).json()
    workspace = client.post(
        "/api/workspaces",
        headers=headers,
        json={"name": "New choices", "color": "teal", "icon": "nature"},
    ).json()
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Keep my work", "workspace_id": workspace["id"]},
    ).json()
    response = client.patch(
        "/api/account/preferences",
        headers=headers,
        json={"preferred_workspace_id": workspace["id"]},
    )
    assert response.status_code == 200
    preferences = {**preferences, "preferred_workspace_id": workspace["id"]}
    assert response.json() == preferences
    for _ in range(2):
        command.upgrade(config, "head")
        assert {**workspace, "open_count": 1} in client.get(
            "/api/workspaces", headers=headers
        ).json()
        assert client.get("/api/account/preferences", headers=headers).json() == preferences
        assert client.get(f"/api/tasks/{task['id']}", headers=headers).json() == task


def test_repeated_upgrade_preserves_pending_reminders_and_privacy(client, headers, app):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    preferences = client.patch(
        "/api/account/preferences", headers=headers, json={"email_workspace": False}
    ).json()
    assert preferences["email_workspace"] is False
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Invoices", "due_date": "2099-01-01", "due_time": "10:00", "reminder": 0},
    ).json()
    with app.state.session_factory() as session:
        delivery = session.scalar(select(ReminderDelivery.id))
    assert delivery is not None
    command.upgrade(config, "head")
    with app.state.session_factory() as session:
        assert session.get(ReminderDelivery, delivery).status == "pending"
    assert client.get("/api/account/preferences", headers=headers).json() == preferences
    assert client.get(f"/api/tasks/{task['id']}", headers=headers).json() == task


def test_migration_matches_models(test_database_url):
    engine = create_engine(test_database_url)
    try:
        with engine.connect() as connection:
            context = MigrationContext.configure(connection, opts={"compare_server_default": True})
            assert compare_metadata(context, Base.metadata) == []
    finally:
        engine.dispose()
