"""Public response shapes for handlers that build dictionaries dynamically."""

from datetime import date, datetime
from typing import Literal, NotRequired, TypedDict
from uuid import UUID

from kansodo.schemas import DueTime, HistoryEventKind, Priority


class Schedule(TypedDict):
    dates: list[date]
    final: date | None
    remaining: int | None


class TaggedTask(TypedDict):
    id: UUID
    title: str
    description: str
    due_date: date | None
    due_time: DueTime | None
    paused: bool
    completed: bool
    workspace: str


class TaggedTasks(TypedDict):
    total: int
    items: list[TaggedTask]


class DailyActivity(TypedDict):
    day: date
    created: int
    completed: int
    dated: int
    on_time: int
    seconds: float
    reopened: NotRequired[int]
    deleted: NotRequired[int]
    rescheduled: NotRequired[int]
    generated: NotRequired[int]
    skipped: NotRequired[int]
    missed: NotRequired[int]
    paused: NotRequired[int]
    resumed: NotRequired[int]
    schedule_changed: NotRequired[int]
    stopped: NotRequired[int]
    deleted_open: NotRequired[int]


class TaskSnapshot(TypedDict):
    workspace_id: UUID
    priority: Priority
    completed: bool
    due_date: date | None
    due_at: NotRequired[datetime]
    created: date
    id: NotRequired[UUID]
    title: NotRequired[str]
    completed_at: NotRequired[datetime | None]


class SeriesActivity(TypedDict):
    id: UUID
    title: str | None
    state: Literal["history", "active", "paused"]
    completed: int
    skipped: int
    missed: int
    generated: int
    paused: int
    resumed: int
    schedule_changed: int
    stopped: int
    on_time: int
    streak: int
    longest: int


class ForecastTask(TypedDict):
    due_date: date
    priority: Priority
    workspace_id: UUID


class RecurringActivity(TypedDict):
    series: list[SeriesActivity]
    forecast: list[ForecastTask]


class HourlyActivity(TypedDict):
    start: datetime
    created: int
    completed: int


class ActivityReport(TypedDict):
    days: list[DailyActivity]
    tasks: list[TaskSnapshot]
    timezone: str
    recurring: RecurringActivity
    hours: NotRequired[list[HourlyActivity]]


class HistoryEvent(TypedDict):
    """Deleted tasks have null values for `id`, `title` and `workspace_id`."""

    id: UUID | None
    title: str | None
    workspace_id: UUID | None
    occurred_at: datetime
    series_id: NotRequired[UUID | None]
    kind: NotRequired[HistoryEventKind]
    previous_due: NotRequired[date | None]
    due_date: NotRequired[date | None]
    previous_due_time: NotRequired[DueTime | None]
    due_time: NotRequired[DueTime | None]


class TaskHistory(TypedDict):
    total: int
    items: list[HistoryEvent]


class Health(TypedDict):
    status: Literal["ok"]


# Keep documentation independent of the handlers’ existing JSON serialization.
RESPONSES = {
    "schedule": Schedule,
    "tagged_tasks": TaggedTasks,
    "report": ActivityReport,
    "details": TaskHistory,
    "health": Health,
}
