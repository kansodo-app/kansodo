from datetime import UTC, date, datetime
from unittest.mock import patch
from uuid import UUID, uuid4

import pytest
from api_helpers import create_token
from kansodo.db.models import Task
from kansodo.recurrence import next_date
from kansodo.schemas import MonthlyWeekday, Preferences, Recurrence


@pytest.mark.parametrize(
    "rule,start,anchor,today,expected",
    [
        ({"frequency": "month"}, "2027-01-31", 31, "2027-01-31", "2027-02-28"),
        ({"frequency": "month"}, "2027-02-28", 31, "2027-02-28", "2027-03-31"),
        ({"frequency": "month", "last_day": True}, "2028-02-29", 29, "2028-02-29", "2028-03-31"),
        ({"frequency": "year"}, "2027-02-28", 29, "2027-02-28", "2028-02-29"),
        (
            {"frequency": "week", "interval": 2, "weekdays": [0, 2, 4]},
            "2027-01-08",
            8,
            "2027-01-10",
            "2027-01-18",
        ),
        ({"frequency": "week"}, "2027-01-04", 4, "2027-01-20", "2027-01-25"),
        ({"frequency": "week", "mode": "completion"}, "2027-01-04", 4, "2027-01-20", "2027-01-27"),
        ({"frequency": "day", "until": "2027-01-20"}, "2027-01-04", 4, "2027-01-20", None),
        ({"frequency": "day"}, "9999-12-31", 31, "9999-12-31", None),
    ],
)
def test_next_date_respects_calendar_anchors_and_cutoffs(rule, start, anchor, today, expected):
    result = next_date(
        Recurrence(**rule), date.fromisoformat(start), anchor, date.fromisoformat(today)
    )
    assert (result.isoformat() if result else None) == expected


@pytest.fixture(autouse=True)
def calendar_day():
    # Reads reconcile schedules too. Give both reads and writes the same day.
    with patch("kansodo.api.dependencies.datetime") as clock:
        clock.now.side_effect = datetime(2027, 1, 20, 12, tzinfo=UTC).astimezone
        yield


def create(client, headers, **rule):
    response = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Water plants",
            "due_date": "2027-01-04",
            "recurrence": rule,
        },
    )
    assert response.status_code == 201
    return "/api/tasks/" + response.json()["id"]


def open_tasks(client, headers):
    response = client.get("/api/tasks?status=open", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["items"]


def test_late_completion_uses_one_account_date(client, headers, capture_sql):
    path = create(client, headers, frequency="day")
    with capture_sql() as statements:
        client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    assert sum("from account_preferences" in sql for sql in statements) == 1
    assert [task["due_date"] for task in open_tasks(client, headers)] == ["2027-01-21"]


def test_completing_and_adding_a_rule_in_the_same_edit(client, headers):
    task = client.post("/api/tasks", headers=headers, json={"title": "Water plants"}).json()
    edits = {"completed": True, "due_date": "2027-01-04", "recurrence": {"frequency": "day"}}
    client.patch(f"/api/tasks/{task['id']}", headers=headers, json=edits).raise_for_status()
    assert [task["due_date"] for task in open_tasks(client, headers)] == ["2027-01-21"]


def test_only_the_owner_can_skip_pause_or_resume_a_series(client, headers, token):
    path = create(client, headers, frequency="day", remaining=2)
    other = {"Authorization": f"Bearer {token('bob')}"}
    occurrence = {"scheduled_date": "2027-01-04"}
    original = client.get(path, headers=headers).json()
    assert client.post(path + "/skip", headers=other, params=occurrence).status_code == 404
    assert client.post(path + "/pause", headers=other, json=occurrence).status_code == 404
    assert client.get(path, headers=headers).json() == original

    paused = client.post(path + "/pause", headers=headers, json=occurrence)
    assert paused.status_code == 200
    assert client.post(path + "/resume", headers=other).status_code == 404
    assert client.get(path, headers=headers).json() == paused.json()


def test_failed_due_date_clear_rolls_back_other_edits_until_recurrence_stops(client, headers):
    path = create(client, headers, frequency="week")
    original = client.get(path, headers=headers).json()
    edits = {"title": "One-off", "due_date": None}
    assert client.patch(path, headers=headers, json=edits).status_code == 422
    assert client.get(path, headers=headers).json() == original

    stopped = client.patch(path, headers=headers, json={**edits, "recurrence": None})
    assert stopped.status_code == 200
    saved = client.get(path, headers=headers).json()
    assert saved["title"] == "One-off"
    assert saved["due_date"] is saved["series_id"] is saved["recurrence"] is None


def test_single_override_history_and_retry(client, headers):
    path = create(client, headers, frequency="week", remaining=2)
    draft = client.patch(path, headers=headers, json={"title": "First draft", "priority": "high"})
    assert draft.json()["title"] == "First draft"
    client.patch(
        path, headers=headers, json={"title": "Just once", "due_date": "2027-01-12"}
    ).raise_for_status()
    client.patch(
        path, headers=headers, json={"scope": "future", "description": "Every week"}
    ).raise_for_status()
    for _ in range(2):
        done = client.patch(path, headers=headers, json={"completed": True}).json()
        assert done["title"] == "Just once"
        assert done["priority"] == "high"
        assert done["due_date"] == "2027-01-12"
        assert done["description"] == "Every week"
    [following] = open_tasks(client, headers)
    assert following["series_id"] == done["series_id"]
    assert following["title"] == "Water plants"
    assert following["priority"] == "medium"
    assert following["description"] == "Every week"
    assert following["due_date"] == "2027-01-25"
    assert following["recurrence"]["remaining"] == 1
    reopened = client.patch(path, headers=headers, json={"completed": False}).json()
    assert reopened["recurrence"] is None
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    assert open_tasks(client, headers) == [following]
    client.patch(
        "/api/tasks/" + following["id"], headers=headers, json={"completed": True}
    ).raise_for_status()
    assert open_tasks(client, headers) == []
    assert client.get("/api/tasks", headers=headers).json()["counts"]["completed"] == 2


def test_stale_skip_cannot_advance_an_edited_series_twice(client, headers):
    path = create(client, headers, frequency="day")
    client.patch(
        path, headers=headers, json={"title": "Daily", "scope": "future", "due_date": "2027-01-21"}
    ).raise_for_status()
    skip = path + "/skip?scheduled_date=2027-01-21"
    assert client.post(skip, headers=headers).status_code == 204
    assert client.post(skip, headers=headers).status_code == 409
    [item] = open_tasks(client, headers)
    assert item["due_date"] == "2027-01-22"
    assert item["title"] == "Daily"
    assert client.get("/api/tasks", headers=headers).json()["counts"]["completed"] == 0
    assert (
        client.patch(path, headers=headers, json={"recurrence": None}).json()["series_id"] is None
    )
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    assert open_tasks(client, headers) == []


def test_completion_matches_preview_and_includes_the_end_date(client, headers):
    rule = {"frequency": "day", "interval": 3, "mode": "completion", "until": "2027-01-26"}
    path = create(client, headers, **rule)
    preview = client.post(
        "/api/tasks/preview",
        headers=headers,
        json={
            "recurrence": rule,
            "scheduled_date": "2027-01-04",
            "anchor_day": 4,
        },
    )
    assert preview.json() == ["2027-01-23", "2027-01-26"]
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    [following] = open_tasks(client, headers)
    assert following["due_date"] == preview.json()[0]


@pytest.mark.parametrize("resource,field", [("workspaces", "open_count"), ("tags", "task_count")])
def test_edit_counts_match_refresh_after_final_auto_skip(
    client, headers, create_workspace, create_tag, resource, field
):
    pat, _ = create_token(client, headers, "full")
    workspace = create_workspace()
    tag_id = create_tag("Review")
    expired = {
        "title": "Expired",
        "workspace_id": workspace["id"],
        "tag_ids": [tag_id],
        "due_date": "2027-01-01",
        "recurrence": {"frequency": "day", "overdue": "auto_skip", "remaining": 1},
    }
    client.post("/api/tasks", headers=headers, json=expired).raise_for_status()
    path = "/api/v1/" + resource
    key = workspace["id"] if resource == "workspaces" else tag_id
    edited = client.patch(path + "/" + key, headers=pat, json={"name": "Updated"})
    edited.raise_for_status()
    refreshed = next(item for item in client.get(path, headers=pat).json() if item["id"] == key)
    assert edited.json()[field] == refreshed[field] == 0


def test_limits_exclude_expired_series_before_listing_tasks(client, headers):
    create(client, headers, frequency="day", overdue="auto_skip", remaining=1)
    assert client.get("/api/account/limits", headers=headers).json()["tasks"]["used"] == 0


@pytest.mark.parametrize("action", ["create", "complete"])
def test_final_auto_skip_frees_quota_without_a_refresh(
    client, headers, seed_tasks, small_task_quota, action
):
    path = create(client, headers, frequency="day")
    create(client, headers, frequency="day", overdue="auto_skip", remaining=1)
    seed_tasks(small_task_quota - 2)
    if action == "complete":
        client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    else:
        client.post("/api/tasks", headers=headers, json={"title": "New"}).raise_for_status()
    assert client.get("/api/tasks", headers=headers).json()["total"] == small_task_quota


def test_quota_checks_only_advance_series_within_token_scope(
    client, headers, create_workspace, seed_tasks, small_task_quota
):
    work = create_workspace()["id"]
    restricted, _ = create_token(client, headers, "write", workspace_ids=[work])
    create(client, headers, frequency="day", overdue="auto_skip", remaining=1)
    seed_tasks(small_task_quota - 1)
    payload = {"title": "New", "workspace_id": work}
    path = "/api/v1/tasks"
    assert client.post(path, headers=restricted, json=payload).status_code == 409
    # A request with access to the expired series can reclaim its slot immediately.
    unrestricted, _ = create_token(client, headers, "write")
    assert client.post(path, headers=unrestricted, json=payload).status_code == 201
    assert client.get(path, headers=restricted).json()["total"] == 1


def test_quota_reconciliation_rolls_back_with_failed_creation(
    app, client, headers, seed_tasks, small_task_quota
):
    expired = create(client, headers, frequency="day", overdue="auto_skip", remaining=1)
    seed_tasks(small_task_quota - 1)
    invalid = {"title": "Unknown tag", "tag_ids": [str(uuid4())]}
    assert client.post("/api/tasks", headers=headers, json=invalid).status_code == 422
    # Inspect the row directly since a GET would reconcile it again.
    with app.state.session_factory() as session:
        assert session.get(Task, UUID(expired.rsplit("/", 1)[1])) is not None


def test_undo_final_skip_uses_slot_freed_by_another_series(
    client, headers, seed_tasks, small_task_quota
):
    path = create(client, headers, frequency="day", remaining=1)
    key = str(uuid4())
    client.post(
        path + "/skip", headers=headers, params={"scheduled_date": "2027-01-04", "undo_id": key}
    ).raise_for_status()
    create(client, headers, frequency="day", overdue="auto_skip", remaining=1)
    seed_tasks(small_task_quota - 1)
    client.post("/api/tasks/undo/" + key, headers=headers).raise_for_status()
    assert client.get(path, headers=headers).status_code == 200
    assert client.get("/api/tasks", headers=headers).json()["total"] == small_task_quota


def test_quota_rolls_back_completion(client, headers, seed_tasks, small_task_quota):
    path = create(client, headers, frequency="day")
    original = client.get(path, headers=headers).json()
    ids = seed_tasks(small_task_quota - 1, completed=True)

    def outcomes():
        report = client.get(
            "/api/analytics", headers=headers, params={"series_id": original["series_id"]}
        )
        report.raise_for_status()
        [series] = report.json()["recurring"]["series"]
        return series["completed"], series["generated"]

    failed = client.patch(path, headers=headers, json={"completed": True, "title": "Rejected"})
    assert failed.status_code == 409
    assert outcomes() == (0, 0)
    assert client.get(path, headers=headers).json() == original
    assert original["completed"] is False

    # Freeing one slot must allow the same completion to create exactly one successor.
    client.delete("/api/tasks/" + ids[0], headers=headers).raise_for_status()
    completed = client.patch(path, headers=headers, json={"completed": True})
    assert completed.json()["completed"] is True
    assert outcomes() == (1, 1)
    [following] = open_tasks(client, headers)
    assert following["series_id"] == original["series_id"]
    assert following["due_date"] == "2027-01-21"


def test_invalid_schedules_do_not_create_tasks(client, headers, subtests):
    undated = {"title": "Undated", "recurrence": {"frequency": "day"}}
    assert client.post("/api/tasks", headers=headers, json=undated).status_code == 422
    for rule in [
        {"frequency": "day", "interval": 0},
        {"frequency": "week", "weekdays": [7]},
        {"frequency": "week", "weekdays": [1], "mode": "completion"},
        {"frequency": "week", "use_working_days": True, "interval": 2, "weekdays": [1]},
        {"frequency": "day", "remaining": 3, "until": "2028-01-01"},
        {"frequency": "day", "until": "2026-01-01"},
        {"frequency": "month", "month_days": [32]},
        {"frequency": "month", "monthly_weekday": {"position": 5, "weekday": 0}},
        {"frequency": "month", "month_days": [1], "last_day": True},
        {"frequency": "month", "month_days": [1], "mode": "completion"},
    ]:
        with subtests.test(rule=rule):
            payload = {"title": "Invalid", "due_date": "2027-01-01", "recurrence": rule}
            assert client.post("/api/tasks", headers=headers, json=payload).status_code == 422
    assert client.get("/api/tasks", headers=headers).json()["total"] == 0


@pytest.mark.parametrize(
    "remaining,fields",
    [
        (None, {"recurrence": {"frequency": "month", "remaining": 2}}),
        (None, {"due_date": "2027-02-28", "recurrence": {"frequency": "month", "remaining": 2}}),
        (3, {"due_date": "2027-02-28", "title": "New title", "scope": "future"}),
    ],
)
def test_series_edits_keep_anchor_and_delete_keeps_history(client, headers, remaining, fields):
    path = create(client, headers, frequency="month", remaining=remaining)
    client.patch(
        path, headers=headers, json={"due_date": "2027-01-31", "scope": "future"}
    ).raise_for_status()
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    [feb] = open_tasks(client, headers)
    feb_path = "/api/tasks/" + feb["id"]
    edited = client.patch(feb_path, headers=headers, json=fields)
    assert edited.json()["recurrence"]["remaining"] == 2
    client.patch(feb_path, headers=headers, json={"completed": True}).raise_for_status()
    [march] = open_tasks(client, headers)
    assert march["recurrence"]["remaining"] == 1
    assert march["due_date"] == "2027-03-31"
    assert client.delete("/api/tasks/" + march["id"], headers=headers).status_code == 204
    assert client.get("/api/tasks", headers=headers).json()["counts"]["completed"] == 2


@pytest.mark.parametrize(
    "pattern,start,expected",
    [
        ({"monthly_weekday": {"position": 1, "weekday": 0}}, "2027-01-04", "2027-02-01"),
        ({"monthly_weekday": {"position": 2, "weekday": 1}}, "2027-01-04", "2027-01-12"),
        ({"monthly_weekday": {"position": -1, "weekday": 4}}, "2027-01-04", "2027-01-29"),
        ({"monthly_weekday": {"position": -1, "weekday": "weekday"}}, "2027-01-04", "2027-01-29"),
        (
            {"monthly_weekday": {"position": 1, "weekday": 0}, "interval": 3},
            "2027-01-04",
            "2027-04-05",
        ),
        ({"month_days": [15, 1, 15]}, "2027-01-01", "2027-01-15"),
        ({"month_days": [1, 15], "interval": 2}, "2027-01-15", "2027-03-01"),
        ({"month_days": [30, 31]}, "2027-01-31", "2027-02-28"),
        ({"month_days": [30, 31]}, "2027-02-28", "2027-03-30"),
    ],
)
def test_monthly_patterns(pattern, start, expected):
    day = date.fromisoformat(start)
    assert next_date(
        Recurrence(frequency="month", **pattern), day, day.day, day
    ) == date.fromisoformat(expected)


def test_pause_resume(client, headers):
    path = create(client, headers, frequency="week", remaining=1)
    data = {"scheduled_date": "2027-01-04"}
    paused = client.post(path + "/pause", headers=headers, json=data).json()
    assert paused["paused"] and paused["resume_on"] is None
    assert open_tasks(client, headers) == [{**paused, "final_occurrence": True}]
    assert client.get("/api/tasks?view=overdue", headers=headers).json()["items"] == []
    assert client.patch(path, headers=headers, json={"completed": True}).status_code == 409
    assert client.post(path + "/skip?scheduled_date=2027-01-04", headers=headers).status_code == 409
    resumed = client.post(path + "/resume", headers=headers).json()
    assert not resumed["paused"] and resumed["due_date"] == "2027-01-25"
    assert resumed["recurrence"]["remaining"] == 1
    assert client.post(path + "/pause", headers=headers, json=data).status_code == 409
    assert client.post(path + "/resume", headers=headers).status_code == 409
    assert client.get(path, headers=headers).json() == resumed


def test_timed_pause(client, headers):
    path = create(client, headers, frequency="month", month_days=[1, 15])
    data = {"scheduled_date": "2027-01-04", "resume_on": "2027-02-02"}
    assert client.post(path + "/pause", headers=headers, json=data).status_code == 200
    with patch("kansodo.api.dependencies.local_today", return_value=date(2027, 2, 1)):
        assert client.get("/api/tasks?today=2030-02-16", headers=headers).json()["items"][0][
            "paused"
        ]
    with patch("kansodo.api.dependencies.local_today", return_value=date(2027, 2, 16)):
        [task] = client.get("/api/tasks?view=overdue&today=2027-02-16", headers=headers).json()[
            "items"
        ]
        assert not task["paused"] and task["resume_on"] is None
        assert task["due_date"] == "2027-02-15"


def test_completion_pause_and_bounds(client, headers):
    path = create(client, headers, frequency="week", mode="completion", until="2027-01-31")
    data = {"scheduled_date": "2027-01-04"}
    for invalid in ["2027-01-20", "2027-02-01"]:
        assert (
            client.post(
                path + "/pause", headers=headers, json={**data, "resume_on": invalid}
            ).status_code
            == 422
        )
    assert client.post(path + "/pause", headers=headers, json=data).status_code == 200
    assert client.post(path + "/resume", headers=headers).json()["due_date"] == "2027-01-20"


@pytest.mark.parametrize(
    "rule,start,expected",
    [
        ({"frequency": "month", "days_before_end": 2}, "2028-02-01", "2028-02-27"),
        ({"frequency": "month", "days_before_end": 1}, "2027-02-27", "2027-03-30"),
        ({"frequency": "year", "months": [11, 2, 2]}, "2028-01-31", "2028-02-29"),
        ({"frequency": "year", "months": [11, 2], "interval": 2}, "2028-11-30", "2030-02-28"),
        ({"frequency": "week", "weekdays": [5, 6], "interval": 2}, "2027-01-02", "2027-01-03"),
        ({"frequency": "week", "weekdays": [5, 6], "interval": 2}, "2027-01-03", "2027-01-16"),
        (
            {
                "frequency": "month",
                "monthly_weekday": {
                    "position": -1,
                    "weekday": "workday",
                    "working_days": [0, 1, 2, 3, 6],
                },
            },
            "2027-04-01",
            "2027-04-29",
        ),
        (
            {
                "frequency": "month",
                "monthly_weekday": {"position": 1, "weekday": "workday", "working_days": [6]},
            },
            "2027-04-01",
            "2027-04-04",
        ),
    ],
)
def test_next_date_for_custom_intervals_and_workdays(rule, start, expected):
    day = date.fromisoformat(start)
    assert next_date(Recurrence(**rule), day, day.day, day) == date.fromisoformat(expected)


@pytest.mark.parametrize(
    "rule",
    [
        {"frequency": "month", "days_before_end": 28},
        {"frequency": "month", "days_before_end": 2, "last_day": True},
        {"frequency": "year", "months": [13]},
        {"frequency": "week", "months": [2]},
        {"frequency": "year", "mode": "completion", "months": [1]},
        {"frequency": "month", "monthly_weekday": {"position": 1, "weekday": "workday"}},
        {"frequency": "day", "mode": "completion", "overdue": "catch_up"},
        {"frequency": "day", "overdue": "invalid"},
    ],
)
def test_rejects_incompatible_or_out_of_range_recurrence_options(rule):
    with pytest.raises(ValueError):
        Recurrence(**rule)


def test_catch_up_preview_and_single_steps(client, headers):
    rule = {"frequency": "day", "remaining": 4, "overdue": "catch_up"}
    path = create(client, headers, **rule)
    dates = client.post(
        "/api/tasks/preview",
        headers=headers,
        json={"recurrence": rule, "scheduled_date": "2027-01-04", "anchor_day": 4},
    ).json()
    assert dates == ["2027-01-05", "2027-01-06", "2027-01-07"]
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    [task] = open_tasks(client, headers)
    assert task["due_date"] == dates[0]
    client.post(
        "/api/tasks/" + task["id"] + "/skip", headers=headers, params={"scheduled_date": dates[0]}
    ).raise_for_status()
    [task] = open_tasks(client, headers)
    assert task["due_date"] == dates[1]
    assert task["recurrence"]["remaining"] == 2


def test_default_overdue_is_copied_only_when_creating(client, headers):
    before = create(client, headers, frequency="day")
    client.patch(
        "/api/account/preferences", headers=headers, json={"default_overdue": "catch_up"}
    ).raise_for_status()
    after = create(client, headers, frequency="day")
    override = create(client, headers, frequency="day", overdue="skip")
    completion = create(client, headers, frequency="day", mode="completion")
    client.patch(
        "/api/account/preferences", headers=headers, json={"default_overdue": "skip"}
    ).raise_for_status()
    # Editing an end condition must retain the policy saved at creation.
    client.patch(
        after, headers=headers, json={"recurrence": {"frequency": "day", "remaining": 2}}
    ).raise_for_status()
    for url in (before, after, override, completion):
        assert client.get(url, headers=headers).json()["recurrence"]["overdue"] == (
            "catch_up" if url == after else "skip"
        )


def test_auto_preview_includes_today_and_deducts_expired_occurrences(client, headers):
    rule = {"frequency": "day", "overdue": "auto_skip", "remaining": 4}
    payload = {"scheduled_date": "2027-01-18", "anchor_day": 18, "recurrence": rule}
    assert client.post("/api/tasks/preview", headers=headers, json=payload).json() == [
        "2027-01-20",
        "2027-01-21",
    ]
    rule["remaining"] = 2
    assert client.post("/api/tasks/preview", headers=headers, json=payload).json() == []


def test_workdays_are_sorted_and_deduplicated_for_preferences_and_monthly_rules():
    days = [6, 2, 2, 0]
    preferences = Preferences(working_days=days)
    pattern = MonthlyWeekday(position=-1, weekday="workday", working_days=days)
    assert preferences.working_days == pattern.working_days == [0, 2, 6]


def test_custom_workweek_snapshot(client, headers):
    days = [0, 1, 2, 3, 6]
    path = create(
        client, headers, frequency="week", weekdays=days, use_working_days=True, overdue="catch_up"
    )
    client.patch(
        "/api/account/preferences", headers=headers, json={"working_days": [5, 6]}
    ).raise_for_status()
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    [following] = open_tasks(client, headers)
    assert following["recurrence"]["weekdays"] == days
    assert following["due_date"] == "2027-01-05"


@pytest.mark.parametrize("endpoint", ["preview", "schedule"])
def test_previews_reject_unknown_fields(client, headers, endpoint):
    pat, _ = create_token(client, headers)
    payload = {
        "scheduled_date": "2027-01-20",
        "anchor_day": 20,
        "recurrence": {"frequency": "day"},
    }
    if endpoint == "schedule":
        payload["due_date"] = "2027-01-20"
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        path = f"{prefix}/tasks/{endpoint}"
        assert client.post(path, headers=auth, json=payload).status_code == 200
        invalid = {**payload, "remaning": 2}
        assert client.post(path, headers=auth, json=invalid).status_code == 422


@pytest.mark.parametrize("endpoint", ["preview", "schedule"])
def test_preview_checks_end_against_scheduled_date(client, headers, endpoint):
    payload = {
        "scheduled_date": "2027-01-20",
        "anchor_day": 20,
        "recurrence": {"frequency": "day", "until": "2027-01-19"},
    }
    if endpoint == "schedule":
        payload["due_date"] = "2027-01-22"
    path = f"/api/tasks/{endpoint}"
    assert client.post(path, headers=headers, json=payload).status_code == 422
    payload["recurrence"]["until"] = "2027-01-20"
    assert client.post(path, headers=headers, json=payload).status_code == 200


def test_calendar_preview_matches_series_without_creating_tasks(client, headers):
    payload = {"scheduled_date": "2027-01-20", "due_date": "2027-01-20", "anchor_day": 20}

    def schedule(**rule):
        response = client.post(
            "/api/tasks/schedule", headers=headers, json={**payload, "recurrence": rule}
        )
        response.raise_for_status()
        return response.json()

    result = schedule(frequency="week", weekdays=[0, 2, 4], remaining=10)
    assert result["dates"][:3] == ["2027-01-20", "2027-01-22", "2027-01-25"]
    assert len(result["dates"]) == 10
    assert result["final"] == result["dates"][-1] == "2027-02-10"
    assert schedule(frequency="day")["final"] is None
    assert schedule(frequency="day", remaining=11)["final"] == "2027-01-30"
    assert schedule(frequency="week", until="2027-01-29")["final"] == "2027-01-27"
    assert schedule(frequency="day", remaining=1)["dates"] == ["2027-01-20"]
    payload.update(due_date="2027-01-22")
    assert schedule(frequency="week", remaining=2)["dates"] == ["2027-01-22", "2027-01-27"]
    assert schedule(frequency="day", mode="completion", remaining=2)["dates"] == [
        "2027-01-22",
        "2027-01-23",
    ]
    payload.update(scheduled_date="2027-01-18", due_date="2027-01-18", anchor_day=18)
    ongoing = schedule(frequency="day", overdue="auto_skip", remaining=4)
    assert ongoing["remaining"] == 2
    assert schedule(frequency="day", overdue="auto_skip", remaining=2)["remaining"] == 0
    assert ongoing["dates"] == [
        "2027-01-20",
        "2027-01-21",
    ]
    page = client.get("/api/tasks", headers=headers)
    assert page.status_code == 200, page.text
    assert page.json()["total"] == 0
    assert page.json()["items"] == []


def test_stale_writes_cannot_change_the_successor_after_skip(client, headers):
    path = create(client, headers, frequency="day", remaining=3)
    first = client.get(path, headers=headers).json()
    stale = {"expected_updated_at": first["updated_at"]}
    client.post(
        path + "/skip", headers=headers, params={"scheduled_date": first["scheduled_date"]}
    ).raise_for_status()
    successor = client.get(path, headers=headers).json()
    assert successor["scheduled_date"] != first["scheduled_date"]
    for changes in ({"title": "Old draft"}, {"completed": True}, {"recurrence": None}):
        assert client.patch(path, headers=headers, params=stale, json=changes).status_code == 409
    assert client.delete(path, headers=headers, params=stale).status_code == 409
    assert client.get(path, headers=headers).json() == successor
    current = {"expected_updated_at": successor["updated_at"]}
    assert client.delete(path, headers=headers, params=current).status_code == 204


def test_stale_series_actions_reject_edits_that_keep_the_scheduled_date(client, headers, subtests):
    path = create(client, headers, frequency="week", remaining=3)
    original = client.get(path, headers=headers).json()
    edited = client.patch(
        path, headers=headers, json={"recurrence": {"frequency": "week", "remaining": 1}}
    ).json()
    assert edited["scheduled_date"] == original["scheduled_date"]
    params = {"expected_updated_at": original["updated_at"]}
    occurrence = {"scheduled_date": original["scheduled_date"]}
    for action, kwargs in [
        ("skip", {"params": {**params, **occurrence}}),
        ("pause", {"params": params, "json": occurrence}),
    ]:
        with subtests.test(action=action):
            assert client.post(path + "/" + action, headers=headers, **kwargs).status_code == 409
            assert client.get(path, headers=headers).json() == edited


def test_stale_resume_cannot_cancel_a_new_pause(client, headers):
    path = create(client, headers, frequency="week")
    first = client.post(
        path + "/pause", headers=headers, json={"scheduled_date": "2027-01-04"}
    ).json()
    params = {"expected_updated_at": first["updated_at"]}
    resumed = client.post(path + "/resume", headers=headers, params=params).json()
    second = client.post(
        path + "/pause",
        headers=headers,
        json={"scheduled_date": resumed["scheduled_date"], "resume_on": "2027-02-01"},
    ).json()
    assert client.post(path + "/resume", headers=headers, params=params).status_code == 409
    assert client.get(path, headers=headers).json() == second


@pytest.mark.parametrize("action", ["versioned", "complete", "pause", "skip", "edit", "delete"])
def test_stale_actions_cannot_bypass_automatic_skip_at_midnight(client, headers, action):
    with patch("kansodo.api.dependencies.datetime") as clock:
        clock.now.side_effect = datetime(2027, 1, 19, 23, 59, tzinfo=UTC).astimezone
        path = create(client, headers, frequency="day", overdue="auto_skip", remaining=17)
        [task] = open_tasks(client, headers)
        assert task["due_date"] == "2027-01-19"
    # A client may act on yesterday's task before any read advances the series.
    occurrence = {"scheduled_date": task["scheduled_date"]}
    version = {"expected_updated_at": task["updated_at"]}
    if action == "delete":
        response = client.delete(path, headers=headers, params=version)
    elif action == "edit":
        response = client.patch(path, headers=headers, params=version, json={"title": "Stale edit"})
    elif action == "pause":
        response = client.post(path + "/pause", headers=headers, json=occurrence)
    elif action == "skip":
        response = client.post(path + "/skip", headers=headers, params=occurrence)
    else:
        params = version if action == "versioned" else {}
        response = client.patch(path, headers=headers, params=params, json={"completed": True})
    assert response.status_code == 409
    [current] = open_tasks(client, headers)
    assert current["due_date"] == "2027-01-20"
    assert current["title"] == task["title"]
    assert current["recurrence"]["remaining"] == 1
    assert client.get("/api/tasks?view=completed", headers=headers).json()["total"] == 0


@pytest.mark.parametrize(
    "resume_on,status,next_due",
    [
        ("2027-01-19", 409, "2027-01-20"),
        ("2027-01-20", 200, "2027-01-21"),
    ],
)
def test_completion_before_refresh_only_accepts_the_current_occurrence_after_a_break(
    client, headers, resume_on, status, next_due
):
    with patch("kansodo.api.dependencies.datetime") as clock:
        clock.now.side_effect = datetime(2027, 1, 4, 12, tzinfo=UTC).astimezone
        path = create(client, headers, frequency="day", overdue="auto_skip", remaining=3)
        client.post(
            path + "/pause",
            headers=headers,
            json={"scheduled_date": "2027-01-04", "resume_on": resume_on},
        ).raise_for_status()
        assert client.patch(path, headers=headers, json={"completed": True}).status_code == 409

    # On January 20 the first request is a completion, before a read can resume the series.
    result = client.patch(path, headers=headers, json={"completed": True})
    assert result.status_code == status
    if status == 200:
        assert result.json()["completed"]
        assert result.json()["due_date"] == resume_on
    [current] = open_tasks(client, headers)
    assert current["due_date"] == next_due
    assert not current["paused"]
    assert current["recurrence"]["remaining"] == 2


@pytest.mark.parametrize(
    "rule", [{"frequency": "day", "remaining": 3}, {"frequency": "year", "interval": 999}]
)
def test_calendar_end_is_final_in_preview_filters_and_completion(client, headers, rule):
    day = "9999-12-31"
    payload = {"recurrence": rule, "due_date": day}
    preview = client.post(
        "/api/tasks/schedule",
        headers=headers,
        json={**payload, "scheduled_date": day, "anchor_day": 31},
    ).json()
    assert preview["dates"] == [day] and preview["final"] == day
    task = client.post("/api/tasks", headers=headers, json={**payload, "title": "Last"}).json()
    assert task["recurrence"]["remaining"] == preview["remaining"]
    for status in ("final", "ending"):
        [row] = client.get("/api/tasks", headers=headers, params={"series_status": status}).json()[
            "items"
        ]
        assert row["final_occurrence"] is True
    client.patch(
        "/api/tasks/" + task["id"], headers=headers, json={"completed": True}
    ).raise_for_status()
    assert not open_tasks(client, headers)
