import json
from pathlib import Path
from textwrap import indent
from urllib.parse import urlencode

from kansodo.schemas import SavedRecurrence

GUIDE = Path(__file__).with_name("guide.md").read_text()
PERMISSIONS = {
    "public": "No token required",
    "read": "Read-only",
    "write": "Read and write",
    "full": "Full task access",
}
TASK_ID = "df404d11-7e6a-43d2-ac61-b61af850a1ee"
RECURRING_TASK_ID = "dc37d378-fead-47ac-90b0-2c040375c4e8"
TAG_ID = "b648423e-f5ec-4f79-b8f4-c279b05413d7"
WORKSPACE_ID = "853a09d4-172d-40c2-9c55-7ae808f8d742"
PATTERN = {"frequency": "week", "weekdays": [0, 2, 4]}
PREVIEW = {"scheduled_date": "2030-01-07", "anchor_day": 7, "recurrence": PATTERN}
TAG = {"name": "Studio", "color": "sage"}
BODIES = {
    "create_task": {
        "workspace_id": WORKSPACE_ID,
        "title": "Review the launch checklist",
        "description": "Confirm staging sign-off and assign a release owner.",
        "priority": "high",
        "due_date": "2030-01-07",
        "due_time": "09:30",
        "reminder": 15,
    },
    "update_task": {"completed": True},
    "create_tag": TAG,
    "update_tag": {"color": "ocean"},
    "create_workspace": {"name": "Studio", "icon": "briefcase"},
    "update_workspace": {"name": "Design studio"},
    "preview_recurrence": PREVIEW,
    "preview_schedule": {
        **PREVIEW,
        "recurrence": {**PATTERN, "remaining": 2},
        "due_date": "2030-01-07",
    },
    "pause_series": {"scheduled_date": "2030-01-07"},
}
TASK_VERSION = "2030-01-01T08:15:00Z"
SERIES_VERSION = "2030-01-01T08:00:00Z"
PAUSED_VERSION = "2030-01-03T09:00:00Z"
REPORT_QUERY = "?start=2030-01-02&end=2030-01-02&priority=high&priority=medium"
QUERIES = {
    "list_tasks": f"?workspace_id={WORKSPACE_ID}&status=open&priority=high&sort=due&page_size=10",
    "get_activity_report": REPORT_QUERY,
    "list_task_history": REPORT_QUERY + "&page_size=25",
    "update_task": "?" + urlencode({"expected_updated_at": TASK_VERSION}),
    "delete_task": "?" + urlencode({"expected_updated_at": TASK_VERSION}),
    "pause_series": "?" + urlencode({"expected_updated_at": SERIES_VERSION}),
    "resume_series": "?" + urlencode({"expected_updated_at": PAUSED_VERSION}),
    "list_tagged_tasks": "?page_size=10",
    "skip_occurrence": "?"
    + urlencode(
        {"scheduled_date": PREVIEW["scheduled_date"], "expected_updated_at": SERIES_VERSION}
    ),
}
UNAVAILABLE = (
    "Kansodo is temporarily unavailable. Please try again later.",
    "Service unavailable. Retry reads with backoff. Check whether a write succeeded before repeating it.",
)
WORKSPACE_MISSING = (
    "We couldn't find your workspace.",
    "List workspaces with this token and choose an accessible workspace ID.",
)
TASK_MISSING = (
    "We couldn't find your task.",
    "Check the task ID and workspace scope.",
)
TASK_EDIT_MISSING = (
    TASK_MISSING[0],
    "Check the task ID and workspace scope. For recurring tasks the token must cover "
    "the workspaces of both the current and future occurrences.",
)
REMINDER_ERRORS = [
    (
        "Choose a deadline within the supported UTC date range.",
        "Use a deadline that resolves to UTC years 0001 through 9999.",
    ),
    (
        "Choose a reminder within the supported date range.",
        "Use a reminder within UTC years 0001 through 9999.",
    ),
    (
        "Choose a reminder in the future.",
        "Choose a future delivery time or send `reminder: null`, including when a default applies.",
    ),
    (
        "Turn on email reminders before scheduling a reminder.",
        "Enable email reminders in account settings or clear the reminder.",
    ),
    ("Choose a due date for this reminder.", "A reminder requires a due date."),
    (
        "Choose a reminder that matches the task's due time.",
        "Use minutes for a timed task or `days_before` and `time` for an all-day task. "
        "Set `reminder` to `null` to clear it.",
    ),
]
TAG_MISSING = (
    "We couldn't find this tag.",
    "List tags with this token and check the tag ID.",
)
STALE_TASK = (
    "This task has changed. Refresh your tasks and try again.",
    "For stale edits, review the latest task before updating `expected_updated_at`.",
)
STALE_OCCURRENCE = (
    "This occurrence has changed. Refresh your tasks.",
    "For a changed occurrence, check its current `scheduled_date`.",
)
TASK_LIMIT = (
    "Your account has reached the 10,000-task limit. Delete a task to add another.",
    "At 10,000 tasks, free space before adding another task.",
)
TAG_NAME = ("You already have a tag with this name.", "Choose a unique tag name.")
WORKSPACE_NAME = (
    "You already have a workspace with that name.",
    "Choose a unique workspace name.",
)
SERIES_END = (
    "The series cannot end before its first due date.",
    "Check the recurrence rule. Set `until` on or after `scheduled_date`, or omit it.",
)
TASK_ERRORS = [
    ("Choose distinct tags from your account.", "Use distinct IDs from GET /tags with this token."),
    ("Choose a due date for an active repeating task.", "Add a date to an incomplete task."),
    SERIES_END,
    *REMINDER_ERRORS,
]
RESUME_END = (
    "No occurrence falls within the series end date. Choose an earlier date or stop repeating.",
    "Resume within the series end date or stop repeating.",
)
DATE_ORDER = (
    "Choose an end date on or after the start date.",
    "Check the order of start and end.",
)
INVALID = "Some values are missing or invalid. Check your input and try again."

# Each pair contains a real response detail and the recovery advice shown in ReDoc.
OPERATION_ERRORS = {
    "list_tasks": {
        404: [WORKSPACE_MISSING],
        422: [(INVALID, "Check filters and pagination. For custom dates supply both bounds.")],
    },
    "create_task": {
        404: [WORKSPACE_MISSING],
        409: [TASK_LIMIT],
        422: [
            (INVALID, "Include `title` and supply `due_date` for a timed or recurring task."),
            *TASK_ERRORS,
        ],
    },
    "preview_recurrence": {422: [SERIES_END]},
    "preview_schedule": {422: [SERIES_END]},
    "get_task": {404: [TASK_MISSING]},
    "update_task": {
        404: [TASK_EDIT_MISSING, WORKSPACE_MISSING],
        409: [
            STALE_TASK,
            STALE_OCCURRENCE,
            TASK_LIMIT,
            (
                "Resume the series before editing or completing it.",
                "Resume paused series before editing them.",
            ),
        ],
        422: [
            ("Choose a due date for this time.", "Supply `due_date` or clear `due_time`."),
            (
                "Stop repeating before clearing the due date.",
                "Keep the due date or set `recurrence` to `null` to stop the series when clearing it.",
            ),
            (
                "Choose an active task for this reminder.",
                "Only active tasks can receive new reminders.",
            ),
            *TASK_ERRORS,
        ],
    },
    "delete_task": {404: [TASK_EDIT_MISSING], 409: [STALE_TASK, STALE_OCCURRENCE]},
    "pause_series": {
        404: [TASK_EDIT_MISSING],
        409: [STALE_OCCURRENCE, STALE_TASK],
        422: [
            ("Choose a future resume date.", "Choose a future local date or omit resume_on."),
            RESUME_END,
        ],
    },
    "resume_series": {
        422: [RESUME_END],
        404: [TASK_EDIT_MISSING],
        409: [
            (
                "This series is no longer paused.",
                "If the series is already active, no further action is needed.",
            ),
            STALE_TASK,
            STALE_OCCURRENCE,
        ],
    },
    "skip_occurrence": {404: [TASK_EDIT_MISSING], 409: [STALE_OCCURRENCE, STALE_TASK]},
    "list_workspaces": {},
    "create_workspace": {
        409: [
            WORKSPACE_NAME,
            (
                "Your account has reached the 10-workspace limit.",
                "At 10 workspaces, reuse one or free a slot.",
            ),
        ],
    },
    "update_workspace": {404: [WORKSPACE_MISSING], 409: [WORKSPACE_NAME]},
    "delete_workspace": {
        404: [WORKSPACE_MISSING],
        409: [
            (
                "You can't delete your primary workspace.",
                "The primary workspace cannot be deleted, even after you rename it.",
            )
        ],
        422: [
            (
                "Choose a different workspace for these tasks.",
                "Change `destination_workspace_id` or omit it to use the primary workspace.",
            )
        ],
    },
    "list_tags": {},
    "list_tagged_tasks": {404: [TAG_MISSING]},
    "create_tag": {
        409: [
            TAG_NAME,
            (
                "Your account has reached the 100-tag limit.",
                "At 100 tags, reuse one or free a slot.",
            ),
        ],
    },
    "update_tag": {404: [TAG_MISSING], 409: [TAG_NAME]},
    "delete_tag": {404: [TAG_MISSING]},
    "get_activity_report": {
        404: [WORKSPACE_MISSING],
        422: [
            (
                "Provide both start and end dates.",
                "Supply both dates or omit both for the default report.",
            ),
            DATE_ORDER,
            (
                "Choose a series start within the report period.",
                "Set series_start within the report dates.",
            ),
            (
                "Choose a valid end date for hourly activity.",
                "For hourly totals use an end date from 0001-01-02 through 9999-12-29.",
            ),
        ],
    },
    "list_task_history": {
        404: [WORKSPACE_MISSING],
        422: [
            DATE_ORDER,
            (
                "Choose a single date for hourly activity.",
                "For hour_index use one day from 0001-01-02 through 9999-12-29.",
            ),
        ],
    },
}


def _errors(op):
    level = op["x-permission"]
    invalid = [
        (
            INVALID,
            "Check field names, formats and query parameters.",
        )
    ]
    if level == "public":
        return {422: invalid, 503: [UNAVAILABLE]}
    forbidden = [
        (
            "This token does not allow requests from this IP address.",
            "Check the outbound IP against the token allowlist.",
        )
    ]
    if level != "read":
        forbidden.append(
            (
                "This token does not have the required permission.",
                f"Use a token with at least {PERMISSIONS[level]} permission.",
            )
        )
        if op["x-all-workspaces-required"]:
            forbidden.append(
                (
                    "Managing tags and workspaces requires access to all workspaces.",
                    "Use a token covering all workspaces.",
                )
            )
    errors = {
        401: [
            (
                "Invalid or expired personal access token.",
                "Check the `Authorization` header and Bearer token. Replace expired or revoked tokens.",
            )
        ],
        403: forbidden,
        429: [
            (
                "Too many requests. Please try again later.",
                "Wait the number of seconds in `Retry-After` before retrying.",
            )
        ],
        503: [UNAVAILABLE],
    }
    if "requestBody" in op:
        errors[408] = [
            (
                "The request body took too long to arrive.",
                "Send the complete body within 15 seconds. Check the outcome of any write "
                "before retrying after a timeout.",
            )
        ]
        errors[413] = [
            (
                "Your request is too large. Reduce it to 64 KiB or less.",
                "Reduce the encoded JSON body to 64 KiB or less. A gateway may return plain "
                "text without a Content-Type header. Check the status before parsing JSON.",
            )
        ]
    errors.update(OPERATION_ERRORS[op["operationId"]])
    cases = errors.get(422, [])
    if not any(detail == INVALID for detail, _ in cases):
        errors[422] = [*invalid, *cases]
    return errors


def samples(method, path, operation):
    key = operation["operationId"]
    url = path + QUERIES.get(key, "")
    ids = {
        "task_id": RECURRING_TASK_ID if "Recurring tasks" in operation["tags"] else TASK_ID,
        "workspace_id": WORKSPACE_ID,
        "tag_id": TAG_ID,
    }
    for param in operation.get("parameters", []):
        if param["in"] == "path":
            url = url.replace("{" + param["name"] + "}", ids[param["name"]])
    curl = [f"curl -i -X {method}", f'"$KANSODO_API{url}"']
    py = ["import os", "import requests", "", 'base = os.environ["KANSODO_API"]']
    js = ["const base = process.env.KANSODO_API;"]
    auth = operation["x-permission"] != "public"
    if auth:
        curl.append('-H "Authorization: Bearer $KANSODO_TOKEN"')
        py.append('token = os.environ["KANSODO_TOKEN"]')
        js.append("const token = process.env.KANSODO_TOKEN;")

    body = BODIES.get(key)
    if body:
        operation["requestBody"]["content"]["application/json"]["example"] = body
        payload = json.dumps(body, indent=2)
        curl.extend(
            ["-H 'Content-Type: application/json'", "-d '" + payload.replace("\n", "\n  ") + "'"]
        )
        py.extend(["", "payload = " + _python_dict(body)])
        js.extend(["", f"const payload = {payload};"])

    py.extend(["", f'url = base + "{url}"', f"response = requests.{method.lower()}(", "    url,"])
    js.extend(
        [
            "",
            f'const url = base + "{url}";',
            "const res = await fetch(url, {",
            f'  method: "{method}",',
        ]
    )
    if auth:
        py.append('    headers={"Authorization": f"Bearer {token}"},')
        js.extend(["  headers: {", "    Authorization: `Bearer ${token}`,"])
        if body:
            js.append('    "Content-Type": "application/json",')
        js.append("  },")
    if body:
        py.append("    json=payload,")
        js.append("  body: JSON.stringify(payload),")
    py.extend(["    timeout=15,", ")", "response.raise_for_status()"])
    js.extend(["});", "", "if (!res.ok) {", "  throw new Error(await res.text());", "}"])
    empty = "204" in operation["responses"]
    py.append("print(response.status_code)" if empty else "print(response.json())")
    js.append("console.log(res.status);" if empty else "console.log(await res.json());")
    return [
        {"lang": "cURL", "source": " \\\n  ".join(curl)},
        {"lang": "Python", "source": "\n".join(py)},
        {"lang": "JavaScript", "source": "\n".join(js)},
    ]


def _python_dict(body):
    fields = []
    for key, value in body.items():
        literal = _python_dict(value) if isinstance(value, dict) else repr(value)
        fields.append(f"{key!r}: {literal},")
    return "{\n" + indent("\n".join(fields), "    ") + "\n}"


def _permission_label(operation):
    label = PERMISSIONS[operation["x-permission"]]
    if operation["x-all-workspaces-required"]:
        label += " · All workspaces"
    return label


def permission_matrix(paths):
    rows = [
        "| Method and path | Minimum permission |",
        "| --- | --- |",
    ]
    for path, methods in paths.items():
        for method, operation in methods.items():
            permission = _permission_label(operation)
            link = f"[`{method.upper()} {path}`](#operation/{operation['operationId']})"
            rows.append(f"| {link} | {permission} |")
    return "\n".join(rows)


PATH_DESCRIPTIONS = {
    "task_id": "Task ID from `GET /tasks` or `POST /tasks`.",
    "workspace_id": "Workspace ID from `GET /workspaces`.",
    "tag_id": "Tag ID from `GET /tags`.",
}
QUERY_DESCRIPTIONS = {
    "page": "Page number, starting at 1.",
    "page_size": "Maximum items to return on this page.",
    "query": "Search titles and descriptions, ignoring case and outer search whitespace.",
    "workspace_id": "Restrict the lookup to the task's current workspace.",
    "expected_updated_at": (
        "URL-encode the `updated_at` you read. On 409, reload and check the occurrence before retrying."
    ),
    "task_type": "Select one-time tasks or recurring occurrences. History uses the type at the time of each event. Omit or send `all` to include both.",
    "priority": "Repeat to match any selected priority. Omit or send `all` alone for every priority.",
    "status": "Filter by current task status. `open` includes active and paused tasks. Only `all` includes events for deleted tasks.",
    "series_id": "Limit results to the series identified by this task's `series_id`.",
}
WEEKDAY_NUMBERING = "Monday = 0 through Sunday = 6."
ACTIVITY_PRIORITY = (
    QUERY_DESCRIPTIONS["priority"]
    + " History uses the task's current priority or each event's recorded priority after deletion."
)
ACTIVITY_WORKSPACE = (
    "Limit results to one workspace. History follows the task's current workspace "
    "or each event's recorded workspace after deletion. Omit for all accessible workspaces."
)
PARAMETER_DESCRIPTIONS = {
    ("list_tasks", "workspace_id"): (
        "Omit to use the primary workspace or, if excluded, the oldest accessible workspace."
    ),
    (
        "list_tasks",
        "tag_ids",
    ): "Repeat for up to 100 IDs from `GET /tags`. Duplicate IDs count once.",
    ("list_tasks", "tag_match"): (
        "Match any or all supplied tags. For `untagged`, omit `tag_ids`."
    ),
    ("list_tasks", "view"): (
        "Named views override `status`. Today, upcoming and overdue exclude paused and "
        "completed tasks. A timed task can be both due today and overdue."
    ),
    ("list_tasks", "status"): (
        "With `view=all`, choose `open` for all incomplete tasks, `active` for unpaused open tasks, "
        "`paused` for paused occurrences or `completed` for finished tasks. Defaults to `all`."
    ),
    ("get_activity_report", "priority"): ACTIVITY_PRIORITY,
    ("list_task_history", "priority"): ACTIVITY_PRIORITY,
    ("list_tasks", "due"): (
        "Week and month cover 7 and 30 days including today. Use `none` for undated tasks "
        "or `custom` with both date bounds."
    ),
    ("list_tasks", "due_from"): "Inclusive start date. Supply only with `due=custom` and `due_to`.",
    ("list_tasks", "due_to"): "Inclusive end date. Supply only with `due=custom` and `due_from`.",
    ("list_tasks", "series_status"): (
        "Only incomplete series. `final` matches the last occurrence. `ending` also includes "
        "series with at most three occurrences left or an end date no later than seven days from today."
    ),
    ("list_tasks", "frequency"): "Match recurring tasks with this recurrence frequency.",
    ("list_tasks", "sort"): (
        "Sort newest first, earliest due first (undated last) or highest priority first."
    ),
    ("list_tasks", "today"): (
        "Override the account's local date for views, date filters and counts. "
        "Deadlines and schedule changes still use the real clock."
    ),
    ("update_task", "workspace_id"): (
        "Check the task's current workspace. To move the task, put the destination "
        "`workspace_id` in the request body."
    ),
    ("skip_occurrence", "scheduled_date"): (
        "Use the active occurrence's `scheduled_date`, even if its due date has changed."
    ),
    ("delete_workspace", "destination_workspace_id"): (
        "Move tasks to a different workspace. Omit to move them to the primary workspace."
    ),
    ("get_activity_report", "workspace_id"): ACTIVITY_WORKSPACE,
    (
        "get_activity_report",
        "start",
    ): "First local date to include. Omit both dates for all history.",
    ("get_activity_report", "end"): "Last local date to include. Required with `start`.",
    ("get_activity_report", "series_start"): (
        "Count recurring events from this date. Requires both `start` and `end` and must "
        "fall within that inclusive range. Daily totals still cover the full report period."
    ),
    (
        "get_activity_report",
        "hourly",
    ): "Include hourly totals for the `end` date only. Requires `start` and `end`.",
    (
        "get_activity_report",
        "compact",
    ): "Omit extra daily event counts and task IDs, titles and completion timestamps.",
    ("list_task_history", "workspace_id"): ACTIVITY_WORKSPACE,
    ("list_task_history", "start"): "First date to include in the account timezone.",
    (
        "list_task_history",
        "end",
    ): "Last date to include in the account timezone, on or after `start`.",
    (
        "list_task_history",
        "kind",
    ): "Filter by event type. Use `on_time` or `late` for dated completions.",
    ("list_task_history", "weekday"): (
        "Filter by the event's weekday in the account timezone. " + WEEKDAY_NUMBERING
    ),
    ("list_task_history", "hour_index"): (
        "Set `start` and `end` to the same date. Use the index in the report’s `hours` array, "
        "starting at 0. Repeated hours have distinct indexes."
    ),
    (
        "list_task_history",
        "compact",
    ): "Return only `id`, `title`, `workspace_id` and `occurred_at` for each event.",
}


def enrich(spec):
    spec["components"]["securitySchemes"]["HTTPBearer"].update(
        {
            "x-displayName": "Bearer token",
            "description": "Generate a personal access token in **Your account → Developer**. Send it in the `Authorization: Bearer <token>` header over HTTPS.",
        }
    )
    spec["x-tagGroups"] = [
        {
            "name": "API reference",
            "tags": ["Tasks", "Recurring tasks", "Workspaces", "Tags", "Analytics", "Health"],
        }
    ]
    schemas = spec["components"]["schemas"]
    _describe_schemas(schemas)
    examples = _response_examples()
    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            level = op["x-permission"]
            op["x-all-workspaces-required"] = method != "get" and path.startswith(
                ("/tags", "/workspaces")
            )
            op["description"] = (
                f"**{_permission_label(op)}**"
                + (" or higher" if level in ("read", "write") else "")
                + "\n\n"
                + op["description"]
            )
            op["parameters"] = [p for p in op.get("parameters", []) if p["name"] != "undo_id"]
            for param in op["parameters"]:
                param["schema"].pop("title", None)
                name = param["name"]
                if param["in"] == "path":
                    param["description"] = PATH_DESCRIPTIONS[name]
                elif param["in"] == "query":
                    # Query keys can be omitted, but URLs cannot express JSON null.
                    schema = param["schema"]
                    branches = schema.get("anyOf", [])
                    if (
                        not param["required"]
                        and len(branches) == 2
                        and {"type": "null"} in branches
                    ):
                        del schema["anyOf"]
                        schema.update(next(b for b in branches if b != {"type": "null"}))
                    description = PARAMETER_DESCRIPTIONS.get(
                        (op["operationId"], name), QUERY_DESCRIPTIONS.get(name)
                    )
                    if description:
                        param["description"] = description
            op["x-codeSamples"] = samples(method.upper(), path, op)
            _describe_responses(op, examples)
    spec["info"]["description"] = GUIDE.replace("{{permissions}}", permission_matrix(spec["paths"]))


SUCCESS = {
    "list_tasks": "Matching tasks and unfiltered workspace counts.",
    "create_task": "The new task with account defaults applied.",
    "get_task": "The task and its current version.",
    "update_task": "The updated task. Completion returns the finished occurrence.",
    "delete_task": "Task deleted.",
    "preview_recurrence": "Up to three following dates.",
    "preview_schedule": "Projected dates and end conditions.",
    "pause_series": "The paused occurrence and optional resume date.",
    "resume_series": "The active occurrence with its updated due date.",
    "skip_occurrence": "Occurrence skipped.",
    "list_workspaces": "Accessible workspaces and open task counts.",
    "create_workspace": "The new workspace.",
    "update_workspace": "The updated workspace and open task count.",
    "delete_workspace": "Workspace deleted and tasks moved.",
    "list_tags": "Visible tags and task counts.",
    "create_tag": "The new tag.",
    "update_tag": "The updated tag and its task count.",
    "delete_tag": "Tag removed from tasks and schedules.",
    "list_tagged_tasks": "One page of matching tasks across accessible workspaces.",
    "get_activity_report": "Activity, current tasks and recurring projections.",
    "list_task_history": "One page of matching events.",
    "get_health": "The database is reachable.",
}


def _describe_responses(op, examples):
    level = op["x-permission"]
    op["responses"]["500"] = {
        "description": "Unexpected server error. Verify writes before retrying.",
        "content": {
            "text/plain": {"schema": {"type": "string"}, "example": "Internal Server Error"}
        },
    }
    for status, cases in _errors(op).items():
        media = {
            "schema": {
                "type": "object",
                "required": ["detail"],
                "properties": {"detail": {"type": "string"}},
            },
        }
        if len(cases) == 1:
            media["example"] = {"detail": cases[0][0]}
        else:
            media["examples"] = {
                f"case_{i}": {"summary": detail, "description": advice, "value": {"detail": detail}}
                for i, (detail, advice) in enumerate(cases, 1)
            }
        content = {"application/json": media}
        if status == 413:
            content["text/plain"] = {
                "schema": {"type": "string"},
                "example": "Request Entity Too Large",
            }
        op["responses"][str(status)] = {
            "description": cases[0][1]
            if len(cases) == 1
            else {
                403: "Check permissions, workspace access and the IP allowlist.",
                404: TASK_EDIT_MISSING[1],
                409: "Refresh the resource and check the conflict before retrying.",
                422: "Check the request fields and their allowed combinations.",
            }[status],
            "content": content,
        }
    for status, response in op["responses"].items():
        if status.startswith("2"):
            response["description"] = SUCCESS[op["operationId"]]
        if status in {"200", "201"}:
            response["content"]["application/json"]["example"] = examples[op["operationId"]]
        if status == "204":
            response["description"] += " No response body."
        if status == "401":
            response["headers"] = {
                "WWW-Authenticate": {"schema": {"type": "string"}, "example": "Bearer"}
            }
        elif level != "public" and status not in {"408", "413"}:
            # Body checks run before authentication and rate limiting.
            response["headers"] = {
                name: {"schema": {"type": "integer"}, "description": description}
                for name, description in {
                    "X-RateLimit-Limit": "Window limit per account or, for unauthenticated attempts, per client IP.",
                    "X-RateLimit-Remaining": "Requests still available.",
                    "X-RateLimit-Reset": "Window reset time in Unix seconds.",
                }.items()
            }
            if status == "429":
                response["headers"]["Retry-After"] = {
                    "schema": {"type": "integer"},
                    "description": "Seconds to wait before retrying.",
                }


def _describe_conditions(schemas):
    # Keep conditional requirements separate from ReDoc's unconditional field list.
    # PATCH also uses stored values, so the creation rules only apply to POST.
    def supplied(name, condition):
        return {"required": [name], "properties": {name: condition}}

    dated = supplied("due_date", {"type": "string"})
    timed = supplied("due_time", {"type": "string"})
    schemas["TaskCreate"]["dependentSchemas"] = {
        "due_time": {"if": timed, "then": dated},
        "recurrence": {"if": supplied("recurrence", {"type": "object"}), "then": dated},
        "reminder": {
            "allOf": [
                {"if": supplied("reminder", {"type": "integer"}), "then": timed},
                {"if": supplied("reminder", {"type": "object"}), "then": {**dated, "not": timed}},
            ]
        },
    }
    schemas["MonthlyWeekday"]["dependentSchemas"] = {
        "weekday": {
            "if": supplied("weekday", {"const": "workday"}),
            "then": supplied("working_days", {"type": "array"}),
            "else": {"properties": {"working_days": {"type": "null"}}},
        }
    }

    def fixed(frequency):
        return {"properties": {"frequency": {"const": frequency}, "mode": {"const": "fixed"}}}

    monthly = [
        supplied("month_days", {"minItems": 1}),
        supplied("monthly_weekday", {"type": "object"}),
        supplied("last_day", {"const": True}),
        supplied("days_before_end", {"type": "integer"}),
    ]
    schemas["Recurrence"]["dependentSchemas"] = {
        "frequency": {"if": {"anyOf": monthly}, "then": {**fixed("month"), "oneOf": monthly}},
        "weekdays": {"if": supplied("weekdays", {"minItems": 1}), "then": fixed("week")},
        "months": {"if": supplied("months", {"minItems": 1}), "then": fixed("year")},
        "use_working_days": {
            "if": supplied("use_working_days", {"const": True}),
            "then": {
                "required": ["weekdays"],
                "properties": {"weekdays": {"minItems": 1}, "interval": {"const": 1}},
            },
        },
        "mode": {
            "if": supplied("mode", {"const": "completion"}),
            "then": {"properties": {"overdue": {"const": "skip"}}},
        },
        "until": {
            "if": supplied("until", {"type": "string"}),
            "then": {"properties": {"remaining": {"type": "null"}}},
        },
    }


def _describe_schemas(schemas):
    _describe_conditions(schemas)
    for unused in ("HTTPValidationError", "ValidationError"):
        schemas.pop(unused, None)
    priority = schemas["TaskCreate"]["properties"]["priority"]
    priority.pop("default", None)
    priority["description"] = "Omit to use the account's default priority, initially `medium`."
    overdue = schemas["Recurrence"]["properties"]["overdue"]
    overdue.pop("default", None)
    overdue["description"] = (
        "For fixed schedules, omitting `overdue` uses the account default for new series and "
        "previews and keeps the current policy for edits. Completion-based schedules require `skip`."
    )
    schemas["TaskUpdate"]["properties"]["scope"]["description"] = (
        "Use `one` for this occurrence or `future` for this and subsequent occurrences. "
        "Changes to `recurrence` always affect the series."
    )
    item = schemas["TaskListItem"]["properties"]
    item["overdue"]["description"] = (
        "True for active tasks matching `view=overdue`, including past all-day tasks. Omitted otherwise."
    )
    item["final_occurrence"]["description"] = (
        "True for open tasks matching `series_status=final` by count, end date or calendar limit. Omitted otherwise."
    )
    for schema in schemas.values():
        # ReDoc otherwise repeats generated field titles for every nullable branch.
        for prop in schema.get("properties", {}).values():
            prop.pop("title", None)
        for key, detail in {
            "is_primary": "True for the account's protected workspace, initially named Personal. Renaming it or changing the preferred workspace leaves this flag unchanged.",
            "open_count": "Incomplete tasks in this workspace, including paused tasks.",
            "reminder": "[Email reminder](#section/Guides/Email-reminders) in minutes before a timed deadline, or a local day and time for an all-day task.",
            "series_time": "Local time for future occurrences, which may differ from this task’s time.",
            "scheduled_date": "Occurrence date before one-off edits to the due date.",
            "anchor_day": "Intended day of the month, preserved across shorter months.",
            "snoozed_until": "UTC time of the next email while this reminder is snoozed.",
            "on_time": "Completions on time in the account timezone at completion. Later timezone changes preserve this result.",
            "reminder_at": "Calculated UTC reminder time for this occurrence. Independent of delivery status.",
            "days_before": "0 on the due date or 1 on the previous day.",
            "time": "Local reminder time in 24-hour `HH:MM` format.",
            "due_time": "Local time in 24-hour `HH:MM` format. Requires `due_date`. Repeated times use the first occurrence. Skipped times move to the first valid minute after the gap.",
            "due_date": "Calendar date in the account timezone (`YYYY-MM-DD`).",
            "tag_ids": "Up to ten distinct tag IDs.",
            "weekdays": WEEKDAY_NUMBERING,
            "weekday": WEEKDAY_NUMBERING
            + " Use `weekday` for Monday–Friday or `workday` for `working_days`.",
            "working_days": WEEKDAY_NUMBERING
            + " Required for `workday`, otherwise omitted or null.",
            "updated_at": "Pass as `expected_updated_at` to detect concurrent edits.",
        }.items():
            if key in schema.get("properties", {}):
                schema["properties"][key]["description"] = detail

    for kind in ("TaskCreate", "TaskUpdate"):
        fields = schemas[kind]["properties"]
        fields["title"]["description"] = "Nonblank title after trimming."
    for kind in ("WorkspaceCreate", "WorkspaceUpdate", "TagCreate", "TagUpdate"):
        schemas[kind]["properties"]["name"]["description"] = (
            "Nonblank after trimming, unique per account ignoring case."
        )

    descriptions = {
        "TaskCreate": {
            "tag_ids": "Up to ten distinct IDs from `GET /tags`. Hidden or duplicate IDs return 422.",
            "reminder": "[Email reminder](#section/Guides/Email-reminders) in minutes for timed tasks or a day and time for all-day tasks. Send null to skip the account default.",
        },
        "TaskUpdate": {
            "recurrence": "Full replacement rule, or null to stop repeating.",
            "tag_ids": "Replace all tags with up to ten distinct visible IDs. Send `[]` to clear.",
            "due_date": "Local date. Clearing it removes the time and reminder. Stop an active series in the same request.",
            "reminder": "Omit to keep, send null to clear. Any value you resend must still be [deliverable](#section/Guides/Email-reminders).",
        },
        "TaskPage": {
            "refresh_after": "Seconds until the next timed deadline today in this workspace or an earlier snooze expiry on this page."
        },
        "TagRead": {
            "task_count": "Visible tasks with this tag, including paused and completed tasks."
        },
        "TaggedTask": {"workspace": "Current workspace name."},
        "PauseRequest": {
            "resume_on": "Future local date that leaves a valid occurrence. Omit or send null to pause indefinitely."
        },
        "Recurrence": {
            "weekdays": WEEKDAY_NUMBERING + " Fixed weekly rules only.",
            "use_working_days": "Supply `weekdays` explicitly and use interval 1.",
            "months": "Month numbers for fixed yearly schedules only.",
            "until": "Inclusive end date on or after the first scheduled date. Omit `remaining`.",
            "remaining": "Count including this occurrence. Omit `until`.",
        },
        "MonthlyWeekday": {"position": "First through fourth matching day, or −1 for the last."},
        "Schedule": {
            "remaining": "Occurrences left including the current one if shown, zero when exhausted or null without a count limit.",
            "final": "Last date, possibly beyond the preview for count limits, or null if unknown or exhausted.",
        },
        "ActivityReport": {
            "days": "Local dates with matching events.",
            "tasks": "Current tasks matching the filters, independent of report dates.",
            "hours": "Elapsed hours from local midnight on the end date (23 or 25 across a one-hour clock change).",
        },
        "DailyActivity": {
            "dated": "Completions with a due date, including timed tasks.",
            "seconds": "Total elapsed seconds for completed tasks, excluding pauses and time before a generated task’s due day.",
            "generated": "Generated occurrences, counted separately from `created`.",
            "on_time": "Dated completions by the deadline or by the end of the local due date. Later timezone changes preserve the result.",
        },
        "SeriesActivity": {
            "state": "Current matching occurrence status, or `history` if none matches.",
            "streak": "Consecutive completions in filtered events. Skipped or missed occurrences reset it.",
            "longest": "Longest completion streak in those events.",
        },
        "RecurringActivity": {
            "forecast": "Projected successors of active tasks from today through six days ahead, using future workspace and priority."
        },
        "HistoryEvent": {
            "id": "Task ID shared by events for the same task.",
            "occurred_at": "Event time, including local noon for calculated misses.",
            "kind": "Recorded event (`completed` for both `on_time` and `late`).",
        },
    }
    schemas["HistoryEvent"]["description"] = (
        "Task ID, title and workspace are current and become null after deletion. "
        "Due values and series ID describe the event."
    )
    schemas["Recurrence"]["description"] = (
        "Choose at most one fixed monthly pattern (`month_days`, `monthly_weekday`, "
        "`last_day` or `days_before_end`). Date lists are sorted and deduplicated."
    )
    schemas["Schedule"]["properties"]["dates"]["maxItems"] = 10
    for name, fields in descriptions.items():
        for key, detail in fields.items():
            schemas[name]["properties"][key]["description"] = detail


def _response_examples():
    task = {
        **BODIES["create_task"],
        "id": TASK_ID,
        "completed": False,
        "completed_at": None,
        "tag_ids": [],
        "paused": False,
        "resume_on": None,
        "recurrence": None,
        "series_id": None,
        "scheduled_date": None,
        "anchor_day": None,
        "created_at": "2030-01-01T08:00:00Z",
        "updated_at": "2030-01-01T08:00:00Z",
    }
    tag = {**TAG, "id": TAG_ID, "task_count": 0}
    series = {
        **task,
        **PREVIEW,
        "recurrence": SavedRecurrence.model_validate(PATTERN).model_dump(mode="json"),
        "series_time": "10:30",
        "due_time": "10:30",
        "updated_at": SERIES_VERSION,
        "id": RECURRING_TASK_ID,
        "series_id": "95081d02-c683-4d4a-b1af-2476421ceca7",
        "title": "Review open support requests",
        "description": "Assign an owner before standup.",
        "tag_ids": [tag["id"]],
    }
    workspace = {
        **BODIES["create_workspace"],
        "id": WORKSPACE_ID,
        "color": "sage",
        "is_primary": False,
        "open_count": 0,
    }
    assigned = {**task, "tag_ids": [tag["id"]], "updated_at": TASK_VERSION}
    tagged = [assigned, series]
    completed_at = "2030-01-02T10:00:00Z"
    completed = {
        **assigned,
        "completed": True,
        "completed_at": completed_at,
        "updated_at": completed_at,
    }
    in_use = {**tag, "task_count": len(tagged)}
    active_workspace = {**workspace, "open_count": len(tagged)}
    snapshot_fields = (
        "workspace_id",
        "id",
        "title",
        "priority",
        "due_date",
        "completed",
        "completed_at",
        "paused",
    )
    tagged_fields = ("id", "title", "description", "due_date", "due_time", "paused", "completed")
    return {
        "list_tasks": {
            "items": [
                {**assigned, "reminder_at": "2030-01-07T09:15:00Z"},
                {**series, "reminder_at": "2030-01-07T10:15:00Z"},
            ],
            "total": 2,
            "page": 1,
            "page_size": 10,
            "counts": {
                "all": 2,
                "open": 2,
                "active": 2,
                "paused": 0,
                "completed": 0,
                "upcoming": 2,
                "overdue": 0,
                "due_today": 0,
            },
        },
        "create_task": task,
        "get_task": assigned,
        "update_task": completed,
        "pause_series": {**series, "paused": True, "updated_at": PAUSED_VERSION},
        "resume_series": {**series, "updated_at": "2030-01-03T09:15:00Z"},
        "list_tags": [in_use],
        "create_tag": tag,
        "update_tag": {**in_use, **BODIES["update_tag"]},
        "list_workspaces": [
            {
                **workspace,
                "id": "3b434274-27ed-4876-86f1-d9c19e135562",
                "is_primary": True,
                "name": "Personal",
                "icon": "home",
            },
            active_workspace,
        ],
        "create_workspace": workspace,
        "update_workspace": {**active_workspace, **BODIES["update_workspace"]},
        "get_health": {"status": "ok"},
        "get_activity_report": {
            "days": [
                {
                    "day": "2030-01-02",
                    "created": 0,
                    "completed": 1,
                    "dated": 1,
                    "on_time": 1,
                    "seconds": 93600,
                    "reopened": 0,
                    "deleted": 0,
                    "rescheduled": 0,
                    "generated": 0,
                    "skipped": 0,
                    "missed": 0,
                    "paused": 0,
                    "resumed": 0,
                    "schedule_changed": 0,
                    "stopped": 0,
                    "deleted_open": 0,
                }
            ],
            "tasks": [
                {
                    **{key: item[key] for key in snapshot_fields},
                    "created": item["created_at"][:10],
                    "due_at": f"{item['due_date']}T{item['due_time']}:00Z",
                }
                for item in (series, completed)
            ],
            "timezone": "UTC",
            # The example report runs January 3, before the pause.
            "recurring": {
                "series": [
                    {
                        "id": series["series_id"],
                        "title": series["title"],
                        "state": "active",
                        "completed": 0,
                        "skipped": 0,
                        "missed": 0,
                        "generated": 0,
                        "paused": 0,
                        "resumed": 0,
                        "schedule_changed": 0,
                        "stopped": 0,
                        "on_time": 0,
                        "streak": 0,
                        "longest": 0,
                    }
                ],
                "forecast": [
                    {
                        "due_date": "2030-01-09",
                        "priority": series["priority"],
                        "workspace_id": WORKSPACE_ID,
                    }
                ],
            },
        },
        "list_task_history": {
            "page": 1,
            "page_size": 25,
            "total": 1,
            "items": [
                {
                    "id": task["id"],
                    "workspace_id": task["workspace_id"],
                    "title": task["title"],
                    "occurred_at": completed_at,
                    "series_id": None,
                    "kind": "completed",
                    "previous_due": None,
                    "due_date": task["due_date"],
                    "previous_due_time": None,
                    "due_time": task["due_time"],
                }
            ],
        },
        "list_tagged_tasks": {
            "page": 1,
            "page_size": 10,
            "total": 2,
            "items": [
                {
                    **{key: item[key] for key in tagged_fields},
                    "workspace": workspace["name"],
                }
                for item in tagged
            ],
        },
        "preview_recurrence": ["2030-01-09", "2030-01-11", "2030-01-14"],
        "preview_schedule": {
            "dates": ["2030-01-07", "2030-01-09"],
            "final": "2030-01-09",
            "remaining": 2,
        },
    }


def page() -> str:
    return Path(__file__).with_name("redoc.html").read_text()
