from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import Date, Uuid, and_, case, cast, extract, func, select

from kansodo.api.dependencies import (
    SessionDep,
    UserDep,
    find_workspace,
    sync_schedules,
)
from kansodo.api.recurring_activity import reconcile_misses
from kansodo.db.models import Task, TaskActivity
from kansodo.db.task_queries import deadline, status_conditions, task_page
from kansodo.recurrence import following_dates
from kansodo.schemas import HistoryEventKind, PriorityFilter, Recurrence, TaskStatusFilter

HISTORY_PAGE_SIZE = 25
SERIES_EVENTS = (
    "skipped",
    "missed",
    "generated",
    "paused",
    "resumed",
    "schedule_changed",
    "stopped",
)
RECURRENCE_COUNTS = ("completed", *SERIES_EVENTS)

router = APIRouter(prefix="/api", tags=["analytics"])


def scope(
    session: SessionDep,
    user: UserDep,
    workspace_id: UUID | None = None,
    priority: PriorityFilter = "all",
    status: TaskStatusFilter = "all",
    task_type: Literal["all", "one_time", "recurring"] = "all",
    series_id: UUID | None = None,
):
    _, zone = sync_schedules(session, user)
    current = [Task.owner_id == user.id]
    events = [TaskActivity.owner_id == user.id]
    if task_type != "all":
        recurring = task_type == "recurring"
        current.append(Task.series_id.is_not(None) if recurring else Task.series_id.is_(None))
        events.append(
            TaskActivity.series_id.is_not(None) if recurring else TaskActivity.series_id.is_(None)
        )
    if series_id:
        current.append(Task.series_id == series_id)
        events.append(TaskActivity.series_id == series_id)
    if status != "all":
        condition = status_conditions()[status]
        current.append(condition)
        events.append(condition)

    # A one-occurrence edit temporarily overrides the next task's saved values.
    future_workspace = func.coalesce(
        cast(Task.future_values["workspace_id"].as_string(), Uuid), Task.workspace_id
    )
    future_priority = func.coalesce(Task.future_values["priority"].as_string(), Task.priority)
    projected = select(
        Task.due_date,
        Task.scheduled_date,
        Task.anchor_day,
        Task.recurrence,
        future_priority.label("priority"),
        future_workspace.label("workspace_id"),
    ).where(
        *current, Task.series_id.is_not(None), Task.completed.is_(False), Task.paused.is_(False)
    )

    event_workspace = func.coalesce(Task.workspace_id, TaskActivity.workspace_id)
    if user.workspace_ids is not None:
        visible = Task.workspace_id.in_(user.workspace_ids)
        current.append(visible)
        projected = projected.where(visible, future_workspace.in_(user.workspace_ids))
        events.extend(
            [
                TaskActivity.workspace_id.in_(user.workspace_ids),
                event_workspace.in_(user.workspace_ids),
            ]
        )

    # Attribute history to the task's current workspace and priority. Deleted
    # tasks retain only metadata and participate in the all-status report.
    if workspace_id:
        find_workspace(session, user, workspace_id)
        current.append(Task.workspace_id == workspace_id)
        projected = projected.where(future_workspace == workspace_id)
        events.append(event_workspace == workspace_id)
    if priority != "all":
        current.append(Task.priority == priority)
        projected = projected.where(future_priority == priority)
        events.append(func.coalesce(Task.priority, TaskActivity.priority) == priority)

    activity = (
        select()
        .select_from(TaskActivity)
        .outerjoin(
            Task, and_(Task.id == TaskActivity.task_id, Task.owner_id == TaskActivity.owner_id)
        )
        .where(*events)
    )
    if task_type == "one_time":
        projected = None
    else:
        zone = reconcile_misses(session, user, zone)
    day = cast(func.timezone(zone, TaskActivity.occurred_at), Date)
    return current, activity, day, zone, projected


Scope = Annotated[tuple, Depends(scope)]


def date_window(activity, day, start: date, end: date):
    if start > end:
        raise HTTPException(422, "Choose an end date on or after the start date.")
    # Bound the owner/time index scan in UTC. The local date predicate is authoritative,
    # including repeated hours, skipped dates and zones with midnight transitions.
    if start > date.min:
        activity = activity.where(
            TaskActivity.occurred_at >= datetime.combine(start - timedelta(days=1), time.min, UTC)
        )
    if end < date.max - timedelta(days=1):
        activity = activity.where(
            TaskActivity.occurred_at < datetime.combine(end + timedelta(days=2), time.min, UTC)
        )
    return activity.where(day.between(start, end))


def midnight_utc(day: date, zone: str) -> datetime:
    return datetime.combine(day, time.min, ZoneInfo(zone)).astimezone(UTC)


def hourly_activity(session, activity, day, zone: str, target: date):
    """Count elapsed hours from local midnight, preserving both sides of a clock change."""
    midnight = midnight_utc(target, zone)
    tomorrow = midnight_utc(target + timedelta(days=1), zone)
    hour = func.date_bin(timedelta(hours=1), TaskActivity.occurred_at, midnight)
    statement = (
        activity.where(day == target)
        .add_columns(
            hour,
            func.count().filter(TaskActivity.kind == "created"),
            func.count().filter(TaskActivity.kind == "completed"),
        )
        .group_by(hour)
    )
    counts = {
        instant: (created, completed) for instant, created, completed in session.execute(statement)
    }
    hours = []
    instant = midnight
    while instant < tomorrow:
        created, completed = counts.get(instant, (0, 0))
        hours.append({"start": instant.isoformat(), "created": created, "completed": completed})
        instant += timedelta(hours=1)
    return hours


def on_time(day, zone: str):
    # Evaluate the deadline recorded at completion, even after edits or deletion.
    return case(
        (TaskActivity.due_time.is_(None), day <= TaskActivity.due_date),
        else_=TaskActivity.occurred_at <= deadline(TaskActivity, zone),
    )


def daily_activity(activity, day, zone: str, compact: bool):
    done = TaskActivity.kind == "completed"
    dated = done & TaskActivity.due_date.is_not(None)
    duration = func.coalesce(
        TaskActivity.active_seconds,
        extract("epoch", TaskActivity.occurred_at - TaskActivity.created_at),
    )
    columns = [
        day.label("day"),
        func.count().filter(TaskActivity.kind == "created").label("created"),
        func.count().filter(done).label("completed"),
        func.count().filter(dated).label("dated"),
        func.count().filter(dated & on_time(day, zone)).label("on_time"),
        func.coalesce(func.sum(duration).filter(done), 0).label("seconds"),
    ]
    if not compact:
        columns.extend(
            func.count().filter(TaskActivity.kind == kind).label(kind)
            for kind in ("reopened", "deleted", "rescheduled", *SERIES_EVENTS)
        )
        columns.append(
            func.count()
            .filter((TaskActivity.kind == "deleted") & ~TaskActivity.completed)
            .label("deleted_open")
        )
    return activity.add_columns(*columns).group_by(day).order_by(day)


def recurrence_report(session, current, activity, day, zone, series_start, projected):
    """Summarize outcomes in the requested period and project only the coming week."""
    if projected is None:
        return {"series": [], "forecast": []}
    today = datetime.now(ZoneInfo(zone)).date()
    series = {}

    def entry(key):
        if key not in series:
            series[key] = dict(
                id=key,
                title=None,
                state="history",
                **dict.fromkeys(RECURRENCE_COUNTS, 0),
                on_time=0,
                streak=0,
                longest=0,
            )
        return series[key]

    if series_start:
        activity = activity.where(day >= series_start)
    events = (
        activity.where(TaskActivity.series_id.is_not(None))
        .add_columns(
            TaskActivity.series_id,
            TaskActivity.kind,
            on_time(day, zone),
            Task.title,
        )
        .order_by(TaskActivity.occurred_at, TaskActivity.id)
    )
    for key, kind, punctual, title in session.execute(events.execution_options(yield_per=1000)):
        item = entry(key)
        if title:
            item["title"] = title
        if kind in RECURRENCE_COUNTS:
            item[kind] += 1
        if kind == "completed":
            item["on_time"] += int(bool(punctual))
            item["streak"] += 1
            item["longest"] = max(item["longest"], item["streak"])
        elif kind in ("skipped", "missed"):
            item["streak"] = 0

    live = select(Task.series_id, Task.title, Task.paused).where(
        *current, Task.series_id.is_not(None), Task.completed.is_(False)
    )
    for row in session.execute(live):
        item = entry(row.series_id)
        item.update(title=row.title, state="paused" if row.paused else "active")

    return {"series": list(series.values()), "forecast": _forecast(session, projected, today)}


def _forecast(session, projected, today: date):
    through = today + timedelta(days=6)
    forecast = []
    for row in session.execute(projected.where(Task.due_date <= through)):
        rule = Recurrence.model_validate(row.recurrence)
        dates = following_dates(
            rule,
            row.scheduled_date,
            row.anchor_day,
            max(today, row.due_date),
            window_start=today if rule.overdue == "catch_up" else None,
        )
        for due in dates:
            if due > through:
                break
            forecast.append(
                {"due_date": due, "priority": row.priority, "workspace_id": row.workspace_id}
            )
    return forecast


def _task_snapshot(session, current, zone: str, compact: bool):
    # This projection is bounded by the account quota. Never return descriptions.
    statement = select(
        Task.workspace_id,
        Task.priority,
        Task.completed,
        Task.paused,
        Task.due_date,
        deadline(Task, zone).label("due_at"),
        cast(func.timezone(zone, Task.created_at), Date).label("created"),
    )
    if not compact:
        statement = statement.add_columns(Task.id, Task.title, Task.completed_at)
    statement = statement.where(*current).order_by(Task.created_at, Task.id)
    tasks = []
    for row in session.execute(statement).mappings():
        task = dict(row)
        if task["due_at"] is None:
            del task["due_at"]
        # Preserve the explicit UTC offset used by the full report.
        if not compact and task["completed_at"]:
            task["completed_at"] = task["completed_at"].isoformat()
        tasks.append(task)
    return tasks


@router.get("/analytics")
def report(
    session: SessionDep,
    filters: Scope,
    compact: bool = False,
    hourly: bool = False,
    series_start: date | None = None,
    start: date | None = None,
    end: date | None = None,
) -> dict[str, Any]:
    current, activity, day, zone, projected = filters
    if (start is None) != (end is None):
        raise HTTPException(422, "Provide both start and end dates.")
    if hourly and (not end or not date.min < end < date.max - timedelta(days=1)):
        raise HTTPException(422, "Choose a valid end date for hourly activity.")
    if start and end:
        activity = date_window(activity, day, start, end)
    if series_start and (not start or not start <= series_start <= end):
        raise HTTPException(422, "Choose a series start within the report period.")
    daily = daily_activity(activity, day, zone, compact)
    days = [dict(row) for row in session.execute(daily).mappings()]
    result = {
        "days": days,
        "tasks": _task_snapshot(session, current, zone, compact),
        "timezone": zone,
        "recurring": recurrence_report(
            session, current, activity, day, zone, series_start, projected
        ),
    }
    if hourly and end:
        result["hours"] = hourly_activity(session, activity, day, zone, end)
    return result


@router.get("/task-history")
def details(
    session: SessionDep,
    filters: Scope,
    start: date,
    end: date,
    kind: Literal[HistoryEventKind, "on_time", "late", "all"] = "all",
    weekday: Annotated[
        int | None,
        Query(
            ge=0,
            le=6,
            description="History uses Sunday = 0 through Saturday = 6. Recurrence rules use Monday = 0.",
        ),
    ] = None,
    hour_index: Annotated[int | None, Query(ge=0, le=24)] = None,
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    compact: bool = False,
):
    _, activity, day, zone, _ = filters
    activity = date_window(activity, day, start, end)
    if hour_index is not None:
        if start != end or not date.min < start < date.max - timedelta(days=1):
            raise HTTPException(422, "Choose a single date for hourly activity.")
        # Use elapsed hours, so repeated local hours have distinct detail pages.
        midnight = midnight_utc(start, zone)
        instant = midnight + timedelta(hours=hour_index)
        activity = activity.where(
            TaskActivity.occurred_at >= instant,
            TaskActivity.occurred_at < instant + timedelta(hours=1),
        )
    if weekday is not None:
        activity = activity.where(extract("dow", day) == weekday)
    if kind in ("on_time", "late"):
        punctual = on_time(day, zone)
        activity = activity.where(
            TaskActivity.kind == "completed",
            punctual if kind == "on_time" else ~punctual,
        )
    elif kind != "all":
        activity = activity.where(TaskActivity.kind == kind)
    total = session.scalar(activity.add_columns(func.count()))
    rows = activity.add_columns(Task.id, Task.title, Task.workspace_id, TaskActivity.occurred_at)
    if not compact:
        rows = rows.add_columns(
            TaskActivity.series_id,
            TaskActivity.kind,
            TaskActivity.previous_due,
            TaskActivity.due_date,
            func.to_char(TaskActivity.previous_due_time, "HH24:MI").label("previous_due_time"),
            func.to_char(TaskActivity.due_time, "HH24:MI").label("due_time"),
        )
    rows = rows.order_by(TaskActivity.occurred_at.desc(), TaskActivity.id.desc())
    return task_page(session, rows, total, page, HISTORY_PAGE_SIZE)
