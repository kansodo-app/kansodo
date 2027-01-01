from datetime import UTC, date, datetime, time
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    CheckConstraint,
    DateTime,
    FetchedValue,
    ForeignKeyConstraint,
    Identity,
    Index,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from kansodo.db.engine import Base


def utc_now() -> datetime:
    return datetime.now(UTC)


class Workspace(Base):
    __tablename__ = "workspaces"
    __table_args__ = (
        CheckConstraint(
            "color IN ('sage', 'terracotta', 'sand', 'lavender', 'slate', 'ocean', 'rose', 'peach', 'mint', 'plum', 'marigold', 'teal', 'indigo')",
            name="ck_workspaces_color",
        ),
        CheckConstraint(
            "icon IN ('folder', 'briefcase', 'home', 'book', 'code', 'heart', 'fitness', 'travel', 'goals', 'ideas', 'music', 'camera', 'coffee', 'nature', 'shopping', 'art')",
            name="ck_workspaces_icon",
        ),
        UniqueConstraint("id", "owner_id", name="uq_workspaces_id_owner"),
        Index("uq_workspaces_owner_name", "owner_id", func.lower(text("name")), unique=True),
        Index(
            "uq_workspaces_owner_primary",
            "owner_id",
            unique=True,
            postgresql_where=text("is_primary"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(60))
    color: Mapped[str] = mapped_column(String(10), default="sage")
    icon: Mapped[str] = mapped_column(String(16), default="folder", server_default="folder")
    is_primary: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class Tag(Base):
    __tablename__ = "tags"
    __table_args__ = (
        UniqueConstraint("id", "owner_id", name="uq_tags_id_owner"),
        Index("uq_tags_owner_name", "owner_id", func.lower(text("name")), unique=True),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(30))
    color: Mapped[str] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class TaskTag(Base):
    __tablename__ = "task_tags"
    __table_args__ = (
        ForeignKeyConstraint(
            ["task_id", "owner_id"], ["tasks.id", "tasks.owner_id"], ondelete="CASCADE"
        ),
        ForeignKeyConstraint(
            ["tag_id", "owner_id"], ["tags.id", "tags.owner_id"], ondelete="CASCADE"
        ),
        Index("ix_task_tags_tag", "tag_id", "task_id"),
    )
    task_id: Mapped[UUID] = mapped_column(primary_key=True)
    tag_id: Mapped[UUID] = mapped_column(primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(255))
    position: Mapped[int]


class Task(Base):
    __tablename__ = "tasks"
    # Read the activity trigger's timestamp via RETURNING while still locked.
    __mapper_args__ = {"eager_defaults": True}
    __table_args__ = (
        UniqueConstraint("id", "owner_id", name="uq_tasks_id_owner"),
        CheckConstraint(
            "due_time IS NULL OR due_date IS NOT NULL", name="ck_tasks_time_requires_date"
        ),
        CheckConstraint("priority IN ('low', 'medium', 'high')", name="ck_tasks_priority"),
        Index(
            "uq_tasks_open_series",
            "series_id",
            unique=True,
            postgresql_where=text("NOT completed"),
        ),
        Index("ix_tasks_owner_created", "owner_id", "created_at"),
        Index("ix_tasks_workspace_created", "workspace_id", "created_at"),
        ForeignKeyConstraint(
            ["workspace_id", "owner_id"],
            ["workspaces.id", "workspaces.owner_id"],
            name="fk_tasks_workspace_owner",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[str] = mapped_column(String(255))
    workspace_id: Mapped[UUID]
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    tag_links: Mapped[list[TaskTag]] = relationship(
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by=TaskTag.position,
    )

    @property
    def tag_ids(self) -> list[str]:
        # Use strings so one-occurrence overrides are JSON serializable.
        return [str(link.tag_id) for link in self.tag_links]

    @tag_ids.setter
    def tag_ids(self, ids):
        self.tag_links = [TaskTag(tag_id=UUID(str(key)), position=i) for i, key in enumerate(ids)]

    generated: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    paused_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    timer_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    missed_through: Mapped[date | None]
    paused: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    resume_on: Mapped[date | None]
    series_id: Mapped[UUID | None]
    recurrence: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    scheduled_date: Mapped[date | None]
    anchor_day: Mapped[int | None]
    future_values: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue(), server_onupdate=FetchedValue()
    )
    completed: Mapped[bool] = mapped_column(default=False)
    priority: Mapped[str] = mapped_column(String(10), default="medium")
    reminder: Mapped[int | dict | None] = mapped_column(JSON(none_as_null=True))
    due_date: Mapped[date | None]
    due_time: Mapped[time | None]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )

    @property
    def series_time(self) -> time | None:
        return series_time(self.recurrence, self.future_values, self.due_time)


def series_time(
    recurrence: dict | None, future_values: dict | None, due_time: time | None
) -> time | None:
    if not recurrence:
        return None
    # A single occurrence can also override a series that has no time.
    value = (future_values or {}).get("due_time", due_time)
    return time.fromisoformat(value) if isinstance(value, str) else value


class TaskUndo(Base):
    __tablename__ = "task_undo"

    owner_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    token: Mapped[UUID]
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, index=True
    )
    snapshot: Mapped[dict] = mapped_column(JSON)
    expected: Mapped[dict] = mapped_column(JSON)
    activity_mark: Mapped[int] = mapped_column(BigInteger)


class TaskActivity(Base):
    __tablename__ = "task_activity"
    __table_args__ = (
        Index("ix_activity_owner_time", "owner_id", "occurred_at"),
        Index("ix_activity_series", "owner_id", "series_id", "occurred_at"),
    )
    series_id: Mapped[UUID | None]

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(255))
    active_seconds: Mapped[float | None]
    on_time: Mapped[bool | None]
    task_id: Mapped[UUID]
    workspace_id: Mapped[UUID]
    priority: Mapped[str] = mapped_column(String(10))
    kind: Mapped[str] = mapped_column(String(16))
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    due_date: Mapped[date | None]
    due_time: Mapped[time | None]
    previous_due: Mapped[date | None]
    previous_due_time: Mapped[time | None]
    completed: Mapped[bool]


class AccountPreferences(Base):
    __tablename__ = "account_preferences"
    __table_args__ = (
        ForeignKeyConstraint(
            ["preferred_workspace_id", "owner_id"],
            ["workspaces.id", "workspaces.owner_id"],
            name="fk_preferences_preferred_workspace_owner",
        ),
        CheckConstraint("time_format IN ('12h', '24h')", name="ck_preferences_time_format"),
        CheckConstraint("default_view IN ('all', 'today', 'upcoming', 'overdue', 'completed')"),
        CheckConstraint("theme IN ('light', 'dark', 'system')", name="ck_preferences_theme"),
        CheckConstraint("default_sort IN ('newest', 'due', 'priority')"),
        CheckConstraint("default_priority IN ('low', 'medium', 'high')"),
        CheckConstraint(
            "week_starts_on IN ('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday')",
            name="ck_preferences_week_start",
        ),
        CheckConstraint(
            "date_format IN ('MMM D, YYYY', 'MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD')",
            name="ck_preferences_date_format",
        ),
        CheckConstraint(
            "list_density IN ('comfortable', 'compact')", name="ck_preferences_list_density"
        ),
    )

    owner_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    email_reminders: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    email_workspace: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    email_priority: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    email_tags: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    email_description: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    default_timed_reminder: Mapped[int | None]
    default_all_day_reminder: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    preferred_workspace_id: Mapped[UUID | None]
    theme: Mapped[str] = mapped_column(String(6), default="light", server_default="light")
    default_view: Mapped[str] = mapped_column(String(10), default="all")
    default_sort: Mapped[str] = mapped_column(String(10), default="newest")
    default_priority: Mapped[str] = mapped_column(String(10), default="medium")
    timezone: Mapped[str] = mapped_column(String(100), default="UTC")
    default_overdue: Mapped[str] = mapped_column(String(10), default="skip")
    working_days: Mapped[list[int]] = mapped_column(JSON, default=lambda: [0, 1, 2, 3, 4])
    week_starts_on: Mapped[str] = mapped_column(String(9), default="sunday")
    time_format: Mapped[str] = mapped_column(String(3), default="24h", server_default="24h")
    date_format: Mapped[str] = mapped_column(String(20), default="MMM D, YYYY")
    list_density: Mapped[str] = mapped_column(String(11), default="comfortable")
    show_tags: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    show_description_preview: Mapped[bool] = mapped_column(default=True)
    sidebar_order: Mapped[list[str]] = mapped_column(
        JSON,
        server_default=text(
            """'["all", "today", "upcoming", "overdue", "completed", "analytics"]'::json"""
        ),
    )
    hidden_sidebar_views: Mapped[list[str]] = mapped_column(
        JSON, default=list, server_default=text("'[]'::json")
    )
    hidden_task_counts: Mapped[list[str]] = mapped_column(
        JSON, default=list, server_default=text("'[]'::json")
    )


class DeletedAccount(Base):
    """Reject unexpired access tokens and concurrent writes after account deletion."""

    __tablename__ = "deleted_accounts"

    owner_id: Mapped[str] = mapped_column(String(255), primary_key=True)


class PersonalToken(Base):
    __tablename__ = "personal_tokens"
    __table_args__ = (
        CheckConstraint("permission IN ('read','write','full')", name="ck_token_permission"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[str] = mapped_column(String(255), index=True)
    name: Mapped[str] = mapped_column(String(60))
    permission: Mapped[str] = mapped_column(String(5))
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    suffix: Mapped[str] = mapped_column(String(4))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_used_ip: Mapped[str | None] = mapped_column(String(45))
    ip_allowlist: Mapped[list[str] | None] = mapped_column(JSON(none_as_null=True))
    # NULL grants all workspaces. Removed IDs must never expand access.
    workspace_ids: Mapped[list[str] | None] = mapped_column(JSON(none_as_null=True))


class TokenActivity(Base):
    __tablename__ = "token_activity"
    __table_args__ = (Index("ix_token_activity_owner_id", "owner_id", "id"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(255))
    token_id: Mapped[UUID]
    name: Mapped[str] = mapped_column(String(60))
    method: Mapped[str] = mapped_column(String(8))
    endpoint: Mapped[str] = mapped_column(String(160))
    status: Mapped[int]
    ip: Mapped[str | None] = mapped_column(String(45))
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int | None]


class TokenUsage(Base):
    __tablename__ = "token_usage"

    owner_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    bucket: Mapped[datetime] = mapped_column(DateTime(timezone=True), primary_key=True)
    token_id: Mapped[UUID] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(60))
    requests: Mapped[int]
    failures: Mapped[int] = mapped_column(server_default="0")
    endpoints: Mapped[dict[str, int]] = mapped_column(JSONB, server_default="{}")
    durations: Mapped[dict[str, int]] = mapped_column(JSONB, server_default="{}")


class ReminderDelivery(Base):
    __tablename__ = "reminder_deliveries"
    __table_args__ = (
        UniqueConstraint(
            "owner_id", "task_id", "occurrence", "original_at", name="uq_reminder_schedule"
        ),
        Index("ix_reminder_due", "next_attempt", postgresql_where=text("next_attempt IS NOT NULL")),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[str] = mapped_column(String(255))
    task_id: Mapped[UUID]
    occurrence: Mapped[date]
    original_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    scheduled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    next_attempt: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16))
    attempts: Mapped[int] = mapped_column(default=0)
    receipt: Mapped[UUID] = mapped_column(default=uuid4, unique=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AccountDeletion(Base):
    """Every row blocks access, including during retries and operator review."""

    __tablename__ = "account_deletions"
    __table_args__ = (
        CheckConstraint(
            "(source = 'self_service' AND state IN ('authorizing','authorized','review')) OR "
            "(source = 'admin_event' AND state IN ('verifying_absence','review'))",
            name="ck_account_deletion_state",
        ),
    )
    operation_id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[str] = mapped_column(String(255), unique=True)
    source: Mapped[str] = mapped_column(String(16))
    state: Mapped[str] = mapped_column(String(24))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )
    next_attempt_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, index=True
    )
    attempts: Mapped[int] = mapped_column(default=0)
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    lease_id: Mapped[UUID | None]
    last_error_code: Mapped[str | None] = mapped_column(String(40))
