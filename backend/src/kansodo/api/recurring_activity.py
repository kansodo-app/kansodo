from datetime import date, datetime, time, timedelta
from itertools import batched
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import insert, or_, select, update
from sqlalchemy.orm import Session, defer

from kansodo.api.dependencies import account_calendar, allowed_series, lock_account
from kansodo.db.models import TaskActivity, Todo
from kansodo.recurrence import next_date
from kansodo.schemas import Recurrence


def _misses(
    todo: Todo,
    today: date,
    zone: ZoneInfo,
    reconciled: list[UUID] | None = None,
):
    if todo.completed or todo.paused or not todo.recurrence:
        return
    rule = Recurrence.model_validate(todo.recurrence)
    if (
        rule.mode != "fixed"
        or rule.overdue != "skip"
        or rule.remaining == 1
        or todo.due_date >= today
    ):
        return
    # Keep the outstanding occurrence available for a late completion. Only
    # additional elapsed dates are misses. Never invent dates before creation.
    cursor = max(
        todo.due_date,
        todo.scheduled_date,
        todo.missed_through or date.min,
        todo.created_at.astimezone(zone).date(),
    )
    yesterday = today - timedelta(days=1)
    if cursor >= yesterday:
        return
    due_time = todo.series_time
    while (day := next_date(rule, todo.scheduled_date, todo.anchor_day, cursor)) and day < today:
        yield dict(
            owner_id=todo.owner_id,
            todo_id=todo.id,
            series_id=todo.series_id,
            workspace_id=todo.workspace_id,
            priority=todo.priority,
            kind="missed",
            occurred_at=datetime.combine(day, time(12), zone),
            created_at=todo.created_at,
            due_date=day,
            due_time=due_time,
            completed=False,
        )
        cursor = day
    if reconciled is None:
        todo.missed_through = yesterday
    else:
        reconciled.append(todo.id)


def _insert_misses(session: Session, rows):
    # RETURNING enables SQLAlchemy's multi-row INSERT on PostgreSQL. Avoid
    # tracking one ORM instance per event while retaining transaction rollback.
    statement = insert(TaskActivity).returning(TaskActivity.id)
    for batch in batched(rows, 1000, strict=False):
        session.connection().execute(statement, list(batch)).close()


def record_misses(session: Session, todo: Todo, today: date, zone: ZoneInfo):
    _insert_misses(session, _misses(todo, today, zone))


def _overdue(user, today: date, zone: ZoneInfo):
    yesterday = today - timedelta(days=1)
    return select(Todo).where(
        Todo.owner_id == user.id,
        allowed_series(user),
        Todo.series_id.is_not(None),
        Todo.completed.is_(False),
        Todo.paused.is_(False),
        # Mirror record_misses before taking the account lock. These rows
        # cannot record a miss and would otherwise qualify on every read.
        Todo.due_date < yesterday,
        Todo.scheduled_date < yesterday,
        Todo.created_at < datetime.combine(yesterday, time.min, zone),
        Todo.recurrence["remaining"].as_integer().is_distinct_from(1),
        Todo.recurrence["mode"].as_string() == "fixed",
        or_(
            Todo.recurrence["overdue"].as_string().is_(None),
            Todo.recurrence["overdue"].as_string() == "skip",
        ),
        or_(Todo.missed_through.is_(None), Todo.missed_through < yesterday),
    )


def reconcile_misses(session: Session, user, zone: str) -> str:
    tz = ZoneInfo(zone)
    today = datetime.now(tz).date()
    query = _overdue(user, today, tz)
    if session.scalar(query.with_only_columns(Todo.id).limit(1)) is None:
        return zone
    lock_account(session, user)
    # Use the same locked account date for eligibility and event timestamps.
    today, tz = account_calendar(session, user)

    # Stream schedules without retaining task text while batching activity inserts.
    schedules = (
        _overdue(user, today, tz)
        .options(defer(Todo.title), defer(Todo.description))
        .execution_options(yield_per=250)
    )
    reconciled: list[UUID] = []
    with session.scalars(schedules) as todos:
        rows = (row for todo in todos for row in _misses(todo, today, tz, reconciled))
        _insert_misses(session, rows)
    if reconciled:
        # Every processed series shares a cutoff. Preserve the user's edit
        # timestamp explicitly so SQLAlchemy's onupdate default does not run.
        session.execute(
            update(Todo)
            .where(Todo.owner_id == user.id, Todo.id.in_(reconciled))
            .values(missed_through=today - timedelta(days=1), updated_at=Todo.updated_at)
        )
    session.commit()
    return tz.key
