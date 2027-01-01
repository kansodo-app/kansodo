from collections.abc import Iterator
from datetime import date, datetime, time
from typing import Annotated
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException, Request
from fastapi.dependencies.utils import get_flat_params
from fastapi.exceptions import RequestValidationError
from fastapi.params import ParamTypes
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
    Task,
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


def validate_query(request: Request) -> None:
    """Reject unknown keys without echoing any potentially sensitive input."""
    if not request.query_params:
        return
    # Use the same flattened fields as OpenAPI, including dependencies such as
    # analytics scope. Fields expanded from a query model have no explicit in_.
    fields = get_flat_params(request.scope["route"].dependant)
    public = getattr(request.state, "personal_token", False)
    allowed = {
        field.alias
        for field in fields
        if getattr(field.field_info, "in_", ParamTypes.query) == ParamTypes.query
        and (not public or getattr(field.field_info, "include_in_schema", True))
    }
    if request.query_params.keys() - allowed:
        raise RequestValidationError([{"type": "extra_forbidden", "loc": ("query",)}])


# Perform validation after authentication so invalid requests still count against
# the caller's rate limit and token activity, just like other validation errors.
async def checked_user(
    request: Request, user: Annotated[CurrentUser, Depends(get_current_user)]
) -> CurrentUser:
    validate_query(request)
    return user


async def checked_profile_user(
    request: Request, user: Annotated[CurrentUser, Depends(get_profile_user)]
) -> CurrentUser:
    validate_query(request)
    return user


UserDep = Annotated[CurrentUser, Depends(checked_user)]
# Only for endpoints whose Keycloak operation itself enforces the live session.
ProfileUserDep = Annotated[CurrentUser, Depends(checked_profile_user)]
CredentialsDep = Annotated[HTTPAuthorizationCredentials, Depends(bearer)]


def lock_account(session: Session, user: CurrentUser) -> None:
    # Serialize mutations with deletion, including requests authenticated just before it.
    lock_owner(session, user.id)
    if blocked(session, user.id):
        raise HTTPException(401, "This account is unavailable.")


def owned_count_query(user: CurrentUser, model: type[Tag | Workspace | Task | PersonalToken]):
    # Account quotas include resources outside a personal token's workspace scope.
    return select(func.count()).select_from(model).where(model.owner_id == user.id)


def owned_count(
    session: Session, user: CurrentUser, model: type[Tag | Workspace | Task | PersonalToken]
) -> int:
    return session.scalar(owned_count_query(user, model))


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
    return query.order_by(Workspace.is_primary.desc(), Workspace.created_at, Workspace.id)


def find_workspace(
    session: Session, user: CurrentUser, workspace_id: UUID | None = None
) -> Workspace:
    query = visible_workspaces(user)
    if workspace_id is not None:
        query = query.where(Workspace.id == workspace_id)
    elif user.workspace_ids is None:
        query = query.where(Workspace.is_primary.is_(True))

    workspace = session.scalar(query.limit(1))
    if workspace is not None:
        return workspace
    # Only unrestricted requests for the primary workspace can create it.
    if workspace_id is not None or user.workspace_ids is not None:
        raise HTTPException(404, "We couldn't find your workspace.")

    # First visits can race with one another and with account deletion.
    lock_account(session, user)
    workspace = session.scalar(query)
    if workspace is None:
        workspace = Workspace(
            owner_id=user.id, name="Personal", color="terracotta", icon="home", is_primary=True
        )
        session.add(workspace)
        session.flush()
    return workspace


def find_task(
    session: Session,
    task_id: UUID,
    user: CurrentUser,
    workspace_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
    *,
    editing: bool = True,
) -> Task:
    query = (
        select(Task)
        .options(selectinload(Task.tag_links))
        .where(Task.id == task_id, Task.owner_id == user.id)
    )
    if workspace_id is not None:
        query = query.where(Task.workspace_id == workspace_id)
    if user.workspace_ids is not None:
        # Edits require access to both the current workspace and any successor.
        query = query.where(
            allowed_series(user) if editing else Task.workspace_id.in_(user.workspace_ids)
        )
    task = session.scalar(query)
    if task is None:
        raise HTTPException(status_code=404, detail="We couldn't find your task.")
    if not editing:
        return task
    # A skip reuses the row ID. After midnight the previous occurrence can
    # already be obsolete even if no read has advanced its version yet.
    if expected_updated_at is not None and task.updated_at != expected_updated_at:
        raise HTTPException(409, "This task has changed. Refresh your tasks and try again.")
    if not task.completed and task.recurrence and task.recurrence.get("overdue") == "auto_skip":
        today = local_today(session, user)
        due = task.due_date
        if task.paused:
            if not task.resume_on or task.resume_on > today:
                return task
            # A timed break can end several days before the first request.
            due = resumed_due(task, task.resume_on)
        if due < today:
            raise HTTPException(409, "This occurrence has changed. Refresh your tasks.")
    return task


def get_account_service(request: Request) -> AccountService:
    return request.app.state.account_service


AccountServiceDep = Annotated[AccountService, Depends(get_account_service)]


def account_timezone(session: Session, owner_id: str) -> str:
    zone = session.scalar(
        select(AccountPreferences.timezone).where(AccountPreferences.owner_id == owner_id)
    )
    return zone or "UTC"


def local_today(session: Session, user: CurrentUser, zone: ZoneInfo | None = None) -> date:
    return datetime.now(zone or ZoneInfo(account_timezone(session, user.id))).date()


def resumed_due(task: Task, on: date) -> date:
    due = resume_date(
        Recurrence.model_validate(task.recurrence),
        task.scheduled_date,
        task.due_date,
        task.anchor_day,
        on,
    )
    if due is None:
        raise HTTPException(
            422,
            "No occurrence falls within the series end date. Choose an earlier date or stop repeating.",
        )
    return due


def resume(task: Task, on: date) -> None:
    due = resumed_due(task, on)
    if due != task.due_date:
        task.due_date = task.scheduled_date = due
    task.missed_through = on
    task.paused = False
    task.resume_on = None


def allowed_series(user: CurrentUser):
    # A one-off workspace change can hide a successor in another workspace.
    if user.workspace_ids is None:
        return True
    future = Task.future_values["workspace_id"].as_string()
    return and_(
        Task.workspace_id.in_(user.workspace_ids),
        or_(future.is_(None), future.in_([str(key) for key in user.workspace_ids])),
    )


def _due_schedules(user: CurrentUser, today: date):
    return (
        select(Task)
        .options(selectinload(Task.tag_links))
        .where(
            Task.owner_id == user.id,
            allowed_series(user),
            Task.completed.is_(False),
            Task.series_id.is_not(None),
            or_(
                and_(Task.paused.is_(True), Task.resume_on <= today),
                and_(
                    Task.paused.is_(False),
                    Task.due_date < today,
                    Task.recurrence["overdue"].as_string() == "auto_skip",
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
    if session.scalar(due.with_only_columns(Task.id).limit(1)) is None:
        return today, zone.key
    lock_account(session, user)
    # A preference write may have changed the local date while we waited.
    calendar = sync_locked_schedules(session, user)
    session.commit()
    return calendar


def sync_locked_schedules(session: Session, user: CurrentUser) -> tuple[date, str]:
    """Reconcile schedules under the caller's account lock, leaving its transaction open."""
    today, zone = account_calendar(session, user)
    # A list refresh can immediately advance a backdated creation or edit.
    # Carry its undo forward only if no other write has changed the row.
    undo = active_undo(session, user.id)
    changed = []
    midnight = local_instant(today, time.min, zone)
    catch_up = []
    for task in session.scalars(_due_schedules(user, today)):
        if task.reminder is not None or (task.future_values or {}).get("reminder") is not None:
            if task.updated_at < midnight:
                catch_up.append(task.id)
            else:
                changed.append(task.id)
        if task.paused:
            resume(task, task.resume_on)
            session.flush()
        if task.due_date < today and task.recurrence.get("overdue") == "auto_skip":
            # Backdated starts spend their count but never manufacture activity
            # for intervening dates before the series existed.
            created = task.created_at.astimezone(zone).date()
            # An existing task can acquire a new schedule much later.
            start = max(created, task.missed_through or created)
            key = str(task.id)
            track_undo = (
                undo is not None
                and key in undo.expected
                and versions(session, user.id, [task.id])[key] == undo.expected[key]
            )
            skip_current(session, task, min(today, start), until=today)
            if track_undo:
                undo.expected = {
                    **undo.expected,
                    key: versions(session, user.id, [task.id]).get(key),
                }
    if catch_up:
        reconcile(session, user.id, catch_up, activated_at=midnight)
    if changed:
        reconcile(session, user.id, changed)
    return today, zone.key
