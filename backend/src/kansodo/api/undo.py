import json
from collections.abc import Callable
from datetime import timedelta
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, func, or_, select, text
from sqlalchemy.orm import Session

from kansodo.db.models import TaskActivity, TaskUndo, Todo, TodoTag, utc_now

# Allow for network delays around the five-second toast.
UNDO_TTL = timedelta(seconds=30)


def capture_undo(session: Session, todo: Todo, token: UUID | None) -> TaskUndo | None:
    if token is None:
        return None
    if todo.id is None:
        # New tasks have no prior state or history. save_undo records their
        # server-generated ID and version after the insert.
        return TaskUndo(owner_id=todo.owner_id, token=token, snapshot={}, activity_mark=0)
    session.flush()
    # Include trigger-managed timestamps and one-occurrence overrides.
    snapshot = session.scalar(
        select(func.to_jsonb(Todo.__table__.table_valued())).where(Todo.id == todo.id)
    )
    snapshot["tag_ids"] = todo.tag_ids
    return TaskUndo(
        owner_id=todo.owner_id,
        token=token,
        snapshot=snapshot,
        activity_mark=session.scalar(select(func.max(TaskActivity.id))) or 0,
    )


def versions(session: Session, owner: str, ids: list[UUID]) -> dict:
    # PostgreSQL changes xmin on every write, including edits to the successor.
    rows = session.execute(
        select(Todo.id, text("xmin::text")).where(Todo.owner_id == owner, Todo.id.in_(ids))
    )
    return {str(key): version for key, version in rows}


def save_undo(session: Session, entry: TaskUndo | None, todo: Todo, successor: Todo | None = None):
    if entry is None:
        return
    session.flush()
    ids = [todo.id]
    if successor:
        ids.append(successor.id)
    entry.expected = versions(session, entry.owner_id, ids)
    session.execute(
        delete(TaskUndo).where(
            or_(TaskUndo.owner_id == entry.owner_id, TaskUndo.created_at < utc_now() - UNDO_TTL)
        )
    )
    session.add(entry)


def active_undo(session: Session, owner: str) -> TaskUndo | None:
    entry = session.get(TaskUndo, owner)
    if entry and entry.created_at >= utc_now() - UNDO_TTL:
        return entry
    return None


def restore_task(session: Session, owner: str, token: UUID, check_quota: Callable[[], None]):
    entry = active_undo(session, owner)
    if not entry or entry.token != token:
        raise HTTPException(409, "This action can no longer be undone.")
    ids = [UUID(key) for key in entry.expected]
    if not ids:
        # The last skip removed the row. Ensure it is still absent.
        ids = [UUID(entry.snapshot["id"])]
    # An automatic final skip can also remove a newly created task. Keep
    # its ID for activity cleanup, but require the row to remain absent.
    expected = {key: version for key, version in entry.expected.items() if version is not None}
    if versions(session, owner, ids) != expected:
        raise HTTPException(409, "This task has changed and can no longer be restored.")
    if entry.snapshot and not expected:
        # Skipping the last occurrence removed the row.
        check_quota()

    session.execute(delete(Todo).where(Todo.owner_id == owner, Todo.id.in_(ids)))
    if entry.snapshot:
        restore_snapshot(session, entry)
    # Remove only this action and the restore trigger events, preserving history.
    session.execute(
        delete(TaskActivity).where(
            TaskActivity.owner_id == owner,
            TaskActivity.todo_id.in_(ids),
            TaskActivity.id > entry.activity_mark,
        )
    )
    session.delete(entry)
    return ids


def restore_snapshot(session: Session, entry: TaskUndo):
    original = UUID(entry.snapshot["id"])
    session.execute(
        text(
            "INSERT INTO todos SELECT * FROM json_populate_record(NULL::todos, CAST(:snapshot AS json))"
        ),
        {"snapshot": json.dumps(entry.snapshot)},
    )
    for position, tag_id in enumerate(entry.snapshot.get("tag_ids", [])):
        session.add(
            TodoTag(
                todo_id=original, owner_id=entry.owner_id, tag_id=UUID(tag_id), position=position
            )
        )
    if entry.snapshot["completed"]:
        # The insert trigger stamps completed rows with the current time.
        session.execute(
            text("UPDATE todos SET completed_at=:stamp WHERE id=:id"),
            {"stamp": entry.snapshot["completed_at"], "id": original},
        )
