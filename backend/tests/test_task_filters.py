from datetime import date

from api_helpers import create_token


def test_priority_date_search_and_pagination_share_one_filtered_total(client, headers, seed_tasks):
    seed_tasks(25, priority="high", due_date=date(2099, 1, 1))
    last_day = seed_tasks(2, priority="medium", due_date=date(2099, 1, 7))
    # This task matches every other filter and would displace a result on page two.
    client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Review", "priority": "high", "due_date": "2099-01-03"},
    ).raise_for_status()
    seed_tasks(1, priority="low", due_date=date(2099, 1, 2))
    seed_tasks(1, priority="high", due_date=date(2099, 1, 8))
    seed_tasks(1, priority="high", owner="bob", due_date=date(2099, 1, 1))
    seed_tasks(1, priority="high")
    seed_tasks(1, priority="high", completed=True, due_date=date(2099, 1, 1))

    def tasks(**filters):
        result = client.get(
            "/api/tasks",
            headers=headers,
            params={"status": "active", "today": "2099-01-01", **filters},
        )
        assert result.status_code == 200
        return result.json()

    data = tasks(priority=["medium", "high"], due="week", sort="due", query="Task", page=2)
    assert data["total"] == 27
    assert data["counts"]["active"] == 31
    assert {row["id"] for row in data["items"]} == set(last_day)
    assert [row["priority"] for row in data["items"]] == ["medium", "medium"]
    assert tasks(due="tomorrow")["total"] == 1
    assert tasks(due="none")["total"] == 1
    assert tasks(due="today")["total"] == 25
    assert tasks(due="month")["total"] == 30
    assert tasks(due="custom", due_from="2099-01-07", due_to="2099-01-08")["total"] == 3
    for params in (
        {"due": "custom"},
        {"due": "today", "due_from": "2099-01-07"},
        {"due": "custom", "due_from": "2099-01-08", "due_to": "2099-01-07"},
        {"frequency": "hour"},
        {"priority": ["low", "urgent"]},
    ):
        assert client.get("/api/tasks", headers=headers, params=params).status_code == 422


def test_series_filters_match_badges_and_exclude_unrelated_tasks(client, headers, seed_tasks):
    seed_tasks(1)
    for name, rule in [
        ("Last", {"frequency": "day", "remaining": 1}),
        ("Ending", {"frequency": "week", "remaining": 3}),
        ("Until", {"frequency": "day", "until": "2099-01-08"}),
        ("Paused", {"frequency": "month"}),
        ("Later", {"frequency": "year", "remaining": 4}),
    ]:
        result = client.post(
            "/api/tasks",
            headers=headers,
            json={"title": name, "due_date": "2099-01-01", "recurrence": rule},
        )
        assert result.status_code == 201
        if name == "Paused":
            assert client.post(
                "/api/tasks/" + result.json()["id"] + "/pause",
                headers=headers,
                json={"scheduled_date": "2099-01-01"},
            ).is_success

    def titles(**filters):
        data = client.get(
            "/api/tasks", headers=headers, params={"today": "2099-01-01", **filters}
        ).json()
        assert data["total"] == len(data["items"])
        return {item["title"] for item in data["items"]}

    assert titles(task_type="one_time") == {"Task 0000"}
    assert len(titles(task_type="recurring")) == 5
    assert titles(series_status="active") == {"Last", "Ending", "Until", "Later"}
    assert titles(series_status="paused") == {"Paused"}
    assert titles(series_status="ending") == {"Last", "Ending", "Until"}
    assert titles(series_status="final") == {"Last"}
    assert titles(task_type="recurring", series_status="ending", frequency="week") == {"Ending"}
    assert titles(frequency="month", query="Paused") == {"Paused"}


def test_date_limited_final_occurrences_match_the_schedule_before_pagination(client, headers):
    for name, frequency, until in [
        ("Last weekly", "week", "2099-01-07"),
        ("Last monthly", "month", "2099-01-25"),
        ("Still weekly", "week", "2099-01-08"),
    ]:
        client.post(
            "/api/tasks",
            headers=headers,
            json={
                "title": name,
                "due_date": "2099-01-01",
                "recurrence": {"frequency": frequency, "until": until},
            },
        ).raise_for_status()

    def tasks(**params):
        return client.get(
            "/api/tasks", headers=headers, params={"today": "2099-01-01", **params}
        ).json()

    matches = tasks(series_status="final", page_size=1, page=2)
    assert matches["total"] == 2
    assert matches["items"][0]["title"] == "Last weekly"
    assert {t["title"] for t in tasks()["items"] if t.get("final_occurrence")} == {
        "Last weekly",
        "Last monthly",
    }
    assert {t["title"] for t in tasks(series_status="ending")["items"]} == {
        "Last weekly",
        "Last monthly",
        "Still weekly",
    }


def test_status_across_tasks_counts_analytics_and_history(client, headers, today, seed_tasks):
    active = seed_tasks(1, due_date=today)[0]
    completed = seed_tasks(1, completed=True)[0]
    series = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Daily walk", "due_date": str(today), "recurrence": {"frequency": "day"}},
    ).json()
    paused = series["id"]
    path = f"/api/tasks/{paused}"
    client.post(
        path + "/pause", headers=headers, json={"scheduled_date": str(today)}
    ).raise_for_status()

    def get(url, auth=headers, **params):
        response = client.get(url, headers=auth, params=params)
        response.raise_for_status()
        return response.json()

    counts = {
        "all": 3,
        "open": 2,
        "active": 1,
        "paused": 1,
        "completed": 1,
        "due_today": 1,
        "overdue": 0,
        "upcoming": 0,
    }
    workspace = series["workspace_id"]
    assert get("/api/tasks/counts", workspace_id=workspace, today=today)["counts"] == counts
    assert [row["id"] for row in get("/api/tasks", view="today", status="paused")["items"]] == [
        active
    ]
    assert get("/api/tasks", status="active", series_status="paused")["total"] == 0
    assert get("/api/tasks", status="open", series_status="paused")["total"] == 1
    pat, _ = create_token(client, headers)
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        assert get(prefix + "/workspaces", auth)[0]["open_count"] == 2
        for status, ids in {
            "all": {active, paused, completed},
            "open": {active, paused},
            "active": {active},
            "paused": {paused},
            "completed": {completed},
        }.items():
            page = get(prefix + "/tasks", auth, status=status)
            assert page["counts"] == counts
            assert page["total"] == len(ids)
            assert {item["id"] for item in page["items"]} == ids
            report = get(prefix + "/analytics", auth, status=status)
            assert {item["id"] for item in report["tasks"]} == ids
            assert not report["recurring"]["forecast"]
            history = get(prefix + "/task-history", auth, status=status, start=today, end=today)
            assert {item["id"] for item in history["items"]} == ids

    client.post(path + "/resume", headers=headers).raise_for_status()
    assert get("/api/tasks")["counts"] == {**counts, "active": 2, "paused": 0, "due_today": 2}
    assert get("/api/workspaces")[0]["open_count"] == 2
    assert get("/api/analytics", status="active")["recurring"]["forecast"]
    assert get("/api/task-history", status="paused", start=today, end=today)["total"] == 0
