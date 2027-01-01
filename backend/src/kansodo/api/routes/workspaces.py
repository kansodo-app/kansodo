from uuid import UUID

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import InstrumentedAttribute

from kansodo.api.auth import CurrentUser
from kansodo.api.dependencies import (
    SessionDep,
    UserDep,
    ensure_unique_name,
    find_workspace,
    lock_account,
    owned_count,
    sync_locked_schedules,
    sync_schedules,
    visible_workspaces,
)
from kansodo.db.models import AccountPreferences, Task, TaskUndo, Workspace
from kansodo.db.task_queries import tasks_with_overrides
from kansodo.schemas import WORKSPACE_QUOTA, WorkspaceCreate, WorkspaceRead, WorkspaceUpdate

router = APIRouter(prefix="/api/workspaces", tags=["workspaces"])


def open_task_count(user: CurrentUser, workspace_id: UUID | InstrumentedAttribute[UUID]):
    return select(func.count(Task.id)).where(
        Task.workspace_id == workspace_id, Task.owner_id == user.id, Task.completed.is_(False)
    )


@router.get("", response_model=list[WorkspaceRead])
def list_workspaces(session: SessionDep, user: UserDep):
    sync_schedules(session, user)
    open_count = open_task_count(user, Workspace.id).correlate(Workspace).scalar_subquery()
    statement = visible_workspaces(user).add_columns(open_count)
    rows = session.execute(statement).all()
    if user.workspace_ids is None and not any(workspace.is_primary for workspace, _ in rows):
        # Only a first visit needs the lock to create the primary workspace.
        find_workspace(session, user)
        rows = session.execute(statement).all()
    session.commit()
    return [
        WorkspaceRead.model_validate(workspace).model_copy(update={"open_count": count})
        for workspace, count in rows
    ]


@router.post("", response_model=WorkspaceRead, status_code=status.HTTP_201_CREATED)
def create_workspace(payload: WorkspaceCreate, session: SessionDep, user: UserDep):
    lock_account(session, user)
    find_workspace(session, user)
    ensure_unique_name(session, user, Workspace, payload.name)
    if owned_count(session, user, Workspace) >= WORKSPACE_QUOTA:
        raise HTTPException(409, f"Your account has reached the {WORKSPACE_QUOTA}-workspace limit.")
    workspace = Workspace(**payload.model_dump(), owner_id=user.id)
    session.add(workspace)
    session.commit()
    return workspace


@router.patch("/{workspace_id}", response_model=WorkspaceRead)
def update_workspace(
    workspace_id: UUID, payload: WorkspaceUpdate, session: SessionDep, user: UserDep
):
    lock_account(session, user)
    workspace = find_workspace(session, user, workspace_id)
    if payload.name is not None:
        ensure_unique_name(session, user, Workspace, payload.name, excluding=workspace.id)
    sync_locked_schedules(session, user)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(workspace, key, value)
    open_count = session.scalar(open_task_count(user, workspace.id))
    session.commit()
    return WorkspaceRead.model_validate(workspace).model_copy(update={"open_count": open_count})


@router.delete("/{workspace_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_workspace(
    workspace_id: UUID,
    session: SessionDep,
    user: UserDep,
    destination_workspace_id: UUID | None = None,
):
    lock_account(session, user)
    workspace = find_workspace(session, user, workspace_id)
    if workspace.is_primary:
        raise HTTPException(409, "You can't delete your primary workspace.")
    destination = find_workspace(session, user, destination_workspace_id)
    if destination.id == workspace.id:
        raise HTTPException(422, "Choose a different workspace for these tasks.")
    session.execute(
        update(Task)
        .where(Task.owner_id == user.id, Task.workspace_id == workspace.id)
        .values(workspace_id=destination.id)
    )
    session.execute(
        update(AccountPreferences)
        .where(
            AccountPreferences.owner_id == user.id,
            AccountPreferences.preferred_workspace_id == workspace.id,
        )
        .values(preferred_workspace_id=destination.id)
    )
    # An occurrence can temporarily live outside its series workspace.
    for task in tasks_with_overrides(session, user.id):
        if task.future_values.get("workspace_id") == str(workspace.id):
            task.future_values = {**task.future_values, "workspace_id": str(destination.id)}
    session.execute(delete(TaskUndo).where(TaskUndo.owner_id == user.id))
    session.delete(workspace)
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
