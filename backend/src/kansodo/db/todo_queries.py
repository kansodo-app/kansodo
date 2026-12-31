from datetime import date, datetime, timedelta
from uuid import UUID

from sqlalchemy import Select, case, func, select
from sqlalchemy.orm import Session

from kansodo.db.models import Todo, TodoTag, series_time
from kansodo.recurrence import next_date
from kansodo.schemas import (
    Recurrence,
    TodoCounts,
    TodoListQuery,
    TodoSummary,
)


def due_order():
    return Todo.due_date.asc().nulls_last(), Todo.due_time.asc().nulls_last()


def task_count(session: Session, statement: Select) -> int:
    return session.scalar(select(func.count()).select_from(statement.order_by(None).subquery()))


def task_page(session: Session, statement: Select, total: int, page: int, page_size: int):
    offset = (page - 1) * page_size
    if offset >= total:
        return {"total": total, "items": []}
    rows = statement.limit(page_size).offset(offset)
    return {"total": total, "items": [dict(row) for row in session.execute(rows).mappings()]}


def deadline(model, zone: str):
    # PostgreSQL resolves local wall times using the account timezone, including DST.
    return func.timezone(zone, model.due_date + model.due_time)


def view_conditions(today: date, zone: str, now: datetime):
    active = Todo.completed.is_(False)
    running = active & Todo.paused.is_(False)
    return {
        "active": active,
        "completed": Todo.completed.is_(True),
        "upcoming": running & (Todo.due_date > today),
        "overdue": running
        & ((Todo.due_date < today) | ((Todo.due_date == today) & (deadline(Todo, zone) <= now))),
        "due_today": running & (Todo.due_date == today),
    }


def todo_summary(
    session: Session, owner_id: str, workspace_id: UUID, today: date, zone: str, now: datetime
):
    conditions = view_conditions(today, zone, now)
    # The next deadline can be on another page or outside the current filter.
    due = deadline(Todo, zone)
    next_due = func.min(due).filter(conditions["due_today"] & (due > now)).label("next_due")
    columns = [func.count().filter(condition).label(key) for key, condition in conditions.items()]
    statement = select(func.count().label("all"), *columns, next_due).where(
        Todo.owner_id == owner_id, Todo.workspace_id == workspace_id
    )
    row = session.execute(statement).mappings().one()
    refresh_after = (row.next_due - now).total_seconds() if row.next_due else None
    return TodoSummary(
        counts=TodoCounts.model_validate(row), refresh_after=refresh_after
    ), conditions


def todo_rows(session: Session, statement: Select[tuple[Todo]], *extra):
    """Read tasks and ordered tag IDs in one snapshot without building ORM graphs."""
    tags = (
        select(TodoTag.tag_id)
        .where(TodoTag.todo_id == Todo.id)
        .order_by(TodoTag.position)
        .scalar_subquery()
    )
    rows = statement.with_only_columns(Todo.__table__, func.array(tags).label("tag_ids"), *extra)
    for row in session.execute(rows):
        yield {
            **row._mapping,
            "series_time": series_time(row.recurrence, row.future_values, row.due_time),
        }


def tasks_with_overrides(session: Session, owner_id: str):
    return session.scalars(
        select(Todo).where(Todo.owner_id == owner_id, Todo.future_values.is_not(None))
    )


def search_todos[T: Select](statement: T, query: str) -> T:
    term = query.strip()
    if not term:
        return statement
    return statement.where((Todo.title + " " + Todo.description).icontains(term, autoescape=True))


def final_occurrence(recurrence: Recurrence, scheduled: date, anchor: int, today: date) -> bool:
    # Only flag a date-limited task if even completing it today would end the series.
    return next_date(recurrence, scheduled, anchor, today) is None


def select_todos(
    session: Session,
    owner_id: str,
    workspace_id: UUID,
    *,
    today: date,
    options: TodoListQuery,
    conditions,
) -> Select[tuple[Todo]]:
    statement = select(Todo).where(Todo.owner_id == owner_id, Todo.workspace_id == workspace_id)
    key = options.view_key
    if key != "all":
        statement = statement.where(conditions[key])
    statement = _filter_tags(statement, owner_id, options)
    if options.priority:
        statement = statement.where(Todo.priority.in_(options.priority))
    if options.due:
        statement = statement.where(_due_condition(today, options))

    if options.task_type == "one_time":
        statement = statement.where(Todo.series_id.is_(None))
    if options.task_type == "recurring" or options.series_status or options.frequency:
        statement = statement.where(Todo.series_id.is_not(None))
    if options.frequency:
        statement = statement.where(Todo.recurrence["frequency"].as_string() == options.frequency)
    statement = search_todos(statement, options.query)
    if options.series_status:
        statement = statement.where(Todo.completed.is_(False))
        if options.series_status in ("active", "paused"):
            statement = statement.where(Todo.paused.is_(options.series_status == "paused"))
        else:
            cutoff = _ahead(today, 7) if options.series_status == "ending" else None
            statement = _ending_series(session, statement, today, cutoff)
    if options.sort == "due":
        statement = statement.order_by(*due_order())
    elif options.sort == "priority":
        statement = statement.order_by(
            case((Todo.priority == "high", 0), (Todo.priority == "medium", 1), else_=2)
        )
    return statement.order_by(Todo.created_at.desc(), Todo.id)


def _ahead(today: date, days: int) -> date:
    return today + timedelta(days=min(days, (date.max - today).days))


def _due_condition(today: date, options: TodoListQuery):
    if options.due == "none":
        return Todo.due_date.is_(None)
    if options.due == "custom":
        return Todo.due_date.between(options.due_from, options.due_to)
    if options.due == "tomorrow":
        return (Todo.due_date > today) & (Todo.due_date <= _ahead(today, 1))
    # The next 7 or 30 calendar days include today in the user's timezone.
    days = {"today": 1, "week": 7, "month": 30}[options.due]
    return Todo.due_date.between(today, _ahead(today, days - 1))


def _filter_tags(statement: Select[tuple[Todo]], owner_id: str, options: TodoListQuery):
    if options.tag_match == "untagged":
        return statement.where(~Todo.tag_links.any())
    if not options.tag_ids:
        return statement
    ids = set(options.tag_ids)
    matches = select(TodoTag.todo_id).where(TodoTag.owner_id == owner_id, TodoTag.tag_id.in_(ids))
    if options.tag_match == "all":
        matches = matches.group_by(TodoTag.todo_id).having(func.count() == len(ids))
    return statement.where(Todo.id.in_(matches))


def _ending_series(
    session: Session, statement: Select[tuple[Todo]], today: date, cutoff: date | None
) -> Select[tuple[Todo]]:
    """Match final occurrences, plus series ending soon when a cutoff is supplied."""
    remaining = Todo.recurrence["remaining"].as_integer()
    until = Todo.recurrence["until"].as_string()
    matches = remaining == 1
    candidates = statement.with_only_columns(
        Todo.id, Todo.recurrence, Todo.scheduled_date, Todo.anchor_day
    ).where(until.is_not(None))
    if cutoff is not None:
        limit = cutoff.isoformat()
        matches = (remaining <= 3) | (until <= limit)
        # A monthly or yearly series can be on its last date well before the cutoff.
        candidates = candidates.where(until > limit)

    # Resolve date limits with the calendar engine before counting and paging.
    final_ids = [
        key
        for key, rule, scheduled, anchor in session.execute(candidates)
        if final_occurrence(Recurrence.model_validate(rule), scheduled, anchor, today)
    ]
    return statement.where(matches | Todo.id.in_(final_ids))
