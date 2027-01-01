import logging
from datetime import UTC, date, datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Path, Response, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.exc import DataError, SQLAlchemyError

from kansodo import deletions
from kansodo.api.dependencies import (
    AccountServiceDep,
    CredentialsDep,
    ProfileUserDep,
    SessionDep,
    UserDep,
    account_calendar,
    find_task,
    find_workspace,
    lock_account,
    owned_count_query,
    sync_schedules,
)
from kansodo.api.routes.tasks import TASK_QUOTA, save_task_update, validate_deadline
from kansodo.api.routes.tokens import TOKEN_QUOTA
from kansodo.db.models import (
    AccountPreferences,
    PersonalToken,
    ReminderDelivery,
    Tag,
    Task,
    Workspace,
    utc_now,
)
from kansodo.db.task_queries import task_rows
from kansodo.deletion_provider import Unconfirmed
from kansodo.reminders import matches, reconcile_account, snooze
from kansodo.schemas import (
    TAG_QUOTA,
    WORKSPACE_QUOTA,
    AccountDelete,
    AccountExport,
    AccountLimits,
    AccountProfile,
    AccountSession,
    AccountUpdate,
    EmailChange,
    InitializePreferences,
    PasswordChange,
    Preferences,
    ResourceUsage,
    TaskUpdate,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["account"])


@router.get("/me")
def me(user: UserDep):
    return {"id": user.id, "username": user.username}


@router.get("/account", response_model=AccountProfile)
def account(
    user: ProfileUserDep,
    credentials: CredentialsDep,
    service: AccountServiceDep,
):
    return service.read(credentials.credentials)


@router.patch("/account", response_model=AccountProfile)
def update_account(
    session: SessionDep,
    payload: AccountUpdate,
    user: ProfileUserDep,
    credentials: CredentialsDep,
    service: AccountServiceDep,
):
    lock_account(session, user)
    return service.update(credentials.credentials, payload)


@router.post("/account/password", status_code=status.HTTP_204_NO_CONTENT)
def change_password(
    session: SessionDep,
    payload: PasswordChange,
    user: UserDep,
    credentials: CredentialsDep,
    service: AccountServiceDep,
):
    lock_account(session, user)
    service.change_password(credentials.credentials, payload)
    return Response(status_code=204)


@router.post("/account/email", response_model=AccountProfile)
def change_email(
    session: SessionDep,
    payload: EmailChange,
    user: UserDep,
    credentials: CredentialsDep,
    service: AccountServiceDep,
):
    lock_account(session, user)
    return service.change_email(credentials.credentials, payload)


@router.get("/account/limits")
def account_limits(session: SessionDep, user: UserDep) -> AccountLimits:
    sync_schedules(session, user)
    # Count the primary workspace even on the first request for a new account.
    find_workspace(session, user)
    # Read all four counters from one snapshot without multiplying rows across tables.
    counts = session.execute(
        select(
            owned_count_query(user, Workspace).label("workspaces"),
            owned_count_query(user, Task).label("tasks"),
            owned_count_query(user, Tag).label("tags"),
            owned_count_query(user, PersonalToken).label("tokens"),
        )
    ).one()
    limits = AccountLimits(
        workspaces=ResourceUsage(used=counts.workspaces, limit=WORKSPACE_QUOTA),
        tasks=ResourceUsage(used=counts.tasks, limit=TASK_QUOTA),
        tags=ResourceUsage(used=counts.tags, limit=TAG_QUOTA),
        tokens=ResourceUsage(used=counts.tokens, limit=TOKEN_QUOTA),
    )
    session.commit()
    return limits


@router.get("/account/preferences", response_model=Preferences)
def preferences(session: SessionDep, user: UserDep):
    return session.get(AccountPreferences, user.id) or Preferences()


def check_timezone(session: SessionDep, zone: str):
    # Python and PostgreSQL can ship different timezone databases.
    try:
        session.scalar(text("SELECT timezone(:zone, now())"), {"zone": zone})
    except DataError as exc:
        if exc.orig.sqlstate != "22023":
            raise
        raise HTTPException(422, "Choose a timezone supported by the server.") from None


@router.post("/account/preferences", response_model=Preferences)
def initialize_preferences(payload: InitializePreferences, session: SessionDep, user: UserDep):
    saved = session.get(AccountPreferences, user.id)
    if saved is not None:
        return saved
    lock_account(session, user)
    saved = session.get(AccountPreferences, user.id)
    if saved is not None:
        return saved

    # Accounts with tasks but no saved preferences already use UTC for deadlines.
    zone = "UTC"
    if session.scalar(select(Task.id).where(Task.owner_id == user.id).limit(1)) is None:
        try:
            detected = Preferences(timezone=payload.timezone)
            with session.begin_nested():
                check_timezone(session, detected.timezone)
            zone = detected.timezone
        except ValidationError, HTTPException:
            # An unsupported browser timezone must not prevent sign-in.
            pass
    saved = AccountPreferences(owner_id=user.id, timezone=zone)
    session.add(saved)
    session.commit()
    return saved


@router.patch("/account/preferences", response_model=Preferences)
def save_preferences(payload: Preferences, session: SessionDep, user: UserDep):
    if "timezone" in payload.model_fields_set:
        check_timezone(session, payload.timezone)
    if "email_reminders" in payload.model_fields_set and payload.email_reminders:
        # Advance any overdue series while delivery is still disabled.
        sync_schedules(session, user)
    lock_account(session, user)
    if "timezone" in payload.model_fields_set:
        for day, clock in session.execute(
            select(Task.due_date, Task.due_time).where(
                Task.owner_id == user.id,
                Task.due_date.in_([date.min, date.max]),
                Task.due_time.is_not(None),
            )
        ):
            validate_deadline(session, user.id, day, clock, payload.timezone)
    if payload.preferred_workspace_id is not None:
        find_workspace(session, user, payload.preferred_workspace_id)
    preferences = session.get(AccountPreferences, user.id)
    if preferences is None:
        preferences = AccountPreferences(owner_id=user.id)
        session.add(preferences)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(preferences, key, value)
    if {"timezone", "email_reminders"} & payload.model_fields_set:
        reconcile_account(session, user.id)
    session.commit()
    return preferences


@router.post("/reminders/{task_id}/{receipt}/snooze", status_code=204)
def snooze_reminder(
    task_id: UUID,
    receipt: UUID,
    session: SessionDep,
    user: UserDep,
    minutes: Literal["10", "30", "60"] = "10",
):
    sync_schedules(session, user)
    lock_account(session, user)
    snooze(session, user.id, task_id, receipt, utc_now(), int(minutes))
    session.commit()
    return Response(status_code=204)


@router.post("/reminders/{task_id}/{delivery_id}/complete", status_code=204)
def complete_from_reminder(
    task_id: UUID,
    delivery_id: UUID,
    expected_updated_at: datetime,
    session: SessionDep,
    user: UserDep,
    undo_id: UUID | None = None,
):
    # A snooze rotates the receipt, but the delivery still identifies this occurrence.
    lock_account(session, user)
    job = session.get(ReminderDelivery, delivery_id)
    if not job or job.owner_id != user.id or job.task_id != task_id or not job.sent_at:
        raise HTTPException(404, "This reminder is no longer available.")
    task = find_task(session, task_id, user, expected_updated_at=expected_updated_at)
    _, zone = account_calendar(session, user)
    if not matches(job, task, zone):
        raise HTTPException(409, "This task has changed or is already complete.")
    save_task_update(session, user, task, TaskUpdate(completed=True), undo_id)
    return Response(status_code=204)


@router.get("/account/sessions", response_model=list[AccountSession])
def sessions(user: ProfileUserDep, credentials: CredentialsDep, service: AccountServiceDep):
    return service.sessions(credentials.credentials)


@router.delete("/account/sessions", status_code=204)
def sign_out_others(
    session: SessionDep, user: UserDep, credentials: CredentialsDep, service: AccountServiceDep
):
    lock_account(session, user)
    service.sign_out_sessions(credentials.credentials)
    return Response(status_code=204)


@router.delete("/account/sessions/{session_id}", status_code=204)
def sign_out_session(
    session: SessionDep,
    session_id: Annotated[str, Path(min_length=1, max_length=255, pattern=r"^[A-Za-z0-9_-]+$")],
    user: UserDep,
    credentials: CredentialsDep,
    service: AccountServiceDep,
):
    lock_account(session, user)
    service.sign_out_sessions(credentials.credentials, session_id)
    return Response(status_code=204)


@router.get("/account/export", response_model=AccountExport)
def export_account(session: SessionDep, user: UserDep, response: Response):
    sync_schedules(session, user)
    # Finish the schedule probe before starting a consistent read across the
    # task cursor and the workspace and tag catalogs.
    session.commit()
    session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
    response.headers["Content-Disposition"] = 'attachment; filename="kansodo-tasks.json"'
    tasks = task_rows(
        session,
        select(Task)
        .where(Task.owner_id == user.id)
        .order_by(Task.created_at, Task.id)
        .execution_options(yield_per=500),
    )
    return {
        "version": 2,
        "exported_at": datetime.now(UTC),
        "workspaces": session.scalars(
            select(Workspace)
            .where(Workspace.owner_id == user.id)
            .order_by(Workspace.created_at, Workspace.id)
        ).all(),
        "tags": session.scalars(
            select(Tag).where(Tag.owner_id == user.id).order_by(Tag.name)
        ).all(),
        "tasks": tasks,
    }


@router.delete("/account", status_code=204)
def delete_account(
    payload: AccountDelete,
    session: SessionDep,
    user: UserDep,
    credentials: CredentialsDep,
    service: AccountServiceDep,
):
    try:
        provider = service.deletion_provider()
    except Unconfirmed:
        raise HTTPException(503, "Account deletion is temporarily unavailable.") from None
    lock_account(session, user)
    operation = uuid4()
    reference = str(operation)
    approved = False
    try:
        deadline = deletions.start(session, user.id, operation)
        decision = provider.authorize(
            operation, user.id, deadline, credentials.credentials, payload
        )
        approved = decision == "approved"
        deletions.decide(session, user.id, operation, decision)
        if decision == "limited":
            raise HTTPException(429, "Too many attempts. Please wait before trying again.")
        if decision == "rejected":
            raise HTTPException(400, "Your current password is incorrect.")
        if deletions.await_cleanup(session, user.id):
            return Response(status_code=204)
    except SQLAlchemyError, Unconfirmed:
        logger.warning("Deletion response unconfirmed operation=%s", reference)
        if not approved:
            return JSONResponse(
                status_code=503,
                content={
                    "reference": reference,
                    "detail": "We couldn't confirm whether deletion was authorized. Do not resubmit.",
                },
            )
    return JSONResponse(status_code=202, content={"reference": reference})
