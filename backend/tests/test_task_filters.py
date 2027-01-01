from datetime import date
from uuid import uuid4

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
    items = client.get("/api/tasks", headers=headers, params={"today": "2099-01-01"}).json()[
        "items"
    ]
    assert {item["title"] for item in items if item.get("final_occurrence")} == {"Last"}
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


def test_list_flags_match_overdue_and_final_filters(client, headers, seed_tasks):
    yesterday = date(2027, 1, 1)
    all_day = seed_tasks(1, due_date=yesterday)[0]
    seed_tasks(1, due_date=yesterday, completed=True)
    seed_tasks(1, due_date=date(2027, 1, 2))
    seed_tasks(1)
    series = {}
    for state in ("active", "paused", "completed"):
        created = client.post(
            "/api/tasks",
            headers=headers,
            json={
                "title": state,
                "due_date": str(yesterday),
                "recurrence": {"frequency": "day", "remaining": 1},
            },
        ).json()
        series[state] = created["id"]
        path = "/api/tasks/" + created["id"]
        if state == "completed":
            client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
        if state == "paused":
            client.post(
                path + "/pause", headers=headers, json={"scheduled_date": str(yesterday)}
            ).raise_for_status()

    def page(url, auth, **filters):
        response = client.get(url, headers=auth, params={"today": "2027-01-02", **filters})
        response.raise_for_status()
        return response.json()

    pat, _ = create_token(client, headers)
    for url, auth in [("/api/tasks", headers), ("/api/v1/tasks", pat)]:
        listed = page(url, auth)
        assert listed["counts"]["overdue"] == 2
        for flag, filters, expected in [
            ("overdue", {"view": "overdue"}, {all_day, series["active"]}),
            ("final_occurrence", {"series_status": "final"}, {series["active"], series["paused"]}),
        ]:
            assert {row["id"] for row in listed["items"] if row.get(flag)} == expected
            filtered = page(url, auth, **filters)
            assert {row["id"] for row in filtered["items"]} == expected
            assert all(row[flag] is True for row in filtered["items"])


def test_task_type_across_tasks_analytics_and_history(client, headers, today, seed_tasks):
    single = seed_tasks(1)[0]
    series = client.post(
        "/api/tasks",
        headers=headers,
        json={"title": "Daily", "due_date": str(today), "recurrence": {"frequency": "day"}},
    ).json()["id"]
    pat, _ = create_token(client, headers)
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        for path, key, params in [
            ("/tasks", "items", {}),
            ("/analytics", "tasks", {}),
            ("/task-history", "items", {"start": today, "end": today}),
        ]:
            url = prefix + path
            for task_type, ids in [
                ("all", {single, series}),
                ("one_time", {single}),
                ("recurring", {series}),
            ]:
                result = client.get(url, headers=auth, params={**params, "task_type": task_type})
                result.raise_for_status()
                assert {row["id"] for row in result.json()[key]} == ids
                if task_type == "all":
                    assert result.json() == client.get(url, headers=auth, params=params).json()
            invalid = client.get(url, headers=auth, params={**params, "task_type": "invalid"})
            assert invalid.status_code == 422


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


def test_priority_filters_across_collections(client, headers, create_tag, today):
    tag = create_tag("Shared")
    ids = {}
    for priority in ["high", "medium", "low"]:
        task = client.post(
            "/api/tasks",
            headers=headers,
            json={"title": priority, "priority": priority, "tag_ids": [tag]},
        ).json()
        ids[priority] = task["id"]
    pat, _ = create_token(client, headers)
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        for path, filters in [
            ("/tasks", {}),
            (f"/tags/{tag}/tasks", {}),
            ("/analytics", {}),
            ("/task-history", {"start": today, "end": today, "kind": "created"}),
        ]:
            url = prefix + path
            for values in [[], ["all"], ["high"], ["high", "medium"], ["low", "high", "medium"]]:
                result = client.get(url, headers=auth, params={**filters, "priority": values})
                assert result.status_code == 200, result.text
                data = result.json()
                selected = (
                    set(ids.values())
                    if not values or values == ["all"]
                    else {ids[p] for p in values}
                )
                if path == "/analytics":
                    assert sum(day["created"] for day in data["days"]) == len(selected)
                    rows = data["tasks"]
                else:
                    assert data["total"] == len(selected)
                    rows = data["items"]
                assert {item["id"] for item in rows} == selected
            for invalid in [["urgent", "high"], ["all", "low"], ["high", "medium", "low", "high"]]:
                response = client.get(url, headers=auth, params={**filters, "priority": invalid})
                assert response.status_code == 422
            typo = client.get(url, headers=auth, params={**filters, "priorty": "private"})
            assert typo.status_code == 422
            assert "private" not in typo.text and "priorty" not in typo.text


def test_unknown_queries_rejected_before_writes_and_after_auth(client, headers):
    pat, _ = create_token(client, headers, "full")
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        assert client.get(prefix + "/tasks?typo=1").status_code == 401
        for path in ["/tags", "/workspaces", "/health"]:
            assert client.get(prefix + path + "?typo=1", headers=auth).status_code == 422
        response = client.post(prefix + "/tasks?typo=1", headers=auth, json={"title": "Invalid"})
        assert response.status_code == 422
        assert client.get(prefix + "/tasks", headers=auth).json()["total"] == 0


def test_query_names_respect_api_visibility_and_parameter_location(client, headers):
    task = client.post("/api/tasks", headers=headers, json={"title": "Read"}).json()
    pat, _ = create_token(client, headers)
    path = "/tasks/" + task["id"]
    receipt = {"snooze_receipt": str(uuid4())}
    assert client.get("/api" + path, headers=headers, params=receipt).status_code == 200
    assert client.get("/api/v1" + path, headers=pat, params=receipt).status_code == 422
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        params = {"task_id": task["id"]}
        assert client.get(prefix + path, headers=auth, params=params).status_code == 422
    assert client.get("/api/account?typo=1", headers=headers).status_code == 422
