from collections.abc import Iterator
from datetime import date, datetime, time
from typing import Annotated
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, selectinload

from kansodo.account_service import AccountService
from kansodo.api.auth import CurrentUser, bearer, get_current_user, get_profile_user
from kansodo.api.scheduling import skip_current
from kansodo.api.undo import active_undo, versions
from kansodo.db.accounts import blocked, lock_owner
from kansodo.db.models import (
    AccountPreferences,
    PersonalToken,
    Tag,
    Todo,
    Workspace,
)
from kansodo.recurrence import resume_date
from kansodo.reminders import local_instant, reconcile
from kansodo.schemas import Recurrence


def get_session(request: Request) -> Iterator[Session]:
    with request.app.state.session_factory() as session:
        yield session


# Responses are materialized before sending. Release the pool slot before slow downloads.
SessionDep = Annotated[Session, Depends(get_session, scope="function")]
UserDep = Annotated[CurrentUser, Depends(get_current_user)]
# Only for endpoints whose Keycloak operation itself enforces the live session.
ProfileUserDep = Annotated[CurrentUser, Depends(get_profile_user)]
CredentialsDep = Annotated[HTTPAuthorizationCredentials, Depends(bearer)]


def lock_account(session: Session, user: CurrentUser) -> None:
    # Serialize mutations with deletion, including requests authenticated just before it.
    lock_owner(session, user.id)
    if blocked(session, user.id):
        raise HTTPException(401, "This account is unavailable.")


def owned_count(
    session: Session, user: CurrentUser, model: type[Tag | Workspace | Todo | PersonalToken]
) -> int:
    # Account quotas include resources outside a personal token's workspace scope.
    return session.scalar(select(func.count()).select_from(model).where(model.owner_id == user.id))


def ensure_unique_name(
    session: Session,
    user: CurrentUser,
    model: type[Tag] | type[Workspace],
    name: str,
    excluding: UUID | None = None,
) -> None:
    query = select(model.id).where(
        model.owner_id == user.id, func.lower(model.name) == func.lower(name)
    )
    if excluding is not None:
        query = query.where(model.id != excluding)
    if session.scalar(query):
        if model is Tag:
            raise HTTPException(409, "You already have a tag with this name.")
        raise HTTPException(409, "You already have a workspace with that name.")


def visible_workspaces(user: CurrentUser):
    query = select(Workspace).where(Workspace.owner_id == user.id)
    if user.workspace_ids is not None:
        query = query.where(Workspace.id.in_(user.workspace_ids))
    return query.order_by(Workspace.is_default.desc(), Workspace.created_at, Workspace.id)


def find_workspace(
    session: Session, user: CurrentUser, workspace_id: UUID | None = None
) -> Workspace:
    query = visible_workspaces(user)
    if workspace_id is not None:
        query = query.where(Workspace.id == workspace_id)
    elif user.workspace_ids is None:
        query = query.where(Workspace.is_default.is_(True))

    workspace = session.scalar(query.limit(1))
    if workspace is not None:
        return workspace
    # Only unrestricted requests for the default workspace can create it.
    if workspace_id is not None or user.workspace_ids is not None:
        raise HTTPException(404, "We couldn’t find your workspace.")

    # First visits can race with one another and with account deletion.
    lock_account(session, user)
    workspace = session.scalar(query)
    if workspace is None:
        workspace = Workspace(
            owner_id=user.id, name="Personal", color="terracotta", icon="home", is_default=True
        )
        session.add(workspace)
        session.flush()
    return workspace


def find_todo(
    session: Session,
    todo_id: UUID,
    user: CurrentUser,
    workspace_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
    *,
    editing: bool = True,
    require_current: bool = False,
) -> Todo:
    query = (
        select(Todo)
        .options(selectinload(Todo.tag_links))
        .where(Todo.id == todo_id, Todo.owner_id == user.id)
    )
    if workspace_id is not None:
        query = query.where(Todo.workspace_id == workspace_id)
    if user.workspace_ids is not None:
        # Edits require access to both the current workspace and any successor.
        query = query.where(
            allowed_series(user) if editing else Todo.workspace_id.in_(user.workspace_ids)
        )
    todo = session.scalar(query)
    if todo is None:
        raise HTTPException(status_code=404, detail="We couldn’t find your task.")
    if expected_updated_at is None and not require_current:
        return todo
    # A skip reuses the row ID. After midnight the previous occurrence can
    # already be obsolete even if no read has advanced its version yet.
    if expected_updated_at is not None and todo.updated_at != expected_updated_at:
        raise HTTPException(409, "This task has changed. Refresh your tasks and try again.")
    if not todo.completed and todo.recurrence and todo.recurrence.get("overdue") == "auto_skip":
        today = local_today(session, user)
        due = todo.due_date
        if todo.paused:
            if not todo.resume_on or todo.resume_on > today:
                return todo
            # A timed break can end several days before the first request.
            due = resumed_due(todo, todo.resume_on)
        if due < today:
            raise HTTPException(409, "This occurrence has changed. Refresh your tasks.")
    return todo


def get_account_service(request: Request) -> AccountService:
    return request.app.state.account_service


AccountServiceDep = Annotated[AccountService, Depends(get_account_service)]


def account_timezone(session: Session, owner_id: str) -> str:
    preferences = session.get(AccountPreferences, owner_id)
    return preferences.timezone if preferences else "UTC"


def local_today(session: Session, user: CurrentUser, zone: ZoneInfo | None = None) -> date:
    return datetime.now(zone or ZoneInfo(account_timezone(session, user.id))).date()


def resumed_due(todo: Todo, on: date) -> date:
    due = resume_date(
        Recurrence.model_validate(todo.recurrence),
        todo.scheduled_date,
        todo.due_date,
        todo.anchor_day,
        on,
    )
    if due is None:
        raise HTTPException(
            422,
            "No occurrence falls within the series end date. Choose an earlier date or stop repeating.",
        )
    return due


def resume(todo: Todo, on: date) -> None:
    due = resumed_due(todo, on)
    if due != todo.due_date:
        todo.due_date = todo.scheduled_date = due
    todo.missed_through = on
    todo.paused = False
    todo.resume_on = None


def allowed_series(user: CurrentUser):
    # A one-off workspace change can hide a successor in another workspace.
    if user.workspace_ids is None:
        return True
    future = Todo.future_values["workspace_id"].as_string()
    return and_(
        Todo.workspace_id.in_(user.workspace_ids),
        or_(future.is_(None), future.in_([str(key) for key in user.workspace_ids])),
    )


def _due_schedules(user: CurrentUser, today: date):
    return (
        select(Todo)
        .options(selectinload(Todo.tag_links))
        .where(
            Todo.owner_id == user.id,
            allowed_series(user),
            Todo.completed.is_(False),
            Todo.series_id.is_not(None),
            or_(
                and_(Todo.paused.is_(True), Todo.resume_on <= today),
                and_(
                    Todo.paused.is_(False),
                    Todo.due_date < today,
                    Todo.recurrence["overdue"].as_string() == "auto_skip",
                ),
            ),
        )
    )


def account_calendar(session: Session, user: CurrentUser) -> tuple[date, ZoneInfo]:
    zone = ZoneInfo(account_timezone(session, user.id))
    return local_today(session, user, zone), zone


def sync_schedules(session: Session, user: CurrentUser) -> tuple[date, str]:
    """Reconcile timed breaks and automatic skips using the owner's local date."""
    today, zone = account_calendar(session, user)
    due = _due_schedules(user, today)
    if session.scalar(due.with_only_columns(Todo.id).limit(1)) is None:
        return today, zone.key
    lock_account(session, user)
    # A preference write may have changed the local date while we waited.
    today, zone = account_calendar(session, user)
    # A list refresh can immediately advance a backdated creation or edit.
    # Carry its undo forward only if no other write has changed the row.
    undo = active_undo(session, user.id)
    changed = []
    midnight = local_instant(today, time.min, zone)
    catch_up = []
    for todo in session.scalars(_due_schedules(user, today)):
        if todo.reminder is not None or (todo.future_values or {}).get("reminder") is not None:
            if todo.updated_at < midnight:
                catch_up.append(todo.id)
            else:
                changed.append(todo.id)
        if todo.paused:
            resume(todo, todo.resume_on)
            session.flush()
        if todo.due_date < today and todo.recurrence.get("overdue") == "auto_skip":
            # Backdated starts spend their count but never manufacture activity
            # for intervening dates before the series existed.
            created = todo.created_at.astimezone(zone).date()
            # An existing task can acquire a new schedule much later.
            start = max(created, todo.missed_through or created)
            key = str(todo.id)
            track_undo = (
                undo is not None
                and key in undo.expected
                and versions(session, user.id, [todo.id])[key] == undo.expected[key]
            )
            skip_current(session, todo, min(today, start), until=today)
            if track_undo:
                undo.expected = {
                    **undo.expected,
                    key: versions(session, user.id, [todo.id]).get(key),
                }
    if catch_up:
        reconcile(session, user.id, catch_up, activated_at=midnight)
    if changed:
        reconcile(session, user.id, changed)
    session.commit()
    return today, zone.key
