from datetime import date, datetime, time, timedelta
from itertools import batched
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import insert, or_, select, update
from sqlalchemy.orm import Session, defer

from kansodo.api.dependencies import account_calendar, allowed_series, lock_account
from kansodo.db.models import Task, TaskActivity
from kansodo.recurrence import next_date
from kansodo.schemas import Recurrence


def _misses(
    task: Task,
    today: date,
    zone: ZoneInfo,
    reconciled: list[UUID] | None = None,
):
    if task.completed or task.paused or not task.recurrence:
        return
    rule = Recurrence.model_validate(task.recurrence)
    if (
        rule.mode != "fixed"
        or rule.overdue != "skip"
        or rule.remaining == 1
        or task.due_date >= today
    ):
        return
    # Keep the outstanding occurrence available for a late completion. Only
    # additional elapsed dates are misses. Never invent dates before creation.
    cursor = max(
        task.due_date,
        task.scheduled_date,
        task.missed_through or date.min,
        task.created_at.astimezone(zone).date(),
    )
    yesterday = today - timedelta(days=1)
    if cursor >= yesterday:
        return
    due_time = task.series_time
    while (day := next_date(rule, task.scheduled_date, task.anchor_day, cursor)) and day < today:
        yield dict(
            owner_id=task.owner_id,
            task_id=task.id,
            series_id=task.series_id,
            workspace_id=task.workspace_id,
            priority=task.priority,
            kind="missed",
            occurred_at=datetime.combine(day, time(12), zone),
            created_at=task.created_at,
            due_date=day,
            due_time=due_time,
            completed=False,
        )
        cursor = day
    if reconciled is None:
        task.missed_through = yesterday
    else:
        reconciled.append(task.id)


def _insert_misses(session: Session, rows):
    # RETURNING enables SQLAlchemy's multi-row INSERT on PostgreSQL. Avoid
    # tracking one ORM instance per event while retaining transaction rollback.
    statement = insert(TaskActivity).returning(TaskActivity.id)
    for batch in batched(rows, 1000, strict=False):
        session.connection().execute(statement, list(batch)).close()


def record_misses(session: Session, task: Task, today: date, zone: ZoneInfo):
    _insert_misses(session, _misses(task, today, zone))


def _overdue(user, today: date, zone: ZoneInfo):
    yesterday = today - timedelta(days=1)
    return select(Task).where(
        Task.owner_id == user.id,
        allowed_series(user),
        Task.series_id.is_not(None),
        Task.completed.is_(False),
        Task.paused.is_(False),
        # Mirror record_misses before taking the account lock. These rows
        # cannot record a miss and would otherwise qualify on every read.
        Task.due_date < yesterday,
        Task.scheduled_date < yesterday,
        Task.created_at < datetime.combine(yesterday, time.min, zone),
        Task.recurrence["remaining"].as_integer().is_distinct_from(1),
        Task.recurrence["mode"].as_string() == "fixed",
        or_(
            Task.recurrence["overdue"].as_string().is_(None),
            Task.recurrence["overdue"].as_string() == "skip",
        ),
        or_(Task.missed_through.is_(None), Task.missed_through < yesterday),
    )


def reconcile_misses(session: Session, user, zone: str) -> str:
    tz = ZoneInfo(zone)
    today = datetime.now(tz).date()
    query = _overdue(user, today, tz)
    if session.scalar(query.with_only_columns(Task.id).limit(1)) is None:
        return zone
    lock_account(session, user)
    # Use the same locked account date for eligibility and event timestamps.
    today, tz = account_calendar(session, user)

    # Stream schedules without retaining task text while batching activity inserts.
    schedules = (
        _overdue(user, today, tz)
        .options(defer(Task.title), defer(Task.description))
        .execution_options(yield_per=250)
    )
    reconciled: list[UUID] = []
    with session.scalars(schedules) as tasks:
        rows = (row for task in tasks for row in _misses(task, today, tz, reconciled))
        _insert_misses(session, rows)
    if reconciled:
        # Every processed series shares a cutoff. Preserve the user's edit
        # timestamp explicitly so SQLAlchemy's onupdate default does not run.
        session.execute(
            update(Task)
            .where(Task.owner_id == user.id, Task.id.in_(reconciled))
            .values(missed_through=today - timedelta(days=1), updated_at=Task.updated_at)
        )
    session.commit()
    return tz.key
