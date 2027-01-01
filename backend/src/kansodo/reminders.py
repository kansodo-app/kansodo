from datetime import UTC, datetime, time, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from kansodo.db.models import AccountPreferences, ReminderDelivery, Task, utc_now

GRACE = timedelta(minutes=15)


def validate_reminder(due, due_time, reminder):
    if reminder is None:
        return
    if not due:
        raise HTTPException(422, "Choose a due date for this reminder.")
    if isinstance(reminder, int) != (due_time is not None):
        raise HTTPException(422, "Choose a reminder that matches the task's due time.")


def local_instant(day, clock, zone):
    # fold=0 chooses the first occurrence. Advance nonexistent wall times to
    # the first valid minute after a spring-forward gap.
    wall = datetime.combine(day, clock)
    while True:
        instant = wall.replace(tzinfo=zone, fold=0).astimezone(UTC)
        if instant.astimezone(zone).replace(tzinfo=None) == wall:
            return instant
        wall += timedelta(minutes=1)


def reminder_at(day, clock, reminder, zone: ZoneInfo) -> datetime:
    try:
        if isinstance(reminder, int):
            return local_instant(day, clock, zone) - timedelta(minutes=reminder)
        return local_instant(
            day - timedelta(days=reminder["days_before"]),
            time.fromisoformat(reminder["time"]),
            zone,
        )
    except OverflowError:
        raise HTTPException(422, "Choose a reminder within the supported date range.") from None


def matches(job, task, zone):
    return bool(
        task
        and task.owner_id == job.owner_id
        and not task.completed
        and not task.paused
        and task.reminder is not None
        and (task.scheduled_date or task.due_date) == job.occurrence
        and reminder_at(task.due_date, task.due_time, task.reminder, zone) == job.original_at
    )


def reconcile(
    session: Session, owner: str, ids, *, now=None, activated_at=None, require_delivery=None
):
    """Retain sent receipts across Undo, which deletes and reinserts task rows."""
    session.flush()
    prefs = session.get(AccountPreferences, owner)
    zone = ZoneInfo(prefs.timezone if prefs else "UTC")
    now = now or utc_now()

    # Only automatic transitions can catch up from the moment the occurrence
    # became active. Ordinary edits and preference changes skip past reminders.
    def eligible(at):
        return at > now or (activated_at is not None and at >= activated_at and now - at <= GRACE)

    current = {}
    enabled = not prefs or prefs.email_reminders
    for task in session.execute(
        select(Task.id, Task.due_date, Task.due_time, Task.scheduled_date, Task.reminder).where(
            Task.owner_id == owner,
            Task.id.in_(ids),
            Task.reminder.is_not(None),
            ~Task.completed,
            ~Task.paused,
        )
    ):
        planned = reminder_at(task.due_date, task.due_time, task.reminder, zone)
        if enabled:
            current[task.id] = (task.scheduled_date or task.due_date, planned)

    if require_delivery is not None:
        if not enabled:
            raise HTTPException(422, "Turn on email reminders before scheduling a reminder.")
        if require_delivery not in current:
            raise HTTPException(422, "Choose an active task for this reminder.")
        if current[require_delivery][1] <= now:
            raise HTTPException(422, "Choose a reminder in the future.")

    # Older receipts cannot be reactivated or collide with a new eligible
    # delivery. Always include outstanding attempts so edits can cancel them.
    earliest = max(activated_at, now - GRACE) if activated_at is not None else now
    for job in session.scalars(
        select(ReminderDelivery).where(
            ReminderDelivery.owner_id == owner,
            ReminderDelivery.task_id.in_(ids),
            or_(
                ReminderDelivery.next_attempt.is_not(None),
                ReminderDelivery.scheduled_at >= earliest,
            ),
        )
    ):
        if current.get(job.task_id) == (job.occurrence, job.original_at):
            current.pop(job.task_id)
            if job.status == "cancelled" and eligible(job.scheduled_at):
                job.status = "pending"
                job.next_attempt = job.scheduled_at
        elif job.status in {"pending", "sending"}:
            job.status = "cancelled"
            job.next_attempt = None

    for task_id, (occurrence, planned) in current.items():
        if eligible(planned):
            session.add(
                ReminderDelivery(
                    owner_id=owner,
                    task_id=task_id,
                    occurrence=occurrence,
                    original_at=planned,
                    scheduled_at=planned,
                    next_attempt=planned,
                    status="pending",
                )
            )


def reconcile_account(session, owner):
    # Pausing and completing already cancel pending jobs. Leave their receipts
    # alone until a resume, reopen or undo makes the task eligible again.
    ids = list(
        session.scalars(
            select(Task.id).where(
                Task.owner_id == owner, Task.reminder.is_not(None), ~Task.completed, ~Task.paused
            )
        )
    )
    if ids:
        reconcile(session, owner, ids)


def snooze(session, owner, task_id, receipt, now, minutes):
    job = session.scalar(
        select(ReminderDelivery)
        .where(
            ReminderDelivery.owner_id == owner,
            ReminderDelivery.task_id == task_id,
            ReminderDelivery.receipt == receipt,
        )
        .with_for_update()
    )
    if not job:
        raise HTTPException(
            404, "This reminder has already been snoozed or is no longer available."
        )
    prefs = session.get(AccountPreferences, owner)
    if (
        job.status != "sent"
        or (prefs and not prefs.email_reminders)
        or not matches(
            job, session.get(Task, job.task_id), ZoneInfo(prefs.timezone if prefs else "UTC")
        )
    ):
        raise HTTPException(409, "This reminder is no longer active.")
    job.receipt = uuid4()
    job.scheduled_at = job.next_attempt = now + timedelta(minutes=minutes)
    job.attempts = 0
    job.status = "pending"
