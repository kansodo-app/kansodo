from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response
from sqlalchemy import delete, func, select

from kansodo.api.dependencies import (
    SessionDep,
    UserDep,
    ensure_unique_name,
    lock_account,
    owned_count,
    sync_schedules,
)
from kansodo.db.models import Tag, TaskUndo, Todo, TodoTag, Workspace
from kansodo.db.todo_queries import (
    due_order,
    search_todos,
    task_count,
    task_page,
    tasks_with_overrides,
)
from kansodo.schemas import TAG_QUOTA, SearchQuery, TagInput, TagRead

router = APIRouter(prefix="/api/tags", tags=["tags"])
TAGGED_PAGE_SIZE = 10


def visible_tags(user):
    if user.workspace_ids is None:
        return Tag.owner_id == user.id
    linked = (
        select(TodoTag.tag_id)
        .join(Todo, Todo.id == TodoTag.todo_id)
        .where(Todo.owner_id == user.id, Todo.workspace_id.in_(user.workspace_ids))
        .correlate(None)
    )
    return (Tag.owner_id == user.id) & Tag.id.in_(linked)


def validate_tags(session, user, ids):
    if not ids:
        return
    count = session.scalar(
        select(func.count()).select_from(Tag).where(visible_tags(user), Tag.id.in_(ids))
    )
    if count != len(ids):
        raise HTTPException(422, "Choose distinct tags from your account.")


def find_tag(session, user, key):
    tag = session.scalar(select(Tag).where(visible_tags(user), Tag.id == key))
    if not tag:
        raise HTTPException(404, "We couldn't find this tag.")
    return tag


@router.get("", response_model=list[TagRead])
def list_tags(session: SessionDep, user: UserDep):
    sync_schedules(session, user)
    statement = (
        select(Tag, func.count(TodoTag.todo_id))
        .outerjoin(TodoTag)
        .where(Tag.owner_id == user.id)
        .group_by(Tag.id)
        .order_by(func.lower(Tag.name))
    )
    if user.workspace_ids is not None:
        statement = statement.join(Todo, Todo.id == TodoTag.todo_id).where(
            Todo.workspace_id.in_(user.workspace_ids)
        )
    rows = session.execute(statement).all()
    return [
        TagRead.model_validate(tag).model_copy(update={"task_count": count}) for tag, count in rows
    ]


@router.post("", response_model=TagRead, status_code=201)
def create_tag(payload: TagInput, session: SessionDep, user: UserDep):
    lock_account(session, user)
    if owned_count(session, user, Tag) >= TAG_QUOTA:
        raise HTTPException(409, f"Your account has reached the {TAG_QUOTA}-tag limit.")
    ensure_unique_name(session, user, Tag, payload.name)
    tag = Tag(owner_id=user.id, **payload.model_dump())
    session.add(tag)
    session.commit()
    return tag


@router.patch("/{tag_id}", response_model=TagRead)
def update_tag(tag_id: UUID, payload: TagInput, session: SessionDep, user: UserDep):
    lock_account(session, user)
    tag = find_tag(session, user, tag_id)
    ensure_unique_name(session, user, Tag, payload.name, excluding=tag.id)
    tag.name, tag.color = payload.name, payload.color
    count = session.scalar(
        select(func.count()).select_from(TodoTag).where(TodoTag.tag_id == tag.id)
    )
    session.commit()
    return TagRead.model_validate(tag).model_copy(update={"task_count": count})


@router.delete("/{tag_id}", status_code=204)
def remove_tag(tag_id: UUID, session: SessionDep, user: UserDep):
    lock_account(session, user)
    tag = find_tag(session, user, tag_id)
    # Cascades remove live assignments. A one-off edit can also have hidden
    # assignments waiting for the next occurrence.
    removed_id = str(tag_id)
    for task in tasks_with_overrides(session, user.id):
        ids = task.future_values.get("tag_ids", [])
        if removed_id in ids:
            task.future_values = {
                **task.future_values,
                "tag_ids": [key for key in ids if key != removed_id],
            }
    session.execute(delete(TaskUndo).where(TaskUndo.owner_id == user.id))
    session.delete(tag)
    session.commit()
    return Response(status_code=204)


@router.get("/{tag_id}/tasks")
def tagged_tasks(
    tag_id: UUID,
    session: SessionDep,
    user: UserDep,
    page: int = Query(1, ge=1, le=10000),
    query: SearchQuery = "",
):
    find_tag(session, user, tag_id)
    sync_schedules(session, user)
    statement = (
        select(
            Todo.id,
            Todo.title,
            Todo.description,
            Todo.due_date,
            func.to_char(Todo.due_time, "HH24:MI").label("due_time"),
            Todo.paused,
            Todo.completed,
            Workspace.name.label("workspace"),
        )
        .join(TodoTag, TodoTag.todo_id == Todo.id)
        .join(Workspace, Workspace.id == Todo.workspace_id)
        .where(Todo.owner_id == user.id, TodoTag.tag_id == tag_id)
    )
    if user.workspace_ids is not None:
        statement = statement.where(Todo.workspace_id.in_(user.workspace_ids))
    statement = search_todos(statement, query)
    total = task_count(session, statement)
    items = statement.order_by(Todo.completed, *due_order(), Todo.title, Todo.id)
    return task_page(session, items, total, page, TAGGED_PAGE_SIZE)
