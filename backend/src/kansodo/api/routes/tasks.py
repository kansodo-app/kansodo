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
    find_task,
    find_workspace,
    local_today,
    lock_account,
    owned_count,
    resume,
    resumed_due,
    sync_locked_schedules,
    sync_schedules,
)
from kansodo.api.recurring_activity import record_misses
from kansodo.api.responses import Schedule
from kansodo.api.routes.tags import validate_tags
from kansodo.api.scheduling import following_values, skip_current
from kansodo.api.undo import capture_undo, restore_task, save_undo
from kansodo.db.models import AccountPreferences, ReminderDelivery, Task, utc_now
from kansodo.db.task_queries import (
    final_occurrence,
    select_tasks,
    task_count,
    task_rows,
    task_summary,
)
from kansodo.recurrence import following_dates, limit_to_calendar
from kansodo.reminders import local_instant, reconcile, reminder_at, validate_reminder
from kansodo.schemas import (
    CalendarDate,
    PauseRequest,
    Recurrence,
    RecurrencePreview,
    SchedulePreview,
    TaskCreate,
    TaskDetail,
    TaskListItem,
    TaskListQuery,
    TaskPage,
    TaskRead,
    TaskSummary,
    TaskUpdate,
)

router = APIRouter(prefix="/api/tasks", tags=["tasks"])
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


@router.post("/schedule", response_model=Schedule)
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


@router.get("/counts", response_model=TaskSummary)
def sidebar_counts(session: SessionDep, user: UserDep, workspace_id: UUID, today: CalendarDate):
    """Refresh sidebar badges without fetching task rows."""
    _, zone = sync_schedules(session, user)
    workspace = find_workspace(session, user, workspace_id)
    summary, _ = task_summary(session, user.id, workspace.id, today, zone, utc_now())
    session.commit()
    return summary


@router.get("", response_model=TaskPage)
def list_tasks(
    session: SessionDep,
    user: UserDep,
    options: Annotated[TaskListQuery, Query()],
):
    account_today, zone = sync_schedules(session, user)
    today = options.today or account_today
    workspace = find_workspace(session, user, options.workspace_id)
    now = utc_now()
    summary, conditions = task_summary(session, user.id, workspace.id, today, zone, now)
    statement = select_tasks(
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
                ReminderDelivery.task_id == Task.id,
                ReminderDelivery.occurrence == func.coalesce(Task.scheduled_date, Task.due_date),
                ReminderDelivery.next_attempt.is_not(None),
                ReminderDelivery.sent_at.is_not(None),
                ReminderDelivery.scheduled_at > now,
            )
            .scalar_subquery()
        )
        rows = task_rows(
            session,
            statement.offset(offset).limit(page_size),
            snoozed_until.label("snoozed_until"),
            func.coalesce(conditions["overdue"], False).label("overdue"),
        )
    items = []
    for row in rows:
        item = TaskListItem.model_validate(row)
        if item.snoozed_until:
            remaining = (item.snoozed_until - now).total_seconds()
            if summary.refresh_after is None or remaining < summary.refresh_after:
                summary.refresh_after = remaining
        if not item.completed and not item.paused and item.reminder is not None:
            item.reminder_at = reminder_at(
                item.due_date, item.due_time, row["reminder"], ZoneInfo(zone)
            )
        if not item.completed and item.recurrence:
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
    # Only a full account needs to check whether a final automatic skip frees a slot.
    # Creation, completion and undo all hold the account lock here.
    if owned_count(session, user, Task) < TASK_QUOTA:
        return
    sync_locked_schedules(session, user)
    if owned_count(session, user, Task) >= TASK_QUOTA:
        raise HTTPException(
            status_code=409,
            detail=f"Your account has reached the {TASK_QUOTA:,}-task limit. Delete a task to add another.",
        )


def set_schedule(task: Task, rule: Recurrence | None, *, preserve_anchor=False):
    if rule is None:
        task.paused = False
        task.resume_on = None
        task.series_id = None
        task.recurrence = None
        task.scheduled_date = None
        task.anchor_day = None
        task.future_values = None
        return
    if task.completed or not task.due_date:
        raise HTTPException(422, "Choose a due date for an active repeating task.")
    check_end_date(rule, task.scheduled_date if preserve_anchor else task.due_date)
    task.series_id = task.series_id or uuid4()
    if not preserve_anchor:
        task.scheduled_date = task.due_date
        task.anchor_day = task.due_date.day
    rule = limit_to_calendar(rule, task.scheduled_date, task.anchor_day)
    task.recurrence = rule.model_dump(mode="json")


def validate_deadline(session, owner, day, clock, zone=None):
    if clock is None or day not in (date.min, date.max):
        return
    if zone is None:
        prefs = session.get(AccountPreferences, owner)
        zone = prefs.timezone if prefs else "UTC"
    try:
        local_instant(day, clock, ZoneInfo(zone))
    except OverflowError:
        raise HTTPException(422, "Choose a deadline within the supported UTC date range.") from None


def commit_task(
    session,
    task: Task,
    undo,
    successor: Task | None = None,
    *,
    had_reminder=False,
    schedule_changed=True,
    require_delivery=False,
):
    """Commit task state, undo and any delivery changes together."""
    save_undo(session, undo, task, successor)
    if schedule_changed and (
        had_reminder or task.reminder is not None or (successor and successor.reminder is not None)
    ):
        session.flush()  # Assign IDs to new tasks and successors.
        reconcile(
            session,
            task.owner_id,
            [task.id, successor.id] if successor else [task.id],
            require_delivery=task.id if require_delivery else None,
        )
    session.commit()


@router.post("", response_model=TaskRead, status_code=status.HTTP_201_CREATED)
def create_task(
    payload: TaskCreate, session: SessionDep, user: UserDep, undo_id: UUID | None = None
):
    lock_account(session, user)
    check_quota(session, user)
    workspace = find_workspace(session, user, payload.workspace_id)
    validate_tags(session, user, payload.tag_ids)
    task = Task(
        **payload.model_dump(exclude={"workspace_id", "recurrence"}),
        owner_id=user.id,
        workspace_id=workspace.id,
    )
    use_default_priority = "priority" not in payload.model_fields_set
    use_default_reminder = task.due_date is not None and "reminder" not in payload.model_fields_set
    if use_default_priority or use_default_reminder:
        prefs = session.get(AccountPreferences, user.id)
        if prefs and use_default_priority:
            task.priority = prefs.default_priority
        if prefs and use_default_reminder:
            task.reminder = (
                prefs.default_timed_reminder if task.due_time else prefs.default_all_day_reminder
            )
    validate_deadline(session, user.id, task.due_date, task.due_time)
    validate_reminder(task.due_date, task.due_time, task.reminder)
    set_schedule(task, with_defaults(session, user, payload.recurrence))
    undo = capture_undo(session, task, undo_id)
    session.add(task)
    commit_task(session, task, undo, require_delivery=task.reminder is not None)
    return task


@router.get("/{task_id}", response_model=TaskDetail)
def read_task(
    task_id: UUID,
    session: SessionDep,
    user: UserDep,
    workspace_id: UUID | None = None,
    snooze_receipt: Annotated[UUID | None, Query(include_in_schema=False)] = None,
):
    _, zone = sync_schedules(session, user)
    task = find_task(session, task_id, user, workspace_id, editing=False)
    detail = TaskDetail.model_validate(task)
    if snooze_receipt is not None:
        detail.snooze_available = False
    if task.completed or task.paused or task.reminder is None:
        return detail

    # Only the current schedule can identify a pending snooze or a usable email link.
    job = session.scalar(
        select(ReminderDelivery).where(
            ReminderDelivery.owner_id == user.id,
            ReminderDelivery.task_id == task.id,
            ReminderDelivery.occurrence == (task.scheduled_date or task.due_date),
            ReminderDelivery.original_at
            == reminder_at(task.due_date, task.due_time, task.reminder, ZoneInfo(zone)),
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


def _series_value(task: Task, key: str):
    """Return a JSON-compatible original value for future occurrences."""
    value = getattr(task, key)
    if key == "due_time" and value is not None:
        return value.isoformat(timespec="minutes")
    if key == "workspace_id":
        return str(value)
    return value


def _apply_fields(task: Task, changes: dict, scope: str) -> None:
    # Keep the original series values across repeated edits to one occurrence.
    future = dict(task.future_values or {})
    open_series = task.recurrence and not task.completed
    for key, value in changes.items():
        if open_series and key != "due_date":
            if scope == "future":
                future.pop(key, None)
            elif key not in future:
                future[key] = _series_value(task, key)
        setattr(task, key, value)
    task.future_values = future or None


def apply_edits(session, user, task: Task, payload: TaskUpdate, today: date | None):
    if payload.workspace_id is not None:
        find_workspace(session, user, payload.workspace_id)
    if payload.tag_ids is not None:
        validate_tags(session, user, payload.tag_ids)
        # Tag-only edits also change the row version checked by Undo.
        task.updated_at = utc_now()
    changes = payload.model_dump(exclude_unset=True, exclude={"scope", "completed", "recurrence"})
    if not changes.get("due_date", task.due_date):
        if changes.get("due_time") is not None:
            raise HTTPException(422, "Choose a due date for this time.")
        if task.due_time is not None:
            changes["due_time"] = None
        if changes.get("reminder") is not None:
            raise HTTPException(422, "Choose a due date for this reminder.")
        if task.reminder is not None:
            changes["reminder"] = None
    # Re-sending a clamped date (e.g. February 28) must keep a January 31 anchor.
    if task.scheduled_date and changes.get("due_date") == task.due_date == task.scheduled_date:
        del changes["due_date"]
    _apply_fields(task, changes, payload.scope)
    validate_deadline(session, user.id, task.due_date, task.due_time)
    validate_reminder(task.due_date, task.due_time, task.reminder)
    if "recurrence" in payload.model_fields_set:
        rule = with_defaults(session, user, payload.recurrence, task.recurrence)
        preserve = bool(
            task.recurrence
            and rule
            and "due_date" not in changes
            and task.recurrence["frequency"] == rule.frequency
        )
        set_schedule(task, rule, preserve_anchor=preserve)
        task.missed_through = today
    elif task.recurrence and not task.completed and "due_date" in changes:
        if payload.scope == "future":
            set_schedule(task, Recurrence.model_validate(task.recurrence))
            task.missed_through = today
        elif not task.due_date:
            raise HTTPException(422, "Stop repeating before clearing the due date.")
    if task.recurrence and not task.completed:
        validate_reminder(
            task.scheduled_date,
            task.series_time,
            (task.future_values or {}).get("reminder", task.reminder),
        )


def _create_successor(session, user, task: Task, today: date) -> Task | None:
    # Release the partial unique index before inserting the successor.
    session.flush()
    values = following_values(task, today)
    task.future_values = None
    if not values:
        return None
    check_quota(session, user)
    successor = Task(owner_id=user.id, generated=True, **values)
    session.add(successor)
    return successor


@router.patch("/{task_id}", response_model=TaskRead)
def update_task(
    task_id: UUID,
    payload: TaskUpdate,
    session: SessionDep,
    user: UserDep,
    workspace_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
    undo_id: UUID | None = None,
):
    lock_account(session, user)
    task = find_task(
        session,
        task_id,
        user,
        workspace_id,
        expected_updated_at,
    )
    return save_task_update(session, user, task, payload, undo_id)


def save_task_update(session, user, task: Task, payload: TaskUpdate, undo_id: UUID | None):
    """Apply a version-checked change under the account lock."""
    stopping = "recurrence" in payload.model_fields_set and payload.recurrence is None
    # Delivery reads the latest task and workspace at send time. A metadata edit
    # only affects scheduling if it also resumes a timed break.
    schedule_changed = task.paused or bool(
        payload.model_fields_set & {"due_date", "due_time", "reminder", "recurrence", "completed"}
    )
    # Use one account date for the entire edit, including a newly added rule.
    today = None
    if (task.recurrence and not task.completed) or "recurrence" in payload.model_fields_set:
        today, zone = account_calendar(session, user)
        if task.paused:
            if task.resume_on and task.resume_on <= today:
                resume(task, task.resume_on)
            elif not stopping:
                raise HTTPException(409, "Resume the series before editing or completing it.")
        if task.recurrence and not task.completed:
            record_misses(session, task, today, zone)

    completing = payload.completed is True and not task.completed
    reopening = payload.completed is False and task.completed
    undoable = completing or reopening or bool(payload.model_fields_set - {"scope", "completed"})
    undo = capture_undo(session, task, undo_id) if undoable else None
    successor = None
    previous_due = (task.due_date, task.due_time)
    had_reminder = task.reminder is not None
    apply_edits(session, user, task, payload, today)

    if completing:
        task.completed = True
        if task.recurrence:
            assert today is not None
            successor = _create_successor(session, user, task, today)
    elif reopening:
        # Reopening history never forks a second open series.
        set_schedule(task, None)
        task.completed = False
    commit_task(
        session,
        task,
        undo,
        successor,
        had_reminder=had_reminder,
        schedule_changed=schedule_changed,
        require_delivery=payload.reminder is not None
        or (
            task.reminder is not None
            and not task.completed
            and previous_due != (task.due_date, task.due_time)
        ),
    )
    return task


def current_occurrence(
    session, user, task_id: UUID, scheduled_date: date, expected_updated_at: datetime | None
) -> Task:
    lock_account(session, user)
    task = find_task(session, task_id, user, expected_updated_at=expected_updated_at)
    if (
        task.completed
        or not task.recurrence
        or task.paused
        or task.scheduled_date != scheduled_date
    ):
        raise HTTPException(409, "This occurrence has changed. Refresh your tasks.")
    return task


@router.post("/{task_id}/pause", response_model=TaskRead)
def pause_series(
    task_id: UUID,
    payload: PauseRequest,
    session: SessionDep,
    user: UserDep,
    undo_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    task = current_occurrence(session, user, task_id, payload.scheduled_date, expected_updated_at)
    today, zone = account_calendar(session, user)
    if payload.resume_on:
        if payload.resume_on <= today:
            raise HTTPException(422, "Choose a future resume date.")
        resumed_due(task, payload.resume_on)
    record_misses(session, task, today, zone)
    undo = capture_undo(session, task, undo_id)
    task.paused = True
    task.resume_on = payload.resume_on
    commit_task(session, task, undo)
    return task


@router.post("/{task_id}/resume", response_model=TaskRead)
def resume_series(
    task_id: UUID,
    session: SessionDep,
    user: UserDep,
    undo_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    lock_account(session, user)
    task = find_task(session, task_id, user, expected_updated_at=expected_updated_at)
    if not task.paused:
        raise HTTPException(409, "This series is no longer paused.")
    today = local_today(session, user)
    undo = capture_undo(session, task, undo_id)
    resume(task, min(today, task.resume_on or today))
    commit_task(session, task, undo)
    return task


@router.post("/{task_id}/skip", status_code=204)
def skip_occurrence(
    task_id: UUID,
    scheduled_date: CalendarDate,
    session: SessionDep,
    user: UserDep,
    undo_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    task = current_occurrence(session, user, task_id, scheduled_date, expected_updated_at)
    today, zone = account_calendar(session, user)
    record_misses(session, task, today, zone)
    undo = capture_undo(session, task, undo_id)
    had_reminder = task.reminder is not None
    skip_current(session, task, today)
    commit_task(session, task, undo, had_reminder=had_reminder)
    return Response(status_code=204)


@router.post("/undo/{undo_id}", status_code=204)
def undo_task(undo_id: UUID, session: SessionDep, user: UserDep):
    lock_account(session, user)
    ids = restore_task(session, user.id, undo_id, lambda: check_quota(session, user))
    reconcile(session, user.id, ids)
    session.commit()
    return Response(status_code=204)


@router.delete("/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(
    task_id: UUID,
    session: SessionDep,
    user: UserDep,
    workspace_id: UUID | None = None,
    expected_updated_at: datetime | None = None,
):
    lock_account(session, user)
    task = find_task(session, task_id, user, workspace_id, expected_updated_at)
    if task.recurrence:
        today, zone = account_calendar(session, user)
        record_misses(session, task, today, zone)
    session.delete(task)
    # Permanent deletion has no Undo. Include receipts from earlier schedules
    # even if the reminder has since been cleared.
    session.execute(
        delete(ReminderDelivery).where(
            ReminderDelivery.owner_id == user.id, ReminderDelivery.task_id == task.id
        )
    )
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
