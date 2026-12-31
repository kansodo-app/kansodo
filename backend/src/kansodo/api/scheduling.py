from datetime import date
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from kansodo.db.models import Task
from kansodo.recurrence import advance, next_date, next_in_window
from kansodo.schemas import Recurrence


def following_values(task: Task, today: date, *, skip=False) -> dict | None:
    rule = Recurrence.model_validate(task.recurrence)
    if skip and rule.overdue == "auto_skip":
        result = next_in_window(rule, task.scheduled_date, task.anchor_day, today)
        if result is None:
            return None
        due, following_rule = result
    else:
        due = next_date(rule, task.scheduled_date, task.anchor_day, today, skip=skip)
        if due is None:
            return None
        following_rule = advance(rule)
    future = task.future_values or {}
    return {
        "title": task.title,
        "description": task.description,
        "priority": task.priority,
        "tag_ids": task.tag_ids,
        "reminder": task.reminder,
        **future,
        "workspace_id": UUID(str(future.get("workspace_id", task.workspace_id))),
        "due_time": task.series_time,
        "due_date": due,
        "scheduled_date": due,
        "anchor_day": task.anchor_day,
        "recurrence": following_rule.model_dump(mode="json"),
        "series_id": task.series_id,
    }


def skip_current(session: Session, task: Task, today: date, *, until: date | None = None) -> None:
    # The final skip removes the row, other skips reuse it. Neither is a manual edit.
    session.execute(text("SELECT set_config('kansodo.skip_id', :id, true)"), {"id": str(task.id)})
    # Reuse the transaction-local marker across a backlog for this row. Flush
    # each transition so the trigger still records every skipped occurrence.
    while True:
        values = following_values(task, today, skip=True)
        if not values:
            session.delete(task)
            session.flush()
            break
        for key, value in values.items():
            # A skip reuses this task. Replacing unchanged links would issue
            # an UPDATE for every tag on every date in a backlog.
            if key == "tag_ids" and value == task.tag_ids:
                continue
            setattr(task, key, value)
        task.future_values = None
        session.flush()
        if until is None or task.due_date >= until:
            break
    session.execute(text("SELECT set_config('kansodo.skip_id', '', true)"))
