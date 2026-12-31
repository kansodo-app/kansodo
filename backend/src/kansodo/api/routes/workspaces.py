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
    sync_schedules,
    visible_workspaces,
)
from kansodo.db.models import AccountPreferences, TaskUndo, Todo, Workspace
from kansodo.db.todo_queries import tasks_with_overrides
from kansodo.schemas import WORKSPACE_QUOTA, WorkspaceCreate, WorkspaceRead, WorkspaceUpdate

router = APIRouter(prefix="/api/workspaces", tags=["workspaces"])


def active_task_count(user: CurrentUser, workspace_id: UUID | InstrumentedAttribute[UUID]):
    return select(func.count(Todo.id)).where(
        Todo.workspace_id == workspace_id, Todo.owner_id == user.id, Todo.completed.is_(False)
    )


@router.get("", response_model=list[WorkspaceRead])
def list_workspaces(session: SessionDep, user: UserDep):
    sync_schedules(session, user)
    active_count = active_task_count(user, Workspace.id).correlate(Workspace).scalar_subquery()
    statement = visible_workspaces(user).add_columns(active_count)
    rows = session.execute(statement).all()
    if user.workspace_ids is None and not any(workspace.is_default for workspace, _ in rows):
        # Only a first visit needs the locked default-workspace creation path.
        find_workspace(session, user)
        rows = session.execute(statement).all()
    session.commit()
    return [
        WorkspaceRead.model_validate(workspace).model_copy(update={"active_count": count})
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
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(workspace, key, value)
    active_count = session.scalar(active_task_count(user, workspace.id))
    session.commit()
    return WorkspaceRead.model_validate(workspace).model_copy(update={"active_count": active_count})


@router.delete("/{workspace_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_workspace(
    workspace_id: UUID,
    session: SessionDep,
    user: UserDep,
    destination_workspace_id: UUID | None = None,
):
    lock_account(session, user)
    workspace = find_workspace(session, user, workspace_id)
    if workspace.is_default:
        raise HTTPException(409, "You can’t delete your personal workspace.")
    destination = find_workspace(session, user, destination_workspace_id)
    if destination.id == workspace.id:
        raise HTTPException(422, "Choose a different workspace for these tasks.")
    session.execute(
        update(Todo)
        .where(Todo.owner_id == user.id, Todo.workspace_id == workspace.id)
        .values(workspace_id=destination.id)
    )
    session.execute(
        update(AccountPreferences)
        .where(
            AccountPreferences.owner_id == user.id,
            AccountPreferences.default_workspace_id == workspace.id,
        )
        .values(default_workspace_id=destination.id)
    )
    # An occurrence can temporarily live outside its series workspace.
    for todo in tasks_with_overrides(session, user.id):
        if todo.future_values.get("workspace_id") == str(workspace.id):
            todo.future_values = {**todo.future_values, "workspace_id": str(destination.id)}
    session.execute(delete(TaskUndo).where(TaskUndo.owner_id == user.id))
    session.delete(workspace)
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
