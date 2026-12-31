from datetime import date
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from kansodo.db.models import Todo
from kansodo.recurrence import advance, next_date, next_in_window
from kansodo.schemas import Recurrence


def following_values(todo: Todo, today: date, *, skip=False) -> dict | None:
    rule = Recurrence.model_validate(todo.recurrence)
    if skip and rule.overdue == "auto_skip":
        result = next_in_window(rule, todo.scheduled_date, todo.anchor_day, today)
        if result is None:
            return None
        due, following_rule = result
    else:
        due = next_date(rule, todo.scheduled_date, todo.anchor_day, today, skip=skip)
        if due is None:
            return None
        following_rule = advance(rule)
    future = todo.future_values or {}
    return {
        "title": todo.title,
        "description": todo.description,
        "priority": todo.priority,
        "tag_ids": todo.tag_ids,
        "reminder": todo.reminder,
        **future,
        "workspace_id": UUID(str(future.get("workspace_id", todo.workspace_id))),
        "due_time": todo.series_time,
        "due_date": due,
        "scheduled_date": due,
        "anchor_day": todo.anchor_day,
        "recurrence": following_rule.model_dump(mode="json"),
        "series_id": todo.series_id,
    }


def skip_current(session: Session, todo: Todo, today: date, *, until: date | None = None) -> None:
    # The final skip removes the row, other skips reuse it. Neither is a manual edit.
    session.execute(text("SELECT set_config('kansodo.skip_id', :id, true)"), {"id": str(todo.id)})
    # Reuse the transaction-local marker across a backlog for this row. Flush
    # each transition so the trigger still records every skipped occurrence.
    while True:
        values = following_values(todo, today, skip=True)
        if not values:
            session.delete(todo)
            session.flush()
            break
        for key, value in values.items():
            # A skip reuses this task. Replacing unchanged links would issue
            # an UPDATE for every tag on every date in a backlog.
            if key == "tag_ids" and value == todo.tag_ids:
                continue
            setattr(todo, key, value)
        todo.future_values = None
        session.flush()
        if until is None or todo.due_date >= until:
            break
    session.execute(text("SELECT set_config('kansodo.skip_id', '', true)"))
