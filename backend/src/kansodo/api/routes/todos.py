from datetime import date, datetime
from itertools import islice
from typing import Annotated
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Response, status
from sqlalchemy import delete, func, select

from kansodo.api.dependencies import (
    SessionDep,
    UserDep,
    account_calendar,
    find_todo,
    find_workspace,
    local_today,
    lock_account,
    owned_count,
    resume,
    resumed_due,
    sync_schedules,
)
from kansodo.api.recurring_activity import record_misses
from kansodo.api.routes.tags import validate_tags
from kansodo.api.scheduling import following_values, skip_current
from kansodo.api.undo import capture_undo, restore_task, save_undo
from kansodo.db.models import AccountPreferences, ReminderDelivery, Todo, utc_now
from kansodo.db.todo_queries import (
    final_occurrence,
    select_todos,
    task_count,
    todo_rows,
    todo_summary,
)
from kansodo.recurrence import following_dates
from kansodo.reminders import reconcile, reminder_at, validate_reminder
from kansodo.schemas import (
    PauseRequest,
    Recurrence,
    RecurrencePreview,
    SchedulePreview,
    TodoCreate,
    TodoDetail,
    TodoListItem,
    TodoListQuery,
    TodoPage,
    TodoRead,
    TodoSummary,
    TodoUpdate,
)

router = APIRouter(prefix="/api/todos", tags=["todos"])
TASK_QUOTA = 10_000


def with_defaults(session, user, rule: Recurrence | None, previous: dict | None = None):
    if not rule or rule.mode != "fixed" or "overdue" in rule.model_fields_set:
        return rule
    # An existing series keeps its policy even if the account default has changed.
    if previous:
        return rule.model_copy(update={"overdue": previous.get("overdue", "skip")})
    preferences = session.get(AccountPreferences, user.id)
    if preferences:
        return rule.model_copy(update={"overdue": preferences.default_overdue})
    return rule


def check_end_date(rule: Recurrence, scheduled: date):
    if rule.until and rule.until < scheduled:
        raise HTTPException(422, "The series cannot end before its first due date.")


@router.post("/preview")
def preview(payload: RecurrencePreview, session: SessionDep, user: UserDep) -> list[date]:
    rule = with_defaults(session, user, payload.recurrence)
    scheduled = payload.scheduled_date
    check_end_date(rule, scheduled)
    today = max(local_today(session, user), scheduled)
    dates = following_dates(
        rule,
        scheduled,
        payload.anchor_day,
        today,
        window_start=today if rule.overdue == "auto_skip" else None,
    )
    return list(islice(dates, 3))


@router.post("/schedule")
def schedule(payload: SchedulePreview, session: SessionDep, user: UserDep):
    """Preview the open occurrence and successors without changing the series."""
    rule = with_defaults(session, user, payload.recurrence)
    check_end_date(rule, payload.scheduled_date)
    today = local_today(session, user)
    expired = rule.overdue == "auto_skip" and payload.due_date < today
    dates = [] if expired else [payload.due_date]
    following = following_dates(
        rule,
        payload.scheduled_date,
        payload.anchor_day,
        max(today, payload.due_date),
        window_start=today if expired else None,
    )
    # Count-limited rules have at most 9,999 dates. For open-ended schedules
    # look ahead one extra date so the last visible date isn't flagged as final.
    dates.extend(islice(following, rule.remaining or 11))
    final = dates[-1] if dates and (rule.remaining or len(dates) <= 10) else None
    return {
        "dates": dates[:10],
        "final": final,
        "remaining": len(dates) if rule.remaining else None,
    }


@router.get("/counts", response_model=TodoSummary)
def sidebar_counts(session: SessionDep, user: UserDep, workspace_id: UUID, today: date):
    """Refresh sidebar badges without fetching task rows."""
    _, zone = sync_schedules(session, user)
    workspace = find_workspace(session, user, workspace_id)
    summary, _ = todo_summary(session, user.id, workspace.id, today, zone, utc_now())
    session.commit()
    return summary


@router.get("", response_model=TodoPage)
def list_todos(
    session: SessionDep,
    user: UserDep,
    options: Annotated[TodoListQuery, Query()],
):
    account_today, zone = sync_schedules(session, user)
    today = options.today or account_today
    workspace = find_workspace(session, user, options.workspace_id)
    now = utc_now()
    summary, conditions = todo_summary(session, user.id, workspace.id, today, zone, now)
    statement = select_todos(
        session, user.id, workspace.id, today=today, options=options, conditions=conditions
    )
    if options.filtered:
        total = task_count(session, statement)
    else:
        # The sidebar already counts every unsearched view.
        total = getattr(summary.counts, options.view_key)
    page, page_size = options.page, options.page_size
    offset = (page - 1) * page_size
    rows = ()
    if offset < total:
        snoozed_until = (
            select(ReminderDelivery.scheduled_at)
            .where(
                ReminderDelivery.owner_id == user.id,
                ReminderDelivery.todo_id == Todo.id,
                ReminderDelivery.occurrence == func.coalesce(Todo.scheduled_date, Todo.due_date),
                ReminderDelivery.next_attempt.is_not(None),
                ReminderDelivery.sent_at.is_not(None),
                ReminderDelivery.scheduled_at > now,
            )
            .scalar_subquery()
        )
        rows = todo_rows(
            session,
            statement.offset(offset).limit(page_size),
            snoozed_until.label("snoozed_until"),
            (Todo.due_time.is_not(None) & conditions["overdue"]).label("overdue"),
        )
    items = []
    for row in rows:
        item = TodoListItem.model_validate(row)
        if item.snoozed_until:
            remaining = (item.snoozed_until - now).total_seconds()
            if summary.refresh_after is None or remaining < summary.refresh_after:
                summary.refresh_after = remaining
        if not item.completed and not item.paused and item.reminder is not None:
            item.reminder_at = reminder_at(
                item.due_date, item.due_time, row["reminder"], ZoneInfo(zone)
            )
        if not item.completed and item.recurrence and item.recurrence.until:
            item.final_occurrence = final_occurrence(
                item.recurrence, item.scheduled_date, item.anchor_day, today
            )
        items.append(item)
    session.commit()
    return {
        "items": items,
        "refresh_after": summary.refresh_after,
        "total": total,
        "page": page,
        "page_size": page_size,
        "counts": summary.counts,
    }


def check_quota(session, user):
    if owned_count(session, user, Todo) >= TASK_QUOTA:
        raise HTTPException(
            status_code=409,
            detail=f"Your account has reached the {TASK_QUOTA:,}-task limit. Delete a task to add another.",
        )


def set_schedule(todo: Todo, rule: Recurrence | None, *, preserve_anchor=False):
    if rule is None:
        todo.paused = False
        todo.resume_on = None
        todo.series_id = None
        todo.recurrence = None
        todo.scheduled_date = None
        todo.anchor_day = None
        todo.future_values = None
        return
    if todo.completed or not todo.due_date:
        raise HTTPException(422, "Choose a due date for an active repeating task.")
    check_end_date(rule, todo.scheduled_date if preserve_anchor else todo.due_date)
    todo.series_id = todo.series_id or uuid4()
    if not preserve_anchor:
        todo.scheduled_date = todo.due_date
        todo.anchor_day = todo.due_date.day
    todo.recurrence = rule.model_dump(mode="json")


def commit_task(
    session,
    todo: Todo,
    undo,
    successor: Todo | None = None,
    *,
    had_reminder=False,
    schedule_changed=True,
):
    """Commit task state, undo and any delivery changes together."""
    save_undo(session, undo, todo, successor)
    if schedule_changed and (
        had_reminder or todo.reminder is not None or (successor and successor.reminder is not None)
    ):
        session.flush()  # Assign IDs to new tasks and successors.
        reconcile(session, todo.owner_id, [todo.id, successor.id] if successor else [todo.id])
    session.commit()


@router.post("", response_model=TodoRead, status_code=status.HTTP_201_CREATED)
def create_todo(
    payload: TodoCreate, session: SessionDep, user: UserDep, undo_id: UUID | None = None
):
    lock_account(session, user)
    check_quota(session, user)
    workspace = find_workspace(session, user, payload.workspace_id)
    validate_tags(session, user, payload.tag_ids)
    todo = Todo(
        **payload.model_dump(exclude={"workspace_id", "recurrence"}),
        owner_id=user.id,
        workspace_id=workspace.id,
    )
    if todo.due_date and "reminder" not in payload.model_fields_set:
        prefs = session.get(AccountPreferences, user.id)
        if prefs:
            todo.reminder = (
                prefs.default_timed_reminder if todo.due_time else prefs.default_all_day_reminder
            )
    validate_reminder(todo.due_date, todo.due_time, todo.reminder)
    set_schedule(todo, with_defaults(session, user, payload.recurrence))
    undo = capture_undo(session, todo, undo_id)
    session.add(todo)
    commit_task(session, todo, undo)
    return todo


@router.get("/{todo_id}", response_model=TodoDetail)
def read_todo(
    todo_id: UUID,
    session: SessionDep,
    user: UserDep,
    workspace_id: UUID | None = None,
    snooze_receipt: Annotated[UUID | None, Query(include_in_schema=False)] = None,
):
    _, zone = sync_schedules(session, user)
    todo = find_todo(session, todo_id, user, workspace_id, editing=False)
    detail = TodoDetail.model_validate(todo)
    if snooze_receipt is not None:
        detail.snooze_available = False
    if todo.completed or todo.paused or todo.reminder is None:
        return detail

    # Only the current schedule can identify a pending snooze or a usable email link.
    job = session.scalar(
        select(ReminderDelivery).where(
            ReminderDelivery.owner_id == user.id,
            ReminderDelivery.todo_id == todo.id,
            ReminderDelivery.occurrence == (todo.scheduled_date or todo.due_date),
            ReminderDelivery.original_at
            == reminder_at(todo.due_date, todo.due_time, todo.reminder, ZoneInfo(zone)),
            ReminderDelivery.sent_at.is_not(None),
        )
    )
    if job:
        if job.next_attempt and job.scheduled_at > utc_now():
            detail.snoozed_until = job.scheduled_at
        if snooze_receipt is not None and job.receipt == snooze_receipt and job.status == "sent":
            prefs = session.get(AccountPreferences, user.id)
            detail.snooze_available = not prefs or prefs.email_reminders
    return detail


def _series_value(todo: Todo, key: str):
    """Return a JSON-compatible original value for future occurrences."""
    value = getattr(todo, key)
    if key == "due_time" and value is not None:
        return value.isoformat(timespec="minutes")
    if key == "workspace_id":
        return str(value)
    return value


def _apply_fields(todo: Todo, changes: dict, scope: str) -> None:
    # Keep the original series values across repeated edits to one occurrence.
    future = dict(todo.future_values or {})
    active_series = todo.recurrence and not todo.completed
    for key, value in changes.items():
        if active_series and key != "due_date":
            if scope == "future":
                future.pop(key, None)
            elif key not in future:
                future[key] = _series_value(todo, key)
        setattr(todo, key, value)
    todo.future_values = future or None


def apply_edits(session, user, todo: Todo, payload: TodoUpdate, today: date | None):
    if payload.workspace_id is not None:
        find_workspace(session, user, payload.workspace_id)
    if payload.tag_ids is not None:
        validate_tags(session, user, payload.tag_ids)
        # Tag-only edits also change the row version checked by Undo.
        todo.updated_at = utc_now()
    changes = payload.model_dump(exclude_unset=True, exclude={"scope", "completed", "recurrence"})
    if not changes.get("due_date", todo.due_date):
        if changes.get("due_time") is not None:
            raise HTTPException(422, "Choose a due date for this time.")
        if todo.due_time is not None:
            changes["due_time"] = None
        if changes.get("reminder") is not None:
            raise HTTPException(422, "Choose a due date for this reminder.")
        if todo.reminder is not None:
            changes["reminder"] = None
    # Re-sending a clamped date (e.g. February 28) must keep a January 31 anchor.
    if todo.scheduled_date and changes.get("due_date") == todo.due_date == todo.scheduled_date:
        del changes["due_date"]
    _apply_fields(todo, changes, payload.scope)
    validate_reminder(todo.due_date, todo.due_time, todo.reminder)
    if "recurrence" in payload.model_fields_set:
        rule = with_defaults(session, user, payload.recurrence, todo.recurrence)
        preserve = bool(
            todo.recurrence
            and rule
            and "due_date" not in changes
            and todo.recurrence["frequency"] == rule.frequency
        )
        set_schedule(todo, rule, preserve_anchor=preserve)
        todo.missed_through = today
    elif todo.recurrence and not todo.completed and "due_date" in changes:
        if payload.scope == "future":
            set_schedule(todo, Recurrence.model_validate(todo.recurrence))
            todo.missed_through = today
        elif not todo.due_date:
            raise HTTPException(422, "Stop repeating before clearing the due date.")
    if todo.recurrence and not todo.completed:
        validate_reminder(
            todo.scheduled_date,
            todo.series_time,
            (todo.future_values or {}).get("reminder", todo.reminder),
        )


def _create_successor(session, user, todo: Todo, today: date) -> Todo | None:
    # Release the partial unique index before inserting the successor.
    session.flush()
    values = following_values(todo, today)
    todo.future_values = None
    if not values:
        return None
    check_quota(session, user)
    successor = Todo(owner_id=user.id, generated=True, **values)
    session.add(successor)
    return successor


@router.patch("/{todo_id}", response_model=TodoRead)
def update_todo(
    todo_id: UUID,
    payload: TodoUpdate,
    session: SessionDep,
    user: UserDep,
    workspace_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
    undo_id: UUID | None = None,
):
    lock_account(session, user)
    todo = find_todo(
        session,
        todo_id,
        user,
        workspace_id,
        expected_updated_at,
        require_current=payload.completed is True,
    )
    return save_task_update(session, user, todo, payload, undo_id)


def save_task_update(session, user, todo: Todo, payload: TodoUpdate, undo_id: UUID | None):
    """Apply a version-checked change under the account lock."""
    stopping = "recurrence" in payload.model_fields_set and payload.recurrence is None
    # Delivery reads the latest task and workspace at send time. A metadata edit
    # only affects scheduling if it also resumes a timed break.
    schedule_changed = todo.paused or bool(
        payload.model_fields_set & {"due_date", "due_time", "reminder", "recurrence", "completed"}
    )
    # Use one account date for the entire edit, including a newly added rule.
    today = None
    if (todo.recurrence and not todo.completed) or "recurrence" in payload.model_fields_set:
        today, zone = account_calendar(session, user)
        if todo.paused:
            if todo.resume_on and todo.resume_on <= today:
                resume(todo, todo.resume_on)
            elif not stopping:
                raise HTTPException(409, "Resume the series before editing or completing it.")
        if todo.recurrence and not todo.completed:
            record_misses(session, todo, today, zone)

    completing = payload.completed is True and not todo.completed
    reopening = payload.completed is False and todo.completed
    undoable = completing or reopening or bool(payload.model_fields_set - {"scope", "completed"})
    undo = capture_undo(session, todo, undo_id) if undoable else None
    successor = None
    had_reminder = todo.reminder is not None
    apply_edits(session, user, todo, payload, today)

    if completing:
        todo.completed = True
        if todo.recurrence:
            assert today is not None
            successor = _create_successor(session, user, todo, today)
    elif reopening:
        # Reopening history never forks a second active series.
        set_schedule(todo, None)
        todo.completed = False
    commit_task(
        session, todo, undo, successor, had_reminder=had_reminder, schedule_changed=schedule_changed
    )
    return todo


def current_occurrence(
    session, user, todo_id: UUID, scheduled_date: date, expected_updated_at: datetime | None
) -> Todo:
    lock_account(session, user)
    todo = find_todo(
        session, todo_id, user, expected_updated_at=expected_updated_at, require_current=True
    )
    if (
        todo.completed
        or not todo.recurrence
        or todo.paused
        or todo.scheduled_date != scheduled_date
    ):
        raise HTTPException(409, "This occurrence has changed. Refresh your tasks.")
    return todo


@router.post("/{todo_id}/pause", response_model=TodoRead)
def pause_series(
    todo_id: UUID,
    payload: PauseRequest,
    session: SessionDep,
    user: UserDep,
    undo_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    todo = current_occurrence(session, user, todo_id, payload.scheduled_date, expected_updated_at)
    today, zone = account_calendar(session, user)
    if payload.resume_on:
        if payload.resume_on <= today:
            raise HTTPException(422, "Choose a future resume date.")
        resumed_due(todo, payload.resume_on)
    record_misses(session, todo, today, zone)
    undo = capture_undo(session, todo, undo_id)
    todo.paused = True
    todo.resume_on = payload.resume_on
    commit_task(session, todo, undo)
    return todo


@router.post("/{todo_id}/resume", response_model=TodoRead)
def resume_series(
    todo_id: UUID,
    session: SessionDep,
    user: UserDep,
    undo_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    lock_account(session, user)
    todo = find_todo(session, todo_id, user, expected_updated_at=expected_updated_at)
    if not todo.paused:
        raise HTTPException(409, "This series is no longer paused.")
    today = local_today(session, user)
    undo = capture_undo(session, todo, undo_id)
    resume(todo, min(today, todo.resume_on or today))
    commit_task(session, todo, undo)
    return todo


@router.post("/{todo_id}/skip", status_code=204)
def skip_occurrence(
    todo_id: UUID,
    scheduled_date: date,
    session: SessionDep,
    user: UserDep,
    undo_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    todo = current_occurrence(session, user, todo_id, scheduled_date, expected_updated_at)
    today, zone = account_calendar(session, user)
    record_misses(session, todo, today, zone)
    undo = capture_undo(session, todo, undo_id)
    had_reminder = todo.reminder is not None
    skip_current(session, todo, today)
    commit_task(session, todo, undo, had_reminder=had_reminder)
    return Response(status_code=204)


@router.post("/undo/{undo_id}", status_code=204)
def undo_task(undo_id: UUID, session: SessionDep, user: UserDep):
    lock_account(session, user)
    ids = restore_task(session, user.id, undo_id, lambda: check_quota(session, user))
    reconcile(session, user.id, ids)
    session.commit()
    return Response(status_code=204)


@router.delete("/{todo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_todo(
    todo_id: UUID,
    session: SessionDep,
    user: UserDep,
    workspace_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    lock_account(session, user)
    todo = find_todo(session, todo_id, user, workspace_id, expected_updated_at)
    if todo.recurrence:
        today, zone = account_calendar(session, user)
        record_misses(session, todo, today, zone)
    session.delete(todo)
    # Permanent deletion has no Undo. Include receipts from earlier schedules
    # even if the reminder has since been cleared.
    session.execute(
        delete(ReminderDelivery).where(
            ReminderDelivery.owner_id == user.id, ReminderDelivery.todo_id == todo.id
        )
    )
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
