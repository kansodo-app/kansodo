Use the REST API to build an agenda, automate recurring tasks or report on completed work. Requests and responses use JSON over HTTPS.

# Getting started

## Quick start

1. Go to **Your account → Developer → Generate new token** and choose **Read-only**.
2. Save the token securely. You'll only see it once.
3. Replace `https://kansodo.example` with your server address. Run this in Bash and paste the token at the hidden prompt.

<div class="guide-samples">

```bash
export KANSODO_API="https://kansodo.example/api/v1"
read -rs -p "Kansodo token: " KANSODO_TOKEN </dev/tty
export KANSODO_TOKEN

curl -i "$KANSODO_API/workspaces" \
  -H "Authorization: Bearer $KANSODO_TOKEN"
```

</div>

**HTTP 200** returns an array of accessible workspaces. Copy an `id` into `export WORKSPACE_ID="<id>"`. If the array is empty, check the token's workspace selection.

Response timestamps use UTC with a `Z` suffix, for example `2030-01-07T09:15:00Z`. Task dates and times such as `due_date` and `due_time` use the account timezone.

## Authentication

Send `Authorization: Bearer <token>` over HTTPS on every request except `GET /health`.

- Choose the [minimum permission](#section/Getting-started/Permission-matrix) you need. Tokens cover all workspaces, including future ones, unless you choose **Selected workspaces**.
- Keep tokens out of URLs, browser code, logs and source control. [Revoke exposed tokens](#section/Getting-started/Token-management) immediately.

## Permission matrix

Choose the minimum permissions your integration needs. **Read and write** includes all **Read-only** permissions. **Full task access** includes both lower levels. Preview requests use POST but only require read access. **All workspaces** means a token restricted to selected workspaces cannot perform that operation.

{{permissions}}

**Tag edits across workspaces**

To [rename a tag](#operation/update_tag), use a token with **Full task access** to **All workspaces** and send `{"name": "Reviews"}` with `PATCH /tags/{tag_id}`. This preserves the current color. You can also change just the color or supply both fields. Creating a tag requires both.

**Recurring tasks across workspaces**

If you move just one occurrence, a token with access to its current workspace can still read it. Editing, completing, deleting, pausing, resuming or skipping it requires access to both the current workspace and the workspace for future occurrences. Without both, these requests return HTTP 404.

## API limits

| Resource                 | Limit                                                               |
| ------------------------ | ------------------------------------------------------------------- |
| Authenticated requests   | 1,000 per account per 15 minutes across personal tokens             |
| Unauthenticated attempts | 100 per minute per client IP                                        |
| JSON request body        | 64 KiB, with 15 seconds for the API to receive the body              |
| Personal tokens          | 10 per account, including expired tokens until revoked              |
| Workspaces               | 10 including the primary workspace. Names up to 60 characters       |
| Tasks                    | 10,000 per account across all workspaces, including completed tasks |
| Task text                | Title 1–200 characters, description up to 5,000, search up to 200   |
| Tags                     | 100 per account, 10 per task, names up to 30 characters             |
| Paginated results        | 25 by default, 1–100 items per page. Page numbers 1–1,000,000        |
| Recurrence               | Interval 1–999, remaining occurrences 1–9,999                       |
| Previews                 | Up to 3 following dates or 10 schedule dates                        |

The developer quota uses a fixed window on each API process. Counters reset on restart. See [Handling rate limits](#section/Getting-started/Handling-rate-limits) for retry guidance.

An automatic skip of the last occurrence removes that task from workspace and tag counts and frees a task slot. When the account is full, creating a task checks for automatic skips before returning HTTP 409. A token limited to selected workspaces can only advance series whose current and future workspaces it can access. A series outside that scope can still count toward the limit until the web app or a token with access refreshes it.

## Handling rate limits

<div class="guide-row">

<div>

All personal tokens on an account share **1,000 requests every 15 minutes** on each API process. After a successful request, check `X-RateLimit-Remaining` before sending a batch. If it reaches zero, wait until `X-RateLimit-Reset`.

**Read the response headers**

| Header                  | Meaning                                      |
| ----------------------- | -------------------------------------------- |
| `X-RateLimit-Limit`     | Maximum requests in the window               |
| `X-RateLimit-Remaining` | Requests still available                     |
| `X-RateLimit-Reset`     | Reset time in Unix seconds                   |
| `Retry-After`           | On HTTP 429, seconds to wait before retrying |

**Recover from HTTP 429**

Pause requests across your workers for at least the number of seconds in `Retry-After`. If the header is missing, double the delay after each attempt. Add a small random delay so workers don't all retry at once.

> With `Retry-After: 42`, wait at least 42 seconds. Each example makes at most four attempts and raises an error if the last one fails.

**Which requests can I retry?**

Both examples retry a GET request. Before repeating a write after a timeout, check whether the original request succeeded to avoid creating duplicate tasks.

</div>

<div class="guide-samples">

**Rate limit response**

```http
HTTP/1.1 429 Too Many Requests
X-RateLimit-Limit: 1000
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1893456042
Retry-After: 42
```

**Retry with exponential backoff**

Python · requests

```python
import os
import random
import time

import requests

base = os.environ["KANSODO_API"]
token = os.environ["KANSODO_TOKEN"]
headers = {"Authorization": f"Bearer {token}"}

for attempt in range(4):
    r = requests.get(
        f"{base}/tasks",
        headers=headers,
        timeout=15,
    )
    if r.status_code != 429 or attempt == 3:
        r.raise_for_status()
        print(r.json())
        break

    wait = r.headers.get("Retry-After")
    delay = int(wait) if wait else 2**attempt
    time.sleep(delay + random.random())
```

JavaScript · Node.js

```javascript
import { setTimeout as sleep } from 'node:timers/promises';

const base = process.env.KANSODO_API;
const token = process.env.KANSODO_TOKEN;
const headers = {
  Authorization: `Bearer ${token}`,
};

for (let attempt = 0; attempt < 4; attempt++) {
  const res = await fetch(`${base}/tasks`, {
    headers,
    signal: AbortSignal.timeout(15000),
  });
  if (res.status !== 429 || attempt === 3) {
    if (!res.ok) {
      throw new Error(await res.text());
    }
    console.log(await res.json());
    break;
  }

  await res.body?.cancel();
  const wait = res.headers.get('Retry-After');
  const delay = wait ? Number(wait) : 2 ** attempt;
  await sleep((delay + Math.random()) * 1000);
}
```

</div>

</div>

## Error reference

If you can't connect, try `GET /health` without a token.

Check status and content type before parsing. JSON errors usually include a `detail` string. For example, a read-only token that tries to create a task receives HTTP 403 with this body.

<div class="guide-samples">

```json
{
  "detail": "This token does not have the required permission."
}
```

</div>

| Status    | Likely cause                          | Recovery                                                                                                                                                     |
| --------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 401       | Missing, expired or revoked token     | Check the `Authorization` header and Bearer token. Replace an expired token and update the integration.                                                      |
| 403       | Permission or IP restriction          | Check the token's permissions, workspace scope and IP allowlist.                                                                                             |
| 404       | Unknown ID or inaccessible workspace  | Check the ID and workspace. For a recurring task you can read but can't edit, check [access to both workspaces](#section/Getting-started/Permission-matrix). |
| 405       | Unsupported HTTP method               | Check the verb and path in the reference.                                                                                                                    |
| 408       | Incomplete request body               | The API stopped waiting for the upload before processing it. Check your connection and verify the result of any write before retrying.                       |
| 409       | Stale edit, duplicate name or quota   | Fetch the current state, resolve the conflict or free capacity.                                                                                              |
| 413       | Request too large                     | Reduce the encoded JSON body to 64 KiB or less. A gateway may return plain text without a content type. Check the status before parsing JSON.                |
| 422       | Invalid fields or conflicting filters | Check query names, required fields, ID formats, dates and [reminder settings](#section/Guides/Email-reminders).                                               |
| 429       | Request window exhausted              | Wait for `Retry-After` and coordinate retries across integrations.                                                                                           |
| 500 / 503 | Internal or temporary service failure | Check health and retry reads with backoff. Verify writes before retrying.                                                                                    |

**A skip can reuse the task ID or remove the final occurrence.** An expired `auto_skip` occurrence can return 409 before it advances. Afterward, an unguarded edit or delete could affect the next occurrence.

For task updates, deletes, pauses, resumes and skips, URL-encode the `updated_at` you read as the `expected_updated_at` query parameter. After 404 or 409, reload and compare `series_id` and `scheduled_date` before retrying. Tag and workspace edits have no version check.

After a timeout, check whether the resource was created before repeating a POST. A successful 204 has no body.

**Local development**

If curl doesn't trust your local server's certificate, run it from the repository root with `--cacert dev/certs/kansodo-local-ca.crt` or trust the local certificate authority.

## Token management

In **Your account → Developer → Tokens**, you can change a token's name, permissions or workspace selection without changing its secret. Creating, regenerating or expanding access requires a sign-in less than five minutes old.

**Access and expiration**

- Tokens limited to selected workspaces can only see tags used there. Managing tags or workspaces requires access to all workspaces and **Full task access**.
- Fixed expiration dates stay the same with use. **Never** keeps a token valid until revocation, regeneration or account deletion. Signing out leaves tokens active.
- **Regenerate** replaces the secret immediately with a new expiration (default 90 days). Update every integration that uses it. **Revoke** stops access immediately.

**IP restrictions**

Enable **Limit access by IP address** and enter up to 100 IPv4 or IPv6 addresses or CIDR ranges such as `192.0.2.0/24`. Use the outbound IP Kansodo sees, including any VPN or NAT gateway. Changes apply immediately and survive regeneration. Other addresses receive HTTP 403.

**Monitoring**

- **Activity** shows the latest 100 authenticated requests across tokens, including source IP, path, status and time to response headers. Query values and bodies are omitted.
- **Usage** shows request volume, errors and response times beyond the activity log. HTTP 4xx and 5xx count as failures. Select a token to see its busiest endpoints.

# Guides

The examples use Bash with curl, Python 3 with `requests` or Node.js 22 or later. Install the Python dependency with `python -m pip install requests`. Save JavaScript examples as `.mjs` files and run them with Node.js.

Run the [quick start](#section/Getting-started/Quick-start) to set the environment variables. Operation examples are independent. Replace sample IDs, dates and `updated_at` values with your own. For writes, use a disposable workspace and a token with the required permissions.

## Daily agenda

To build a morning digest, start with the Today view. Both examples list today's active tasks using the entered local time, which can differ from the [effective deadline](#section/Guides/Email-reminders) when clocks change. If you omit `workspace_id`, the API uses the primary workspace or, if your token excludes it, the oldest accessible workspace. Set `workspace_id` to choose a different workspace.

For overdue items, request `view=overdue` separately. A timed task due earlier today can appear in both views. Deduplicate by task ID when merging results.

<div class="guide-samples">

Python · requests

```python
import os
import requests

base = os.environ["KANSODO_API"]
token = os.environ["KANSODO_TOKEN"]
headers = {"Authorization": f"Bearer {token}"}
params = {
    "view": "today",
    "sort": "due",
    "page": 1,
    "page_size": 100,
}
while True:
    r = requests.get(
        base + "/tasks",
        headers=headers,
        params=params,
        timeout=15,
    )
    r.raise_for_status()
    data = r.json()
    for task in data["items"]:
        when = task["due_time"] or "All day"
        print(when, task["title"])
    seen = data["page"] * data["page_size"]
    if seen >= data["total"]:
        break
    params["page"] += 1
```

JavaScript · Node.js

```javascript
const base = process.env.KANSODO_API;
const token = process.env.KANSODO_TOKEN;
const headers = {
  Authorization: `Bearer ${token}`,
};
const url = new URL(base + '/tasks');
url.search = new URLSearchParams({
  view: 'today',
  sort: 'due',
  page_size: 100,
});

for (let page = 1; ; page++) {
  url.searchParams.set('page', page);
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(await res.text());

  const data = await res.json();
  for (const task of data.items) {
    const when = task.due_time || 'All day';
    console.log(when, task.title);
  }
  if (data.page * data.page_size >= data.total) {
    break;
  }
}
```

</div>

## Email reminders

Use a **Read and write** token to set one reminder per dated task. These `POST /tasks` examples use the account timezone.

**Timed task · 09:45 for a 10:00 deadline**

Set `reminder` to whole minutes before the deadline, from `0` (at due time) to `40320` (28 days).

Deadlines and reminders use the same rule when clocks change. A repeated local time uses its first occurrence. A skipped local time moves to the first valid minute after the gap. For example, if the clock jumps from 01:59 to 03:00, a 02:30 deadline becomes 03:00. A 15-minute reminder fires 15 elapsed minutes before that instant.

<div class="guide-samples">

```json
{
  "title": "Submit expense report",
  "due_date": "2030-01-07",
  "due_time": "10:00",
  "reminder": 15
}
```

</div>

**All-day task · 09:00 the day before**

Omit `due_time`. Use `days_before` of `0` (due date) or `1` (previous day) and a 24-hour `time` (`HH:MM`).

<div class="guide-samples">

```json
{
  "title": "Archive receipts",
  "due_date": "2030-01-07",
  "reminder": {
    "days_before": 1,
    "time": "09:00"
  }
}
```

</div>

**Defaults and changes**

| Request                         | Omit `reminder`          | Set to `null` |
| ------------------------------- | ------------------------ | ------------- |
| [POST](#operation/create_task)  | Use the matching default | No reminder   |
| [PATCH](#operation/update_task) | Keep the reminder        | Remove it     |

Timed and all-day defaults start at **None** under **Your account → Reminders**.

New or rescheduled reminders require an active task, email reminders enabled and a delivery time in the future. This includes defaults, active deadline changes and unchanged reminders you resend. Otherwise the API returns HTTP 422 without saving the change. Send `"reminder": null` to opt out. Disabling email keeps existing settings. Omit `reminder` for unrelated edits.

Clearing the due date removes the time and reminder. An active series requires a due date. Clearing it alone returns HTTP 422. To stop the series and clear the date together, send `{"recurrence": null, "due_date": null}`.

When adding or removing a due time, change the reminder to match the new task type or set `reminder` to `null` in the same request. An incompatible reminder returns HTTP 422 and the task stays unchanged.

**Delivery**

- **Recipient** — Kansodo sends to the owner's verified address. Email changes apply after confirmation.
- **Recurring tasks** — Only the active occurrence triggers email. Edits default to `"scope": "one"`. Use `"scope": "future"` to include later occurrences.
- **Scheduled time** — [List tasks](#operation/list_tasks) shows `reminder_at` in UTC for active reminders, even when email is disabled. It does not confirm delivery. While a reminder is snoozed, `snoozed_until` gives the new email time in UTC. The deadline stays the same.

## Automate a weekly review

**Create the series** with a **Read and write** token. If you used the read-only token from Quick start, replace it in `KANSODO_TOKEN`. Set `WORKSPACE_ID` to the ID of a disposable workspace from `GET /workspaces`.

Run either example to create the series without a reminder. Save the printed task ID and version. Kansodo schedules later occurrences. To add tags, include IDs from `GET /tags` in `tag_ids`.

These examples set `priority` to `high`. Omit it when you [create a task](#operation/create_task) to use the account's current default, initially `medium`. Changing the default leaves existing tasks unchanged.

<div class="guide-samples">

Python · requests

```python
import os
import requests

base = os.environ["KANSODO_API"]
token = os.environ["KANSODO_TOKEN"]
headers = {"Authorization": f"Bearer {token}"}

payload = {
    "workspace_id": os.environ["WORKSPACE_ID"],
    "title": "Review open support requests",
    "description": "Assign an owner before standup.",
    "priority": "high",
    "due_date": "2030-01-07",
    "due_time": "09:30",
    "reminder": None,
    "recurrence": {"frequency": "week", "weekdays": [0], "remaining": 12},
}
res = requests.post(
    base + "/tasks",
    headers=headers,
    json=payload,
    timeout=15,
)
res.raise_for_status()
task = res.json()
print(task["id"], task["updated_at"])
```

JavaScript · Node.js

```javascript
const base = process.env.KANSODO_API;
const token = process.env.KANSODO_TOKEN;
const headers = {
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
};

const workspaceId = process.env.WORKSPACE_ID;
if (!workspaceId) {
  throw new Error('Set WORKSPACE_ID first.');
}

const payload = {
  workspace_id: workspaceId,
  title: 'Review open support requests',
  description: 'Assign an owner before standup.',
  priority: 'high',
  due_date: '2030-01-07',
  due_time: '09:30',
  reminder: null,
  recurrence: {
    frequency: 'week',
    weekdays: [0],
    remaining: 12,
  },
};
const res = await fetch(base + '/tasks', {
  method: 'POST',
  headers,
  body: JSON.stringify(payload),
});
if (!res.ok) throw new Error(await res.text());
const task = await res.json();
console.log(task.id, task.updated_at);
```

</div>

**Complete the current occurrence** when the work is done. Set `TASK_ID` and `UPDATED_AT` to the two values you saved. On conflict, [check the occurrence](#section/Getting-started/Error-reference) before retrying.

PATCH returns the finished task. To find a successor, page through `GET /tasks?status=open&task_type=recurring` in each relevant workspace and match `series_id` locally. A successor has a new ID. Reopening the finished task leaves its successor unchanged.

Use `"scope": "future"` to edit this and subsequent occurrences. **Supplying `recurrence` replaces the whole rule regardless of scope.** To keep 12 occurrences while changing to alternate Mondays, send `{"recurrence":{"frequency":"week","interval":2,"weekdays":[0],"remaining":12}}`.

<div class="guide-samples">

Python · requests

```python
import os
import requests

base = os.environ["KANSODO_API"]
token = os.environ["KANSODO_TOKEN"]
headers = {"Authorization": f"Bearer {token}"}

task_id = os.environ["TASK_ID"]
res = requests.patch(
    f"{base}/tasks/{task_id}",
    params={"expected_updated_at": os.environ["UPDATED_AT"]},
    headers=headers,
    json={"completed": True},
    timeout=15,
)
res.raise_for_status()
print(res.json())
```

JavaScript · Node.js

```javascript
const base = process.env.KANSODO_API;
const token = process.env.KANSODO_TOKEN;
const headers = {
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
};

const id = process.env.TASK_ID;
const url = new URL(`${base}/tasks/${id}`);
url.searchParams.set(
  'expected_updated_at', process.env.UPDATED_AT,
);
const res = await fetch(url, {
  method: 'PATCH',
  headers,
  body: JSON.stringify({ completed: true }),
});
if (!res.ok) throw new Error(await res.text());
console.log(await res.json());
```

</div>

## Activity reports

Each example counts completions in an inclusive date range across workspaces. Change both dates together. Add `hourly=true` to include hourly totals in the `hours` array for the `end` date only. Add `workspace_id` to limit the report to one workspace.

For the underlying completion events, request `GET /task-history?kind=completed&start=2030-01-01&end=2030-01-31`. The report's `tasks` collection is a current snapshot. Use `days` for dates with activity and `on_time / dated` for the on-time rate when `dated` is positive.

Use `status` on `GET /analytics` and `GET /task-history` to filter by the task's **current** status, even for older events. Only `all` includes events for deleted tasks. For example, `GET /analytics?status=open` includes paused tasks in the snapshot. Check each task's `paused` flag to distinguish it from an active task. Forecasts exclude paused tasks.

Task type in history reflects the event. Stopping a series turns the current task into a one-time task while earlier events stay recurring. A timezone change regroups events by local date. Each completion keeps its original on-time or late result, including all-day tasks.

Task history and recurrence rules use Monday (0) through Sunday (6). To find Monday completions, request `GET /task-history?kind=completed&start=2030-01-01&end=2030-01-31&weekday=0`. The filter uses the event date in the account timezone. Changing the first day of the calendar week leaves these numbers unchanged.

<div class="guide-samples">

Python · requests

```python
import os
import requests

base = os.environ["KANSODO_API"]
token = os.environ["KANSODO_TOKEN"]
headers = {"Authorization": f"Bearer {token}"}

params = {
    "start": "2030-01-01",
    "end": "2030-01-31",
}
res = requests.get(
    base + "/analytics",
    headers=headers,
    params=params,
    timeout=15,
)
res.raise_for_status()
report = res.json()
total = sum(day["completed"] for day in report["days"])
print(report["timezone"], total)
```

JavaScript · Node.js

```javascript
const base = process.env.KANSODO_API;
const token = process.env.KANSODO_TOKEN;
const url = new URL(base + '/analytics');
url.search = new URLSearchParams({
  start: '2030-01-01',
  end: '2030-01-31',
});
const res = await fetch(url, {
  headers: { Authorization: `Bearer ${token}` },
});
if (!res.ok) throw new Error(await res.text());
const { days, timezone } = await res.json();
const total = days.reduce((sum, day) => sum + day.completed, 0);
console.log(timezone, total);
```

</div>

## Filtering and pagination

<div class="guide-row">

<div>

Unknown query parameters return HTTP 422 on all API operations. Omit unused filters instead of sending empty dates, IDs or the text `null`.

Task lists, tagged tasks, analytics and task history all accept repeated `priority` parameters. For example, `GET /analytics?priority=high&priority=medium` includes tasks with either priority. Pass up to three values. Omit `priority` or send `priority=all` by itself to include all priorities. Combining `all` with a specific priority returns HTTP 422.

History follows each task's current workspace and priority. After deletion each event uses the workspace and priority recorded when it happened. A restricted token needs access to the recorded workspace and, while the task exists, its current workspace. Forecasts use the priority scheduled for future occurrences.

Each account has one **primary workspace**, initially named Personal. It can be renamed but cannot be deleted. Use `is_primary` from [List workspaces](#operation/list_workspaces) to identify it. The **preferred workspace** controls which workspace opens in the web app. Changing that preference leaves API requests unchanged.

When you list or create tasks without `workspace_id`, the API uses the primary workspace or, if your token excludes it, the oldest accessible workspace. If all selected workspaces have been deleted, select a new workspace in Developer settings.

Use `GET /tasks` within one workspace. Filters narrow the results together. A named view overrides `status`. Today, upcoming and overdue only include active tasks.

The `counts` object covers the whole workspace before filtering or pagination. The `open` count matches the workspace's `open_count`.

- `all` counts open and completed tasks.
- `open` counts all incomplete tasks, including paused tasks.
- `active` counts open tasks that are not paused.
- `paused` counts paused recurring tasks.
- `completed` counts finished tasks.

The task list, analytics and task history accept `task_type=all` (the default), `one_time` or `recurring`. Use `series_status` separately on the task list to narrow the results by the state of a recurring series.

The task list includes `overdue: true` on tasks matching `view=overdue` and `final_occurrence: true` on tasks matching `series_status=final`. Both flags are omitted when false. Active tasks become overdue at their deadline or after an all-day due date. Reads can resume or advance series, but `auto_skip` waits until the local due date has passed.

Find open launch tasks in a workspace, tagged with both selected tags, due in the next seven days. Set `WORKSPACE_ID` from `GET /workspaces` and `TAG_A` and `TAG_B` from `GET /tags`.

| Query key               | How to use it                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `view`                  | `all`, `today`, `upcoming`, `overdue` or `completed`                                                          |
| `status`                | With `view=all` choose `all` (default), `open`, `active`, `paused` or `completed`.                            |
| `query`                 | Case-insensitive text in title or description. URL-encode spaces and symbols.                                 |
| `priority`              | Repeat for any combination of `high`, `medium` and `low`.                                                     |
| `sort`                  | `newest`, `priority` (high first) or `due` (earliest first, undated last)                                     |
| `due`                   | `today`, `tomorrow`, `week`, `month`, `none` or `custom`. Week and month cover 7 and 30 days including today. |
| `due_from` and `due_to` | Both required for `due=custom` only. Bounds are inclusive.                                                    |
| `tag_ids`               | Repeat IDs. Choose `tag_match=any` or `all`. Set `tag_match=untagged` and omit `tag_ids`.                     |
| `task_type`             | `all` (default), `one_time` or `recurring`                                                                      |
| `series_status`         | `active`, `paused`, `ending` or `final` for incomplete series                                                 |
| `frequency`             | `day`, `week`, `month` or `year`                                                                              |

Use `series_status=final` for the last occurrence of a series. This includes a series with one occurrence left or a date limit that rules out another occurrence if you complete the task today. Fixed schedules cap the saved count at the number of occurrences possible through `9999-12-31`. Use `series_status=ending` for all final occurrences plus series with three or fewer occurrences left or an end date on or before seven days from today.

For a custom period, try `GET /tasks?due=custom&due_from=2030-01-01&due_to=2030-01-31&sort=due`. For paused weekly schedules use `GET /tasks?series_status=paused&frequency=week`.

[Tasks](#operation/list_tasks), [tagged tasks](#operation/list_tagged_tasks) and [task history](#operation/list_task_history) accept the same pagination parameters. `page` starts at 1 and can be at most 1,000,000. `page_size` defaults to 25 and accepts 1–100. For example, `GET /tasks?page=2&page_size=50` requests results 51–100.

Each response includes `items`, `total`, `page` and `page_size`. The `total` counts all matching results before pagination. Stop when `page * page_size >= total`. A page past the last result returns an empty `items` array with the requested page and page size. On `GET /tasks`, the `counts` object describes the whole workspace before search and filters.

</div>

<div class="guide-samples">

```bash
curl -G "$KANSODO_API/tasks" \
  -H "Authorization: Bearer $KANSODO_TOKEN" \
  -d "workspace_id=$WORKSPACE_ID" \
  --data-urlencode "query=launch review" \
  -d status=open \
  -d priority=high \
  -d priority=medium \
  -d due=week \
  -d sort=due \
  -d tag_match=all \
  -d "tag_ids=$TAG_A" \
  -d "tag_ids=$TAG_B"
```

</div>

</div>

## Recurrence cookbook

Use JSON integers for counts and weekdays, booleans for switches and `YYYY-MM-DD` strings for calendar dates. Timed deadlines must resolve to UTC years 0001 through 9999. A request can specify just `frequency` in the rule. Saved tasks return every recurrence field, including defaults, empty lists and nulls.

Set the first `due_date` explicitly. Times are local `HH:MM` values in the account timezone. For each recipe below, use the JSON as the `recurrence` field of a task. Weekly schedules, monthly weekday patterns, working days and task history all use Monday (0) through Sunday (6).

**Every weekday**

<div class="guide-samples">

```json
{
  "frequency": "week",
  "weekdays": [0, 1, 2, 3, 4]
}
```

</div>

**Working days, Sunday through Thursday**. Send the actual weekday numbers to save this pattern.

<div class="guide-samples">

```json
{
  "frequency": "week",
  "weekdays": [0, 1, 2, 3, 6],
  "use_working_days": true
}
```

</div>

**Every other weekend**. Start on a Saturday to include that weekend's Sunday.

<div class="guide-samples">

```json
{
  "frequency": "week",
  "interval": 2,
  "weekdays": [5, 6]
}
```

</div>

**First and fifteenth of each month**

<div class="guide-samples">

```json
{
  "frequency": "month",
  "month_days": [1, 15]
}
```

</div>

**Last working day of the month**

<div class="guide-samples">

```json
{
  "frequency": "month",
  "monthly_weekday": {
    "position": -1,
    "weekday": "workday",
    "working_days": [0, 1, 2, 3, 4]
  }
}
```

</div>

**Two days before month-end**

<div class="guide-samples">

```json
{
  "frequency": "month",
  "days_before_end": 2
}
```

</div>

**Quarterly in January, April, July and October**

<div class="guide-samples">

```json
{
  "frequency": "year",
  "months": [1, 4, 7, 10]
}
```

</div>

**Fourteen days after completion**

<div class="guide-samples">

```json
{
  "frequency": "day",
  "interval": 14,
  "mode": "completion",
  "overdue": "skip"
}
```

</div>

Use at most one fixed monthly pattern (`month_days`, `monthly_weekday`, `last_day: true` or `days_before_end`). For a fixed schedule, `skip` advances past missed dates when the task is completed, `catch_up` handles each scheduled date in turn, and `auto_skip` advances overdue dates automatically.

If you omit `overdue` for a fixed schedule, new series and previews use your account's default. Edits to an existing fixed series keep its current policy. Completion-based schedules only support `skip`.

Choose either `until` for an inclusive end date or `remaining` for a count including the current task.

**Preview before creating**

Send the following body to [Preview a schedule](#operation/preview_schedule) with any token to see up to ten dates. The anchor preserves the intended day across shorter months. For [Preview next dates](#operation/preview_recurrence), omit `due_date` to see up to three following dates. Both endpoints reject unknown fields with HTTP 422.

<div class="guide-samples">

```json
{
  "due_date": "2030-01-31",
  "scheduled_date": "2030-01-31",
  "anchor_day": 31,
  "recurrence": {
    "frequency": "month",
    "last_day": true,
    "remaining": 3
  }
}
```

</div>

This schedule runs on January 31, February 28 and March 31. When pausing or skipping an existing occurrence, use its returned `scheduled_date` even if its due date has changed.
