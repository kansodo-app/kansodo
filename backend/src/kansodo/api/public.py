from datetime import date
from ipaddress import ip_address, ip_network
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import HTMLResponse
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select

from kansodo import schemas
from kansodo.api import reference, responses
from kansodo.api.auth import CurrentUser, bearer, get_current_user
from kansodo.api.routes import analytics, tags, tasks, workspaces
from kansodo.api.routes.tokens import LEVELS, digest
from kansodo.api.token_events import TokenActivityMiddleware
from kansodo.db.accounts import blocked, lock_owner
from kansodo.db.models import PersonalToken, TokenActivity, utc_now


def activity_endpoint(request: Request) -> str:
    # Authentication runs before path validation. Never store arbitrary input.
    path = request.scope["route"].path
    for key, value in request.path_params.items():
        if key in {"task_id", "workspace_id", "tag_id"}:
            try:
                resource_id = UUID(str(value))
            except ValueError:
                continue
            path = path.replace("{" + key + "}", str(resource_id))
    return "/api/v1" + path


def authenticate(
    request: Request,
    response: Response,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> CurrentUser:
    secret = credentials.credentials if credentials else ""
    with request.app.state.session_factory() as session:
        token = None
        if secret.startswith("knd_") and len(secret) == 47:
            # Discover ownership without a row lock. Recheck after waiting for
            # concurrent deletion, revocation or token rotation.
            matches = PersonalToken.digest == digest(secret)
            owner = session.scalar(select(PersonalToken.owner_id).where(matches))
            if owner is not None:
                lock_owner(session, owner)
                if not blocked(session, owner):
                    token = session.scalar(
                        select(PersonalToken)
                        .where(matches, PersonalToken.owner_id == owner)
                        .with_for_update()
                    )
        now = utc_now()
        if token is None or (token.expires_at and token.expires_at <= now):
            request.app.state.reserve_rate_limit(request, response)
            raise HTTPException(
                401,
                "Invalid or expired personal access token.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            address = ip_address(request.client.host) if request.client else None
        except ValueError:
            address = None
        ip = str(address) if address else None
        route = request.scope["route"]
        request.state.token_activity = TokenActivity(
            owner_id=token.owner_id,
            token_id=token.id,
            name=token.name,
            ip=ip,
            method=request.method,
            endpoint=activity_endpoint(request),
            occurred_at=now,
        )
        request.state.personal_token = True
        request.state.rate_limit_user_id = token.owner_id
        request.app.state.reserve_rate_limit(request, response)
        request.state.developer_headers = {
            key: value for key, value in response.headers.items() if key.startswith("x-ratelimit-")
        }
        if token.ip_allowlist is not None and (
            address is None or not any(address in ip_network(item) for item in token.ip_allowlist)
        ):
            raise HTTPException(403, "This token does not allow requests from this IP address.")
        required = route.openapi_extra["x-permission"]
        if LEVELS[token.permission] < LEVELS[required]:
            raise HTTPException(403, "This token does not have the required permission.")
        if "undo_id" in request.query_params:
            raise HTTPException(422, "Undo is available only in the web application.")
        allowed = None
        if token.workspace_ids is not None:
            allowed = frozenset(UUID(key) for key in token.workspace_ids)
            if request.method != "GET" and route.path.startswith(("/tags", "/workspaces")):
                raise HTTPException(
                    403, "Managing tags and workspaces requires access to all workspaces."
                )
        user = CurrentUser(token.owner_id, token.owner_id, allowed)
        token.last_used_ip = ip
        token.last_used_at = now
        session.commit()
        return user


def install(app: FastAPI, health):
    api = FastAPI(
        title="Kansodo API",
        version="1.0.0",
        docs_url=None,
        redoc_url=None,
        servers=[{"url": "/api/v1"}],
        root_path_in_servers=False,
        description=reference.GUIDE,
        exception_handlers=app.exception_handlers,
    )
    api.state = app.state
    api.dependency_overrides[get_current_user] = authenticate

    def add(
        method,
        path,
        operation_id,
        endpoint,
        permission,
        group,
        title,
        description,
        model=None,
        status=200,
    ):
        api.router.add_api_route(
            path,
            endpoint,
            methods=[method],
            response_model=model,
            status_code=status,
            tags=[group],
            summary=title,
            description=description,
            operation_id=operation_id,
            openapi_extra={"x-permission": permission},
        )

    add(
        "GET",
        "/tasks",
        "list_tasks",
        tasks.list_tasks,
        "read",
        "Tasks",
        "List tasks",
        "Returns one page in the selected workspace. Omit `workspace_id` to use the primary workspace or, if excluded, the oldest accessible workspace. Named views override `status`. Open tasks include active and paused tasks. Counts cover the workspace before search and filters.",
        schemas.TaskPage,
    )
    add(
        "POST",
        "/tasks",
        "create_task",
        tasks.create_task,
        "write",
        "Tasks",
        "Create a task",
        "Only `title` is required. Replace the example `workspace_id` with an ID from `GET /workspaces`. "
        "If you omit `workspace_id`, the task goes to the primary workspace or, if your token excludes it, "
        "the oldest accessible workspace.\n\n"
        "Omit `priority` to use the account's default priority. "
        "Provide `due_date` when setting `due_time`, `recurrence` or an [email reminder](#section/Guides/Email-reminders). Omitting `reminder` uses the account default. The example requires enabled email and a future delivery time. The limit is 10,000 tasks across all workspaces, including completed tasks.",
        schemas.TaskRead,
        201,
    )
    add(
        "POST",
        "/tasks/preview",
        "preview_recurrence",
        tasks.preview,
        "read",
        "Recurring tasks",
        "Preview next dates",
        "Preview up to three following dates without creating a task. With `catch_up`, dates can be in the past. Use `anchor_day` to preserve the intended day across shorter months.",
        list[date],
    )
    add(
        "POST",
        "/tasks/schedule",
        "preview_schedule",
        tasks.schedule,
        "read",
        "Recurring tasks",
        "Preview a schedule",
        "Preview up to ten dates, starting with the current occurrence unless `auto_skip` has already skipped it. Completion-based dates are estimates.",
        responses.Schedule,
    )
    task = "/tasks/{task_id}"
    add(
        "GET",
        task,
        "get_task",
        tasks.read_task,
        "read",
        "Tasks",
        "Get a task",
        "Use the `id` returned when listing or creating tasks. Provide `workspace_id` to restrict the lookup.",
        schemas.TaskRead,
    )
    add(
        "PATCH",
        task,
        "update_task",
        tasks.update_task,
        "write",
        "Tasks",
        "Update or complete a task",
        "Send only changed top-level fields. Set `reminder` to `null` to remove an [email reminder](#section/Guides/Email-reminders). Use `completed` to finish or reopen a task. "
        "Pass `expected_updated_at` from your read to guard against edits and skips.\n\n"
        "For recurring tasks, set `scope` to `one` (the default) to edit the current occurrence "
        "or `future` to apply changes to this and subsequent occurrences. "
        "**Supplying `recurrence` replaces the entire rule**, regardless of `scope`. Include all options you want to keep, including end conditions. "
        "Set `recurrence` to `null` to stop the series.\n\n"
        "Reopening a completed occurrence with `completed: false` turns it into a standalone task. "
        "The next occurrence stays unchanged.",
        schemas.TaskRead,
    )
    add(
        "DELETE",
        task,
        "delete_task",
        tasks.delete_task,
        "full",
        "Tasks",
        "Delete a task",
        "Permanently removes this task. Deleting the open occurrence stops future occurrences, even when paused. Completed history stays in place. Use `expected_updated_at` because a skip can reuse the task ID.",
        status=204,
    )
    add(
        "POST",
        task + "/pause",
        "pause_series",
        tasks.pause_series,
        "write",
        "Recurring tasks",
        "Pause a series",
        "Pause the active occurrence using its `scheduled_date`. Resume before editing, completing or skipping. You can still stop the series or delete the task.",
        schemas.TaskRead,
    )
    add(
        "POST",
        task + "/resume",
        "resume_series",
        tasks.resume_series,
        "write",
        "Recurring tasks",
        "Resume a series",
        "Keep a due date on or after resumption. Otherwise, fixed schedules advance to the first eligible date and completion-based tasks become due on resumption. The break consumes no occurrences.",
        schemas.TaskRead,
    )
    add(
        "POST",
        task + "/skip",
        "skip_occurrence",
        tasks.skip_occurrence,
        "full",
        "Recurring tasks",
        "Skip an occurrence",
        "Supply the current `scheduled_date`. A skip reuses the ID or removes the last occurrence.",
        status=204,
    )
    add(
        "GET",
        "/workspaces",
        "list_workspaces",
        workspaces.list_workspaces,
        "read",
        "Workspaces",
        "List workspaces",
        "Returns accessible workspaces with open task counts, including paused tasks. The primary workspace appears first when included. Identify it by `is_primary` even after a rename.",
        list[schemas.WorkspaceRead],
    )
    add(
        "POST",
        "/workspaces",
        "create_workspace",
        workspaces.create_workspace,
        "full",
        "Workspaces",
        "Create a workspace",
        "Provide a unique name. Each account supports ten workspaces including the primary workspace.",
        schemas.WorkspaceRead,
        201,
    )
    add(
        "PATCH",
        "/workspaces/{workspace_id}",
        "update_workspace",
        workspaces.update_workspace,
        "full",
        "Workspaces",
        "Update a workspace",
        "Change its name, color or icon. Other fields stay unchanged.",
        schemas.WorkspaceRead,
    )
    add(
        "DELETE",
        "/workspaces/{workspace_id}",
        "delete_workspace",
        workspaces.delete_workspace,
        "full",
        "Workspaces",
        "Delete a workspace",
        "Move tasks, future assignments and any preference for this workspace to the destination (default primary). You cannot delete the primary workspace. Deletion clears web Undo history and can change task versions.",
        status=204,
    )
    add(
        "GET",
        "/tags",
        "list_tags",
        tags.list_tags,
        "read",
        "Tags",
        "List tags",
        "Tags span workspaces. Restricted tokens see only tags used in their selected workspaces.",
        list[schemas.TagRead],
    )
    add(
        "GET",
        "/tags/{tag_id}/tasks",
        "list_tagged_tasks",
        tags.tagged_tasks,
        "read",
        "Tags",
        "List tasks with a tag",
        "Search accessible workspaces. Incomplete tasks come first, then results sort by due date, time (missing values last), title and ID.",
        responses.TaggedTasks,
    )
    add(
        "POST",
        "/tags",
        "create_tag",
        tags.create_tag,
        "full",
        "Tags",
        "Create a tag",
        "Choose a unique name and a palette color. Accounts support up to 100 tags.",
        schemas.TagRead,
        201,
    )
    add(
        "PATCH",
        "/tags/{tag_id}",
        "update_tag",
        tags.update_tag,
        "full",
        "Tags",
        "Update a tag",
        "Send `name`, `color` or both. Omitted fields keep their current values. Neither field accepts null. Changes apply across all workspaces.",
        schemas.TagRead,
    )
    add(
        "DELETE",
        "/tags/{tag_id}",
        "delete_tag",
        tags.remove_tag,
        "full",
        "Tags",
        "Delete a tag",
        "Detach the tag from current and future tasks without deleting them. This clears web Undo history and can change task versions.",
        status=204,
    )
    add(
        "GET",
        "/analytics",
        "get_activity_report",
        analytics.report,
        "read",
        "Analytics",
        "Get an activity report",
        "Returns daily activity, current task snapshots (including paused tasks by default), timezone and recurring metrics. Supply `start` and `end` together. Set `hourly=true` to include hourly activity for the `end` date only.",
        responses.ActivityReport,
    )
    add(
        "GET",
        "/task-history",
        "list_task_history",
        analytics.details,
        "read",
        "Analytics",
        "Browse task history",
        "Filter events by kind and current task status over an inclusive date range. Events appear newest first. New events can shift page boundaries.",
        responses.TaskHistory,
    )
    add(
        "GET",
        "/health",
        "get_health",
        health,
        "public",
        "Health",
        "Check availability",
        "Checks database connectivity without a token. A failed check returns 503.",
        responses.Health,
    )

    original = api.openapi

    def schema():
        if api.openapi_schema is None:
            reference.enrich(original())
        return api.openapi_schema

    api.openapi = schema
    app.get("/openapi.json", include_in_schema=False)(schema)
    app.get("/redoc", response_class=HTMLResponse, include_in_schema=False)(reference.page)
    api.get("/redoc", response_class=HTMLResponse, include_in_schema=False)(reference.page)
    api.mount("/redoc/fonts", StaticFiles(directory=Path(__file__).with_name("fonts")))
    app.mount("/api/v1", TokenActivityMiddleware(api))
