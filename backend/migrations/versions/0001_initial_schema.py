import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workspaces",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("color", sa.String(10), nullable=False),
        sa.Column("icon", sa.String(16), nullable=False, server_default="folder"),
        sa.Column("is_primary", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "color IN ('sage', 'terracotta', 'sand', 'lavender', 'slate', 'ocean', 'rose', 'peach', 'mint', 'plum', 'marigold', 'teal', 'indigo')",
            name="ck_workspaces_color",
        ),
        sa.CheckConstraint(
            "icon IN ('folder', 'briefcase', 'home', 'book', 'code', 'heart', 'fitness', 'travel', 'goals', 'ideas', 'music', 'camera', 'coffee', 'nature', 'shopping', 'art')",
            name="ck_workspaces_icon",
        ),
        sa.UniqueConstraint("id", "owner_id", name="uq_workspaces_id_owner"),
    )
    op.create_index(
        "uq_workspaces_owner_name",
        "workspaces",
        ["owner_id", sa.text("lower(name)")],
        unique=True,
    )
    op.create_index(
        "uq_workspaces_owner_primary",
        "workspaces",
        ["owner_id"],
        unique=True,
        postgresql_where=sa.text("is_primary"),
    )
    op.create_table(
        "tasks",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_id", sa.String(255), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("completed", sa.Boolean(), nullable=False),
        sa.Column("priority", sa.String(10), nullable=False),
        sa.Column("due_date", sa.Date(), nullable=True),
        sa.Column("due_time", sa.Time()),
        sa.Column("reminder", sa.JSON()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("generated", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("paused", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("paused_at", sa.DateTime(timezone=True)),
        sa.Column("timer_start", sa.DateTime(timezone=True)),
        sa.Column("missed_through", sa.Date()),
        sa.Column("resume_on", sa.Date()),
        sa.Column("series_id", sa.Uuid()),
        sa.Column("recurrence", sa.JSON(none_as_null=True)),
        sa.Column("scheduled_date", sa.Date()),
        sa.Column("anchor_day", sa.Integer()),
        sa.Column("future_values", sa.JSON(none_as_null=True)),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("id", "owner_id", name="uq_tasks_id_owner"),
        sa.CheckConstraint(
            "due_time IS NULL OR due_date IS NOT NULL", name="ck_tasks_time_requires_date"
        ),
        sa.CheckConstraint("priority IN ('low', 'medium', 'high')", name="ck_tasks_priority"),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(
            ["workspace_id", "owner_id"],
            ["workspaces.id", "workspaces.owner_id"],
            name="fk_tasks_workspace_owner",
        ),
    )
    op.create_index(
        "uq_tasks_open_series",
        "tasks",
        ["series_id"],
        unique=True,
        postgresql_where=sa.text("NOT completed"),
    )
    op.create_index("ix_tasks_owner_created", "tasks", ["owner_id", "created_at"])
    op.create_index("ix_tasks_workspace_created", "tasks", ["workspace_id", "created_at"])
    op.create_table(
        "tags",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False),
        sa.Column("name", sa.String(30), nullable=False),
        sa.Column("color", sa.String(10), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("id", "owner_id", name="uq_tags_id_owner"),
    )
    op.create_index("uq_tags_owner_name", "tags", ["owner_id", sa.text("lower(name)")], unique=True)
    op.create_table(
        "task_tags",
        sa.Column("task_id", sa.Uuid(), primary_key=True),
        sa.Column("tag_id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["task_id", "owner_id"], ["tasks.id", "tasks.owner_id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["tag_id", "owner_id"], ["tags.id", "tags.owner_id"], ondelete="CASCADE"
        ),
    )
    op.create_index("ix_task_tags_tag", "task_tags", ["tag_id", "task_id"])
    # Undo deletes and reinserts tasks. Retain the dispatch record independently.
    op.create_table(
        "reminder_deliveries",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False),
        sa.Column("task_id", sa.Uuid(), nullable=False),
        sa.Column("occurrence", sa.Date(), nullable=False),
        sa.Column("original_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("scheduled_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("next_attempt", sa.DateTime(timezone=True)),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("receipt", sa.Uuid(), nullable=False, unique=True),
        sa.Column("sent_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint(
            "owner_id", "task_id", "occurrence", "original_at", name="uq_reminder_schedule"
        ),
    )
    op.create_index(
        "ix_reminder_due",
        "reminder_deliveries",
        ["next_attempt"],
        postgresql_where=sa.text("next_attempt IS NOT NULL"),
    )
    op.create_table(
        "account_preferences",
        sa.Column("owner_id", sa.String(255), primary_key=True),
        sa.Column("preferred_workspace_id", sa.Uuid(), nullable=True),
        sa.Column("default_view", sa.String(10), nullable=False),
        sa.Column("default_sort", sa.String(10), nullable=False),
        sa.Column("default_priority", sa.String(10), nullable=False),
        sa.Column("timezone", sa.String(100), nullable=False),
        sa.Column("email_reminders", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("email_workspace", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("email_priority", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("email_tags", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("email_description", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("default_timed_reminder", sa.Integer()),
        sa.Column("default_all_day_reminder", sa.JSON()),
        sa.Column("default_overdue", sa.String(10), nullable=False),
        sa.Column("working_days", sa.JSON(), nullable=False),
        sa.Column("week_starts_on", sa.String(9), nullable=False),
        sa.Column("date_format", sa.String(20), nullable=False),
        sa.Column("time_format", sa.String(3), nullable=False, server_default="24h"),
        sa.Column("list_density", sa.String(11), nullable=False),
        sa.Column("show_tags", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("show_description_preview", sa.Boolean(), nullable=False),
        sa.Column("theme", sa.String(6), nullable=False, server_default="light"),
        sa.Column(
            "hidden_sidebar_views", sa.JSON(), nullable=False, server_default=sa.text("'[]'::json")
        ),
        sa.Column(
            "hidden_task_counts", sa.JSON(), nullable=False, server_default=sa.text("'[]'::json")
        ),
        sa.Column(
            "sidebar_order",
            sa.JSON(),
            nullable=False,
            server_default=sa.text(
                """'["all", "today", "upcoming", "overdue", "completed", "analytics"]'::json"""
            ),
        ),
        sa.ForeignKeyConstraint(
            ["preferred_workspace_id", "owner_id"],
            ["workspaces.id", "workspaces.owner_id"],
            name="fk_preferences_preferred_workspace_owner",
        ),
        sa.CheckConstraint("theme IN ('light', 'dark', 'system')", name="ck_preferences_theme"),
        sa.CheckConstraint(
            "default_view IN ('all', 'today', 'upcoming', 'overdue', 'completed')",
            name="account_preferences_default_view_check",
        ),
        sa.CheckConstraint("default_sort IN ('newest', 'due', 'priority')"),
        sa.CheckConstraint("default_priority IN ('low', 'medium', 'high')"),
        sa.CheckConstraint(
            "week_starts_on IN ('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday')",
            name="ck_preferences_week_start",
        ),
        sa.CheckConstraint(
            "date_format IN ('MMM D, YYYY', 'MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD')",
            name="ck_preferences_date_format",
        ),
        sa.CheckConstraint("time_format IN ('12h', '24h')", name="ck_preferences_time_format"),
        sa.CheckConstraint(
            "list_density IN ('comfortable', 'compact')", name="ck_preferences_list_density"
        ),
    )
    op.create_table("deleted_accounts", sa.Column("owner_id", sa.String(255), primary_key=True))
    op.create_table(
        "account_deletions",
        sa.Column("operation_id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False, unique=True),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("state", sa.String(24), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("lease_id", sa.Uuid()),
        sa.Column("last_error_code", sa.String(40)),
        sa.CheckConstraint(
            "(source = 'self_service' AND state IN ('authorizing','authorized','review')) OR "
            "(source = 'admin_event' AND state IN ('verifying_absence','review'))",
            name="ck_account_deletion_state",
        ),
    )
    op.create_index(
        "ix_account_deletions_next_attempt_at", "account_deletions", ["next_attempt_at"]
    )
    op.create_table(
        "task_undo",
        sa.Column("owner_id", sa.String(255), primary_key=True),
        sa.Column("token", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("expected", sa.JSON(), nullable=False),
        sa.Column("activity_mark", sa.BigInteger(), nullable=False),
    )
    op.create_index("ix_task_undo_created_at", "task_undo", ["created_at"])
    op.create_table(
        "task_activity",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False),
        sa.Column("task_id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("priority", sa.String(10), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "recorded_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("due_date", sa.Date()),
        sa.Column("due_time", sa.Time()),
        sa.Column("previous_due", sa.Date()),
        sa.Column("previous_due_time", sa.Time()),
        sa.Column("completed", sa.Boolean(), nullable=False),
        sa.Column("series_id", sa.Uuid()),
        sa.Column("active_seconds", sa.Float()),
        sa.Column("on_time", sa.Boolean()),
    )
    op.create_index("ix_activity_owner_time", "task_activity", ["owner_id", "occurred_at"])
    op.create_index("ix_activity_series", "task_activity", ["owner_id", "series_id", "occurred_at"])
    # Match the reminder worker's local_instant for both current and historical deadlines.
    op.execute("""
        CREATE FUNCTION task_deadline(wall timestamp, zone_name text) RETURNS timestamptz
        LANGUAGE plpgsql STABLE STRICT PARALLEL SAFE AS $$
        DECLARE
            candidate timestamptz;
            resolved timestamp;
            low integer := 0;
            high integer;
            mid integer;
            probe timestamp;
        BEGIN
            -- Yesterday's offset selects the first occurrence of a repeated clock time.
            -- Use 24 elapsed hours regardless of the database session's timezone.
            candidate := timezone(zone_name, wall - interval '1 day') + interval '24 hours';
            IF timezone(zone_name, candidate) = wall THEN
                RETURN candidate;
            END IF;

            candidate := timezone(zone_name, wall);
            resolved := timezone(zone_name, candidate);
            IF resolved = wall THEN
                RETURN candidate;
            END IF;

            -- PostgreSQL shifts a nonexistent time by the size of the gap. Find the
            -- first valid minute instead, including when the gap is not a full hour.
            high := ceil(extract(epoch FROM resolved - wall) / 60);
            WHILE high - low > 1 LOOP
                mid := (low + high) / 2;
                probe := wall + mid * interval '1 minute';
                IF timezone(zone_name, timezone(zone_name, probe)) = probe THEN
                    high := mid;
                ELSE
                    low := mid;
                END IF;
            END LOOP;
            RETURN timezone(zone_name, wall + high * interval '1 minute');
        END;
        $$
    """)
    # Changes to tasks and their event history commit or roll back together.
    op.execute("""
        CREATE FUNCTION record_task_activity() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE
            moment timestamptz := clock_timestamp();
            action text;
            zone text;
            resumed timestamptz;
            skipping boolean := COALESCE(current_setting('kansodo.skip_id',true),'') = OLD.id::text;
        BEGIN
            IF TG_OP = 'DELETE' OR skipping THEN
                INSERT INTO task_activity (owner_id,task_id,workspace_id,priority,kind,occurred_at,created_at,due_date,due_time,completed,series_id)
                VALUES (OLD.owner_id,OLD.id,OLD.workspace_id,OLD.priority,
                    CASE WHEN skipping THEN 'skipped' ELSE 'deleted' END,
                    moment,OLD.created_at,OLD.due_date,OLD.due_time,OLD.completed,OLD.series_id);
                IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
            END IF;

            IF NEW.series_id IS NOT NULL OR OLD.paused OR NEW.completed THEN
                zone := COALESCE((SELECT timezone FROM account_preferences WHERE owner_id=NEW.owner_id),'UTC');
            END IF;

            IF TG_OP = 'INSERT' OR skipping THEN
                IF skipping THEN
                    NEW.generated := true;
                    NEW.timer_start := moment;
                END IF;
                INSERT INTO task_activity (owner_id,task_id,workspace_id,priority,kind,occurred_at,created_at,due_date,due_time,completed,series_id)
                VALUES (NEW.owner_id,NEW.id,NEW.workspace_id,NEW.priority,
                    CASE WHEN NEW.generated THEN 'generated' ELSE 'created' END,
                    CASE WHEN skipping THEN moment ELSE NEW.created_at END,NEW.created_at,NEW.due_date,NEW.due_time,false,NEW.series_id);
            ELSE
                IF NEW.paused AND NOT OLD.paused THEN
                    NEW.paused_at := moment;
                    action := 'paused';
                ELSIF OLD.paused AND NOT NEW.paused THEN
                    resumed := LEAST(moment,OLD.resume_on::timestamp AT TIME ZONE zone);
                    -- Only subtract the portion of a break after the clock started.
                    NEW.timer_start := GREATEST(COALESCE(OLD.timer_start,OLD.created_at),
                        CASE WHEN OLD.generated THEN OLD.due_date::timestamp AT TIME ZONE zone END);
                    NEW.timer_start := NEW.timer_start
                        + GREATEST(interval '0',resumed-GREATEST(OLD.paused_at,NEW.timer_start));
                    NEW.paused_at := NULL;
                    action := 'resumed';
                END IF;
                IF OLD.series_id IS NOT NULL AND NEW.series_id IS NULL AND NOT OLD.completed THEN
                    action := 'stopped';
                ELSIF NEW.recurrence::jsonb IS DISTINCT FROM OLD.recurrence::jsonb AND NEW.series_id IS NOT NULL THEN
                    action := 'schedule_changed';
                ELSIF action IS NULL AND (NEW.due_date IS DISTINCT FROM OLD.due_date OR NEW.due_time IS DISTINCT FROM OLD.due_time) THEN
                    action := CASE WHEN NEW.series_id IS NOT NULL AND NEW.scheduled_date IS DISTINCT FROM OLD.scheduled_date
                        THEN 'schedule_changed' ELSE 'rescheduled' END;
                END IF;
                IF action IS NOT NULL THEN
                    INSERT INTO task_activity (owner_id,task_id,workspace_id,priority,kind,occurred_at,created_at,due_date,due_time,previous_due,previous_due_time,completed,series_id)
                    VALUES (NEW.owner_id,NEW.id,NEW.workspace_id,NEW.priority,action,
                        CASE WHEN action='resumed' THEN resumed ELSE moment END,
                        NEW.created_at,NEW.due_date,NEW.due_time,OLD.due_date,OLD.due_time,NEW.completed,COALESCE(NEW.series_id,OLD.series_id));
                END IF;
            END IF;

            IF (TG_OP = 'INSERT' AND NEW.completed) OR
               (TG_OP = 'UPDATE' AND NEW.completed IS DISTINCT FROM OLD.completed) THEN
                action := CASE WHEN NEW.completed THEN 'completed' ELSE 'reopened' END;
                NEW.completed_at := CASE WHEN NEW.completed THEN moment END;
                INSERT INTO task_activity (owner_id,task_id,workspace_id,priority,kind,occurred_at,created_at,due_date,due_time,completed,series_id,active_seconds,on_time)
                VALUES (NEW.owner_id,NEW.id,NEW.workspace_id,NEW.priority,action,moment,
                    NEW.created_at,NEW.due_date,NEW.due_time,NEW.completed,NEW.series_id,
                    GREATEST(0, EXTRACT(epoch FROM moment-GREATEST(COALESCE(NEW.timer_start,NEW.created_at),
                        CASE WHEN NEW.generated AND NEW.series_id IS NOT NULL THEN NEW.due_date::timestamp AT TIME ZONE zone END))),
                    CASE WHEN NEW.completed AND NEW.due_time IS NOT NULL
                            THEN moment <= task_deadline(NEW.due_date + NEW.due_time, zone)
                         WHEN NEW.completed THEN timezone(zone, moment)::date <= NEW.due_date END);
            END IF;
            RETURN NEW;
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER task_activity_log BEFORE INSERT OR UPDATE OF completed, due_date, due_time, paused, recurrence, scheduled_date OR DELETE ON tasks
        FOR EACH ROW EXECUTE FUNCTION record_task_activity()
    """)

    op.create_table(
        "personal_tokens",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False, index=True),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("permission", sa.String(5), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False, unique=True),
        sa.Column("suffix", sa.String(4), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
        sa.Column("last_used_at", sa.DateTime(timezone=True)),
        sa.Column("last_used_ip", sa.String(45)),
        sa.Column("workspace_ids", sa.JSON()),
        sa.Column("ip_allowlist", sa.JSON()),
        sa.CheckConstraint("permission IN ('read','write','full')", name="ck_token_permission"),
    )
    op.create_table(
        "token_activity",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("owner_id", sa.String(255), nullable=False),
        sa.Column("token_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("method", sa.String(8), nullable=False),
        sa.Column("endpoint", sa.String(160), nullable=False),
        sa.Column("status", sa.Integer(), nullable=False),
        sa.Column("ip", sa.String(45)),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("duration_ms", sa.Integer()),
    )
    op.create_index("ix_token_activity_owner_id", "token_activity", ["owner_id", "id"])

    op.create_table(
        "token_usage",
        sa.Column("owner_id", sa.String(255), primary_key=True),
        sa.Column("bucket", sa.DateTime(timezone=True), primary_key=True),
        sa.Column("token_id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("requests", sa.Integer(), nullable=False),
        sa.Column("failures", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("endpoints", JSONB(), nullable=False, server_default="{}"),
        sa.Column("durations", JSONB(), nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT FROM account_deletions)")):
        raise RuntimeError("Cannot downgrade while account deletions are pending")
    op.drop_table("account_deletions")
    op.drop_table("reminder_deliveries")
    op.drop_table("token_usage")
    op.drop_table("token_activity")
    op.drop_table("personal_tokens")
    op.execute("DROP TRIGGER task_activity_log ON tasks")
    op.execute("DROP FUNCTION record_task_activity()")
    op.execute("DROP FUNCTION task_deadline(timestamp, text)")
    op.drop_table("task_undo")
    op.drop_table("task_activity")
    op.drop_table("deleted_accounts")
    op.drop_table("account_preferences")
    op.drop_table("task_tags")
    op.drop_table("tags")
    op.drop_table("tasks")
    op.drop_table("workspaces")
