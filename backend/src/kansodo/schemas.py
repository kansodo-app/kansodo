import re
from datetime import UTC, date, datetime, time
from typing import Annotated, Literal, TypedDict, get_args
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    SecretStr,
    StrictBool,
    StrictInt,
    StringConstraints,
    WithJsonSchema,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

# Normalize on output so fields populated after validation also use the UTC suffix Z.
UTCTimestamp = Annotated[
    AwareDatetime,
    PlainSerializer(lambda value: value.astimezone(UTC), return_type=datetime, when_used="json"),
]
Password = Annotated[SecretStr, Field(min_length=1, max_length=1024)]
# PostgreSQL text and search parameters cannot contain a zero byte.
DB_TEXT = r"^[^\x00]*$"
SearchQuery = Annotated[str, StringConstraints(max_length=200, pattern=DB_TEXT)]
Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=DB_TEXT)
]
Description = Annotated[str, StringConstraints(max_length=5000, pattern=DB_TEXT)]
Priority = Literal["low", "medium", "high"]
TaskView = Literal["all", "today", "upcoming", "overdue", "completed"]
TaskSort = Literal["newest", "due", "priority"]
TaskStatusFilter = Literal["all", "open", "active", "paused", "completed"]
TaskTypeFilter = Literal["all", "one_time", "recurring"]
HistoryEventKind = Literal[
    "created",
    "completed",
    "reopened",
    "deleted",
    "rescheduled",
    "generated",
    "skipped",
    "missed",
    "paused",
    "resumed",
    "schedule_changed",
    "stopped",
]


def _priority_filter(values: list[Literal["all", Priority]]) -> list[Priority]:
    if "all" in values:
        if len(values) != 1:
            raise ValueError("Use all by itself or select specific priorities.")
        return []
    return values


PriorityFilter = Annotated[
    list[Literal["all", Priority]], Field(max_length=3), AfterValidator(_priority_filter)
]

WORKSPACE_QUOTA = 10
WorkspaceName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60, pattern=DB_TEXT)
]
WorkspaceColor = Literal[
    "sage",
    "terracotta",
    "sand",
    "lavender",
    "slate",
    "ocean",
    "rose",
    "peach",
    "mint",
    "plum",
    "marigold",
    "teal",
    "indigo",
]
WorkspaceIcon = Literal[
    "folder",
    "briefcase",
    "home",
    "book",
    "code",
    "heart",
    "fitness",
    "travel",
    "goals",
    "ideas",
    "music",
    "camera",
    "coffee",
    "nature",
    "shopping",
    "art",
]


class WorkspaceCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: WorkspaceName
    color: WorkspaceColor = "sage"
    icon: WorkspaceIcon = "folder"


def _reject_nulls(payload: BaseModel, fields: set[str]) -> None:
    for field in fields:
        if getattr(payload, field) is None:
            raise ValueError(f"{field} cannot be null")


class WorkspaceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: WorkspaceName | SkipJsonSchema[None] = None
    color: WorkspaceColor | SkipJsonSchema[None] = None
    icon: WorkspaceIcon | SkipJsonSchema[None] = None

    @model_validator(mode="after")
    def reject_null_fields(self):
        _reject_nulls(self, self.model_fields_set)
        return self


class WorkspaceExport(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    color: WorkspaceColor
    icon: WorkspaceIcon
    is_primary: bool


class WorkspaceRead(WorkspaceExport):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    open_count: int = 0


MAX_INTERVAL = 999
Frequency = Literal["day", "week", "month", "year"]
OverdueBehavior = Literal["skip", "catch_up", "auto_skip"]
Weekday = Annotated[int, Field(ge=0, le=6)]
JsonWeekday = Annotated[Weekday, Field(strict=True)]


def calendar_date(value):
    if type(value) is date:
        return value
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        return value
    raise ValueError("Use a calendar date in YYYY-MM-DD format.")


CalendarDate = Annotated[date, BeforeValidator(calendar_date)]
WorkingDays = Annotated[
    list[JsonWeekday],
    Field(min_length=1, max_length=7),
    AfterValidator(lambda days: sorted(set(days))),
]


class MonthlyWeekday(BaseModel):
    model_config = ConfigDict(extra="forbid")
    position: Literal[1, 2, 3, 4, -1]
    weekday: JsonWeekday | Literal["weekday", "workday"]
    working_days: WorkingDays | None = None

    @field_validator("position", mode="before")
    @classmethod
    def validate_position(cls, value):
        if type(value) is not int:
            raise ValueError("Use an integer position.")
        return value

    @model_validator(mode="after")
    def validate_workdays(self):
        if (self.weekday == "workday") != bool(self.working_days):
            raise ValueError("Choose the working days for a working-day schedule")
        return self


class PauseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scheduled_date: CalendarDate
    resume_on: CalendarDate | None = None


class Recurrence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    frequency: Frequency
    interval: StrictInt = Field(default=1, ge=1, le=MAX_INTERVAL)
    mode: Literal["fixed", "completion"] = "fixed"
    weekdays: list[JsonWeekday] = Field(default_factory=list, max_length=7)
    overdue: OverdueBehavior = "skip"
    use_working_days: StrictBool = False
    months: list[Annotated[StrictInt, Field(ge=1, le=12)]] = Field(
        default_factory=list, max_length=12
    )
    days_before_end: StrictInt | None = Field(default=None, ge=1, le=27)
    last_day: StrictBool = False
    monthly_weekday: MonthlyWeekday | None = None
    month_days: list[Annotated[StrictInt, Field(ge=1, le=31)]] = Field(
        default_factory=list, max_length=31
    )
    until: CalendarDate | None = None
    remaining: StrictInt | None = Field(default=None, ge=1, le=9999)

    @model_validator(mode="after")
    def valid_schedule(self):
        if self.until and self.remaining:
            raise ValueError("Choose one end condition")
        if self.weekdays and (self.frequency != "week" or self.mode != "fixed"):
            raise ValueError("Weekdays require a fixed weekly schedule")
        if self.use_working_days and (not self.weekdays or self.interval != 1):
            raise ValueError("A working-day schedule requires weekly working days")
        if self.mode != "fixed" and self.overdue != "skip":
            raise ValueError("Overdue options require a fixed schedule")
        if self.months and (self.frequency != "year" or self.mode != "fixed"):
            raise ValueError("Selected months require a fixed yearly schedule")
        self.months = sorted(set(self.months))
        patterns = sum(
            (
                self.last_day,
                bool(self.month_days),
                self.monthly_weekday is not None,
                self.days_before_end is not None,
            )
        )
        if patterns > 1:
            raise ValueError("Choose a single monthly pattern")
        if patterns and (self.frequency != "month" or self.mode != "fixed"):
            raise ValueError("Monthly patterns require a fixed monthly schedule")
        self.month_days = sorted(set(self.month_days))
        self.weekdays = sorted(set(self.weekdays))
        return self


class RecurrencePreview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    recurrence: Recurrence
    scheduled_date: CalendarDate
    anchor_day: StrictInt = Field(ge=1, le=31)


class SchedulePreview(RecurrencePreview):
    due_date: CalendarDate


TagName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30, pattern=DB_TEXT)
]


class TagCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: TagName
    color: WorkspaceColor


class TagUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: TagName | SkipJsonSchema[None] = None
    color: WorkspaceColor | SkipJsonSchema[None] = None

    @model_validator(mode="after")
    def reject_null_fields(self):
        _reject_nulls(self, self.model_fields_set)
        return self


class TagExport(TagCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID


class TagRead(TagExport):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    task_count: int = 0


TAG_QUOTA = 100
TagIds = Annotated[list[UUID], Field(max_length=10)]


def validate_due_time(value):
    if isinstance(value, time):
        return value
    if not isinstance(value, str) or len(value) != 5 or value[2] != ":" or value[:2] > "23":
        raise ValueError("Enter a time in HH:MM format.")
    return time.fromisoformat(value)


DueTime = Annotated[
    time,
    BeforeValidator(validate_due_time),
    WithJsonSchema({"type": "string", "pattern": r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"}),
    PlainSerializer(
        lambda value: value.isoformat(timespec="minutes"), return_type=str, when_used="json"
    ),
]


TimedReminder = Annotated[int, Field(strict=True, ge=0, le=40320)]


class AllDayReminder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days_before: int = Field(strict=True, ge=0, le=1)
    time: str = Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")


Reminder = TimedReminder | AllDayReminder


class TaskCreate(BaseModel):
    tag_ids: TagIds = Field(default_factory=list)
    recurrence: Recurrence | None = None
    model_config = ConfigDict(extra="forbid")

    title: Title
    workspace_id: UUID | None = None
    description: Description = ""
    priority: Priority = "medium"
    due_date: CalendarDate | None = None
    due_time: DueTime | None = None
    reminder: Reminder | None = None

    @model_validator(mode="after")
    def time_requires_date(self):
        if self.due_time is not None and not self.due_date:
            raise ValueError("Choose a due date for this time.")
        return self


class TaskUpdate(BaseModel):
    tag_ids: TagIds | SkipJsonSchema[None] = None
    recurrence: Recurrence | None = None
    scope: Literal["one", "future"] = "one"
    model_config = ConfigDict(extra="forbid")

    workspace_id: UUID | SkipJsonSchema[None] = None
    title: Title | SkipJsonSchema[None] = None
    description: Description | SkipJsonSchema[None] = None
    completed: StrictBool | SkipJsonSchema[None] = None
    priority: Priority | SkipJsonSchema[None] = None
    due_date: CalendarDate | None = None
    due_time: DueTime | None = None
    reminder: Reminder | None = None

    @model_validator(mode="after")
    def reject_null_required_fields(self):
        _reject_nulls(
            self, self.model_fields_set - {"due_date", "due_time", "recurrence", "reminder"}
        )
        return self


class SavedRecurrence(Recurrence):
    """A saved rule includes all defaults, including empty and null options."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class TaskRead(BaseModel):
    tag_ids: list[UUID]
    paused: bool
    resume_on: date | None
    recurrence: SavedRecurrence | None
    series_id: UUID | None
    scheduled_date: date | None
    anchor_day: int | None
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    workspace_id: UUID
    title: str
    description: str
    completed: bool
    completed_at: UTCTimestamp | None
    priority: Priority
    due_date: date | None
    due_time: DueTime | None
    reminder: Reminder | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )
    series_time: DueTime | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )
    created_at: UTCTimestamp
    updated_at: UTCTimestamp


class TaskCounts(BaseModel):
    all: int
    open: int
    active: int
    paused: int
    completed: int
    upcoming: int
    overdue: int
    due_today: int


DEFAULT_PAGE_SIZE = 25
PageNumber = Annotated[int, Field(ge=1, le=1_000_000)]
PageSize = Annotated[int, Field(ge=1, le=100)]


class Page[T](BaseModel):
    items: list[T]
    total: int = Field(ge=0)
    page: PageNumber
    page_size: PageSize


class TaskListQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tag_ids: list[UUID] = Field(default_factory=list, max_length=TAG_QUOTA)
    tag_match: Literal["any", "all", "untagged"] = "any"
    page: PageNumber = 1
    page_size: PageSize = DEFAULT_PAGE_SIZE
    view: TaskView = "all"
    status: TaskStatusFilter = "all"
    priority: PriorityFilter = Field(default_factory=list)
    due: Literal["today", "tomorrow", "week", "month", "none", "custom"] | None = None
    due_from: CalendarDate | None = None
    due_to: CalendarDate | None = None
    task_type: TaskTypeFilter = "all"
    series_status: Literal["active", "paused", "ending", "final"] | None = None
    frequency: Frequency | None = None
    query: SearchQuery = ""
    sort: TaskSort = "newest"
    today: CalendarDate | None = None
    workspace_id: UUID | None = None

    @model_validator(mode="after")
    def validate_range(self):
        if self.tag_ids and self.tag_match == "untagged":
            raise ValueError("Choose tags or untagged tasks.")
        if self.due == "custom":
            if not self.due_from or not self.due_to or self.due_from > self.due_to:
                raise ValueError("Choose a valid date range.")
        elif self.due_from or self.due_to:
            raise ValueError("Date bounds require a custom range.")
        return self

    @property
    def view_key(self) -> str:
        # Named views override the status filter. The API calls today's count due_today.
        if self.view == "today":
            return "due_today"
        return self.status if self.view == "all" else self.view

    @property
    def filtered(self) -> bool:
        return bool(
            self.tag_ids
            or self.tag_match == "untagged"
            or self.priority
            or self.query.strip()
            or self.due
            or self.task_type != "all"
            or self.series_status
            or self.frequency
        )


class FutureTaskValues(TypedDict, total=False):
    workspace_id: UUID
    priority: Priority
    title: str
    description: str
    tag_ids: list[UUID]
    due_time: DueTime | None
    reminder: Reminder | None


class TaskExport(TaskRead):
    future_values: FutureTaskValues | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )


class AccountExport(BaseModel):
    version: Literal[2]
    exported_at: UTCTimestamp
    workspaces: list[WorkspaceExport]
    tags: list[TagExport]
    tasks: list[TaskExport]


class TaskDetail(TaskRead):
    snooze_available: bool | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )
    snoozed_until: UTCTimestamp | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )


class TaskListItem(TaskRead):
    snoozed_until: UTCTimestamp | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )
    reminder_at: UTCTimestamp | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )
    overdue: bool = Field(default=False, exclude_if=lambda value: not value)
    final_occurrence: bool = Field(default=False, exclude_if=lambda value: not value)


class TaskSummary(BaseModel):
    counts: TaskCounts
    refresh_after: float | SkipJsonSchema[None] = Field(
        default=None, exclude_if=lambda value: value is None
    )


class TaskPage(TaskSummary, Page[TaskListItem]):
    pass


class ResourceUsage(BaseModel):
    used: int
    limit: int


class AccountLimits(BaseModel):
    workspaces: ResourceUsage
    tasks: ResourceUsage
    tags: ResourceUsage
    tokens: ResourceUsage


class AccountProfile(BaseModel):
    first_name: str
    last_name: str
    email: str


class AccountUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    first_name: str = Field(default="", max_length=255)
    last_name: str = Field(default="", max_length=255)


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: Password
    new_password: Password


class EmailChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]
    current_password: Password


SidebarView = TaskView | Literal["analytics"]
SIDEBAR_VIEWS = (*get_args(TaskView), "analytics")


class InitializePreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    timezone: str


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)

    email_reminders: bool = Field(default=True, strict=True)
    email_workspace: bool = Field(default=True, strict=True)
    email_priority: bool = Field(default=True, strict=True)
    email_tags: bool = Field(default=False, strict=True)
    email_description: bool = Field(default=False, strict=True)
    default_timed_reminder: TimedReminder | None = None
    default_all_day_reminder: AllDayReminder | None = None
    preferred_workspace_id: UUID | None = None
    theme: Literal["light", "dark", "system"] = "light"
    default_view: TaskView = "all"
    default_sort: TaskSort = "newest"
    default_priority: Priority = "medium"
    default_overdue: OverdueBehavior = "skip"
    working_days: WorkingDays = Field(default_factory=lambda: [0, 1, 2, 3, 4])

    timezone: str = Field(default="UTC", min_length=1, max_length=100)
    week_starts_on: Literal[
        "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"
    ] = "sunday"
    time_format: Literal["12h", "24h"] = "24h"
    date_format: Literal["MMM D, YYYY", "MM/DD/YYYY", "DD/MM/YYYY", "YYYY-MM-DD"] = "MMM D, YYYY"
    list_density: Literal["comfortable", "compact"] = "comfortable"
    show_tags: StrictBool = True
    show_description_preview: StrictBool = True
    sidebar_order: list[SidebarView] = Field(default_factory=lambda: list(SIDEBAR_VIEWS))
    hidden_sidebar_views: list[SidebarView] = Field(default_factory=list, max_length=6)
    hidden_task_counts: list[TaskView] = Field(default_factory=list, max_length=5)

    @field_validator("sidebar_order")
    @classmethod
    def complete_sidebar_order(cls, views: list[str]) -> list[str]:
        if len(views) != len(SIDEBAR_VIEWS) or set(views) != set(SIDEBAR_VIEWS):
            raise ValueError("Include each sidebar view exactly once.")
        return views

    @field_validator("hidden_sidebar_views")
    @classmethod
    def keep_task_view(cls, views: list[str]) -> list[str]:
        if set(get_args(TaskView)).issubset(views):
            raise ValueError("Keep at least one task view in the sidebar.")
        return views

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except ZoneInfoNotFoundError, ValueError:
            raise ValueError("Choose a valid IANA timezone.") from None
        return value


class AccountDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: Password
    confirmation: Literal["DELETE"]


class AccountSession(BaseModel):
    id: str
    browser: str
    device: str
    ip_address: str
    started: UTCTimestamp
    last_access: UTCTimestamp
    current: bool
