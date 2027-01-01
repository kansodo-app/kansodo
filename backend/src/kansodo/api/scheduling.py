from datetime import date
from itertools import batched
from uuid import UUID

from sqlalchemy import text, update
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
    values = following_values(task, today, skip=True)
    if not values:
        session.delete(task)
        session.flush()
    else:
        for key, value in values.items():
            if key == "tag_ids" and value == task.tag_ids:
                continue
            setattr(task, key, value)
        task.future_values = None
        session.flush()
        if until is not None and task.due_date < until:
            _advance_backlog(session, task, until)
    session.execute(text("SELECT set_config('kansodo.skip_id', '', true)"))


def _advance_backlog(session: Session, task: Task, until: date) -> None:
    # The first skip already applied one-off overrides. Only dates and the
    # remaining count change now. Keep one trigger execution per occurrence,
    # but let psycopg pipeline the updates instead of flushing one at a time.
    def transitions():
        rule = Recurrence.model_validate(task.recurrence)
        due = task.scheduled_date
        while due < until:
            due = next_date(rule, due, task.anchor_day, due)
            if due is None:
                return
            values = {"due_date": due, "scheduled_date": due}
            if rule.remaining is not None:
                rule = advance(rule)
                values["recurrence"] = rule.model_dump(mode="json")
            yield values

    statement = update(Task.__table__).where(Task.id == task.id)
    last = task.due_date
    for batch in batched(transitions(), 250, strict=False):
        session.connection().execute(statement, list(batch))
        last = batch[-1]["due_date"]
    if last < until:
        # The series ended before today. Record the final skip via DELETE.
        session.delete(task)
        session.flush()
    else:
        session.expire(task)
