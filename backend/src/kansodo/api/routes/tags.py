from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response
from sqlalchemy import delete, func, select, update

from kansodo.api.dependencies import (
    SessionDep,
    UserDep,
    ensure_unique_name,
    lock_account,
    owned_count,
    sync_locked_schedules,
    sync_schedules,
)
from kansodo.api.responses import TaggedTasks
from kansodo.db.models import Tag, Task, TaskTag, TaskUndo, Workspace, utc_now
from kansodo.db.task_queries import (
    due_order,
    search_tasks,
    task_count,
    task_page,
    tasks_with_overrides,
)
from kansodo.schemas import (
    DEFAULT_PAGE_SIZE,
    TAG_QUOTA,
    PageNumber,
    PageSize,
    PriorityFilter,
    SearchQuery,
    TagCreate,
    TagRead,
    TagUpdate,
)

router = APIRouter(prefix="/api/tags", tags=["tags"])


def visible_tags(user):
    if user.workspace_ids is None:
        return Tag.owner_id == user.id
    linked = (
        select(TaskTag.tag_id)
        .join(Task, Task.id == TaskTag.task_id)
        .where(Task.owner_id == user.id, Task.workspace_id.in_(user.workspace_ids))
        .correlate(None)
    )
    return (Tag.owner_id == user.id) & Tag.id.in_(linked)


def validate_tags(session, user, ids):
    if not ids:
        return
    if user.workspace_ids is not None:
        sync_locked_schedules(session, user)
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
        select(Tag, func.count(TaskTag.task_id))
        .outerjoin(TaskTag)
        .where(Tag.owner_id == user.id)
        .group_by(Tag.id)
        .order_by(func.lower(Tag.name))
    )
    if user.workspace_ids is not None:
        statement = statement.join(Task, Task.id == TaskTag.task_id).where(
            Task.workspace_id.in_(user.workspace_ids)
        )
    rows = session.execute(statement).all()
    return [
        TagRead.model_validate(tag).model_copy(update={"task_count": count}) for tag, count in rows
    ]


@router.post("", response_model=TagRead, status_code=201)
def create_tag(payload: TagCreate, session: SessionDep, user: UserDep):
    lock_account(session, user)
    if owned_count(session, user, Tag) >= TAG_QUOTA:
        raise HTTPException(409, f"Your account has reached the {TAG_QUOTA}-tag limit.")
    ensure_unique_name(session, user, Tag, payload.name)
    tag = Tag(owner_id=user.id, **payload.model_dump())
    session.add(tag)
    session.commit()
    return tag


@router.patch("/{tag_id}", response_model=TagRead)
def update_tag(tag_id: UUID, payload: TagUpdate, session: SessionDep, user: UserDep):
    lock_account(session, user)
    tag = find_tag(session, user, tag_id)
    if payload.name is not None:
        ensure_unique_name(session, user, Tag, payload.name, excluding=tag.id)
    sync_locked_schedules(session, user)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(tag, key, value)
    count = session.scalar(
        select(func.count()).select_from(TaskTag).where(TaskTag.tag_id == tag.id)
    )
    session.commit()
    return TagRead.model_validate(tag).model_copy(update={"task_count": count})


@router.delete("/{tag_id}", status_code=204)
def remove_tag(tag_id: UUID, session: SessionDep, user: UserDep):
    lock_account(session, user)
    tag = find_tag(session, user, tag_id)
    # Cascades remove live assignments. A one-off edit can also have hidden
    # assignments waiting for the next occurrence.
    linked = select(TaskTag.task_id).where(TaskTag.tag_id == tag_id)
    session.execute(
        update(Task)
        .where(Task.owner_id == user.id, Task.id.in_(linked))
        .values(updated_at=utc_now())
    )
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


@router.get("/{tag_id}/tasks", response_model=TaggedTasks)
def tagged_tasks(
    tag_id: UUID,
    session: SessionDep,
    user: UserDep,
    priority: Annotated[PriorityFilter, Query(default_factory=list)],
    page: PageNumber = 1,
    page_size: PageSize = DEFAULT_PAGE_SIZE,
    query: SearchQuery = "",
):
    sync_schedules(session, user)
    find_tag(session, user, tag_id)
    statement = (
        select(
            Task.id,
            Task.title,
            Task.description,
            Task.due_date,
            func.to_char(Task.due_time, "HH24:MI").label("due_time"),
            Task.paused,
            Task.completed,
            Workspace.name.label("workspace"),
        )
        .join(TaskTag, TaskTag.task_id == Task.id)
        .join(Workspace, Workspace.id == Task.workspace_id)
        .where(Task.owner_id == user.id, TaskTag.tag_id == tag_id)
    )
    if user.workspace_ids is not None:
        statement = statement.where(Task.workspace_id.in_(user.workspace_ids))
    if priority:
        statement = statement.where(Task.priority.in_(priority))
    statement = search_tasks(statement, query)
    total = task_count(session, statement)
    items = statement.order_by(Task.completed, *due_order(), Task.title, Task.id)
    return task_page(session, items, total, page, page_size)
