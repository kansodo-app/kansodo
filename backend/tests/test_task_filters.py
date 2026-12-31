from datetime import date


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
            params={"filter": "active", "today": "2099-01-01", **filters},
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
