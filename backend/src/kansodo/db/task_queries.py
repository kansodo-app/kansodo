from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import Select, case, func, select
from sqlalchemy.orm import Session

from kansodo.db.models import Task, TaskTag, series_time
from kansodo.recurrence import next_date
from kansodo.schemas import (
    MAX_INTERVAL,
    Recurrence,
    TaskCounts,
    TaskListQuery,
    TaskSummary,
)


def due_order():
    return Task.due_date.asc().nulls_last(), Task.due_time.asc().nulls_last()


def task_count(session: Session, statement: Select) -> int:
    return session.scalar(select(func.count()).select_from(statement.order_by(None).subquery()))


def task_page(session: Session, statement: Select, total: int, page: int, page_size: int):
    offset = (page - 1) * page_size
    items = []
    if offset < total:
        rows = statement.limit(page_size).offset(offset)
        items = [dict(row) for row in session.execute(rows).mappings()]
    return {"total": total, "items": items, "page": page, "page_size": page_size}


def deadline(zone: str):
    return func.task_deadline(Task.due_date + Task.due_time, zone)


def readable_deadline(zone: str):
    # PostgreSQL can compare instants outside Python's years. For a legacy or
    # generated boundary date return the calendar date without that timestamp.
    due = deadline(zone)
    return case(
        (Task.due_date.not_in((date.min, date.max)), due),
        (due.between(datetime.min.replace(tzinfo=UTC), datetime.max.replace(tzinfo=UTC)), due),
    )


def status_conditions():
    incomplete = Task.completed.is_(False)
    return {
        "open": incomplete,
        "active": incomplete & Task.paused.is_(False),
        "paused": incomplete & Task.paused.is_(True),
        "completed": Task.completed.is_(True),
    }


def view_conditions(today: date, zone: str, now: datetime):
    statuses = status_conditions()
    active = statuses["active"]
    return {
        **statuses,
        "upcoming": active & (Task.due_date > today),
        "overdue": active
        & ((Task.due_date < today) | ((Task.due_date == today) & (deadline(zone) <= now))),
        "due_today": active & (Task.due_date == today),
    }


def task_summary(
    session: Session, owner_id: str, workspace_id: UUID, today: date, zone: str, now: datetime
):
    conditions = view_conditions(today, zone, now)
    # The next deadline can be on another page or outside the current filter.
    due = readable_deadline(zone)
    next_due = func.min(due).filter(conditions["due_today"] & (due > now)).label("next_due")
    columns = [func.count().filter(condition).label(key) for key, condition in conditions.items()]
    statement = select(func.count().label("all"), *columns, next_due).where(
        Task.owner_id == owner_id, Task.workspace_id == workspace_id
    )
    row = session.execute(statement).mappings().one()
    refresh_after = (row.next_due - now).total_seconds() if row.next_due else None
    return TaskSummary(
        counts=TaskCounts.model_validate(row), refresh_after=refresh_after
    ), conditions


def task_rows(session: Session, statement: Select[tuple[Task]], *extra):
    """Read tasks and ordered tag IDs in one snapshot without building ORM graphs."""
    tags = (
        select(TaskTag.tag_id)
        .where(TaskTag.task_id == Task.id)
        .order_by(TaskTag.position)
        .scalar_subquery()
    )
    rows = statement.with_only_columns(Task.__table__, func.array(tags).label("tag_ids"), *extra)
    for row in session.execute(rows):
        yield {
            **row._mapping,
            "series_time": series_time(row.recurrence, row.future_values, row.due_time),
        }


def tasks_with_overrides(session: Session, owner_id: str):
    return session.scalars(
        select(Task).where(Task.owner_id == owner_id, Task.future_values.is_not(None))
    )


def search_tasks[T: Select](statement: T, query: str) -> T:
    term = query.strip()
    if not term:
        return statement
    return statement.where((Task.title + " " + Task.description).icontains(term, autoescape=True))


def final_occurrence(recurrence: Recurrence, scheduled: date, anchor: int, today: date) -> bool:
    return next_date(recurrence, scheduled, anchor, today) is None


def select_tasks(
    session: Session,
    owner_id: str,
    workspace_id: UUID,
    *,
    today: date,
    options: TaskListQuery,
    conditions,
) -> Select[tuple[Task]]:
    statement = select(Task).where(Task.owner_id == owner_id, Task.workspace_id == workspace_id)
    key = options.view_key
    if key != "all":
        statement = statement.where(conditions[key])
    statement = _filter_tags(statement, owner_id, options)
    if options.priority:
        statement = statement.where(Task.priority.in_(options.priority))
    if options.due:
        statement = statement.where(_due_condition(today, options))

    if options.task_type == "one_time":
        statement = statement.where(Task.series_id.is_(None))
    if options.task_type == "recurring" or options.series_status or options.frequency:
        statement = statement.where(Task.series_id.is_not(None))
    if options.frequency:
        statement = statement.where(Task.recurrence["frequency"].as_string() == options.frequency)
    statement = search_tasks(statement, options.query)
    if options.series_status:
        if options.series_status in ("active", "paused"):
            statement = statement.where(conditions[options.series_status])
        else:
            statement = statement.where(conditions["open"])
            cutoff = _ahead(today, 7) if options.series_status == "ending" else None
            statement = _ending_series(session, statement, today, cutoff)
    if options.sort == "due":
        statement = statement.order_by(*due_order())
    elif options.sort == "priority":
        statement = statement.order_by(
            case((Task.priority == "high", 0), (Task.priority == "medium", 1), else_=2)
        )
    return statement.order_by(Task.created_at.desc(), Task.id)


def _ahead(today: date, days: int) -> date:
    return today + timedelta(days=min(days, (date.max - today).days))


def _due_condition(today: date, options: TaskListQuery):
    if options.due == "none":
        return Task.due_date.is_(None)
    if options.due == "custom":
        return Task.due_date.between(options.due_from, options.due_to)
    if options.due == "tomorrow":
        return (Task.due_date > today) & (Task.due_date <= _ahead(today, 1))
    # The next 7 or 30 calendar days include today in the user's timezone.
    days = {"today": 1, "week": 7, "month": 30}[options.due]
    return Task.due_date.between(today, _ahead(today, days - 1))


def _filter_tags(statement: Select[tuple[Task]], owner_id: str, options: TaskListQuery):
    if options.tag_match == "untagged":
        return statement.where(~Task.tag_links.any())
    if not options.tag_ids:
        return statement
    ids = set(options.tag_ids)
    matches = select(TaskTag.task_id).where(TaskTag.owner_id == owner_id, TaskTag.tag_id.in_(ids))
    if options.tag_match == "all":
        matches = matches.group_by(TaskTag.task_id).having(func.count() == len(ids))
    return statement.where(Task.id.in_(matches))


def _ending_series(
    session: Session, statement: Select[tuple[Task]], today: date, cutoff: date | None
) -> Select[tuple[Task]]:
    """Match final occurrences, plus series ending soon when a cutoff is supplied."""
    remaining = Task.recurrence["remaining"].as_integer()
    until = Task.recurrence["until"].as_string()
    matches = remaining == 1
    candidates = statement.with_only_columns(
        Task.id, Task.recurrence, Task.scheduled_date, Task.anchor_day
    )
    # The largest interval is 999 years. Near the end of the calendar even
    # unbounded schedules can run out of representable dates.
    check_dates = until.is_not(None)
    if cutoff is not None:
        limit = cutoff.isoformat()
        matches = (remaining <= 3) | (until <= limit)
        # A monthly or yearly series can be on its last date well before the cutoff.
        check_dates = until > limit
    boundary = date(date.max.year - MAX_INTERVAL, 1, 1)
    if today < boundary:
        candidates = candidates.where(check_dates | (Task.scheduled_date >= boundary))

    # Resolve date limits with the calendar engine before counting and paging.
    final_ids = [
        key
        for key, rule, scheduled, anchor in session.execute(candidates)
        if final_occurrence(Recurrence.model_validate(rule), scheduled, anchor, today)
    ]
    return statement.where(matches | Task.id.in_(final_ids))
