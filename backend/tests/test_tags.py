from uuid import uuid4

from api_helpers import create_token
from kansodo.db.models import Tag


def test_tag_names_ownership_and_account_quota(client, headers, token, app, owner_id):
    other = {"Authorization": f"Bearer {token('bob')}"}

    def create(name, auth=headers):
        return client.post("/api/tags", headers=auth, json={"name": name, "color": "sage"})

    assert create(" ").status_code == 422
    assert create("x" * 31).status_code == 422
    tag = create(" Work ").json()
    assert tag["name"] == "Work"
    assert create("work").status_code == 409
    assert create("work", other).status_code == 201
    assert client.delete("/api/tags/" + tag["id"], headers=other).status_code == 404
    assert (
        client.post(
            "/api/tasks", headers=other, json={"title": "x", "tag_ids": [tag["id"]]}
        ).status_code
        == 422
    )
    assert (
        client.patch(
            "/api/tags/" + tag["id"], headers=other, json={"name": "Changed", "color": "mint"}
        ).status_code
        == 404
    )
    assert [item["name"] for item in client.get("/api/tags", headers=headers).json()] == ["Work"]
    with app.state.session_factory() as session:
        session.add_all(Tag(owner_id=owner_id, name=f"Tag {i}", color="teal") for i in range(98))
        session.commit()
    assert create("Last").status_code == 201
    assert create("Extra").status_code == 409


def test_partial_tag_updates_preserve_omitted_fields_and_count(client, headers, create_tag):
    pat, _ = create_token(client, headers, "full")
    create_tag("Taken")
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        tags = prefix + "/tags"
        tag_id = create_tag("Original", "sage")
        path = tags + "/" + tag_id
        client.post(
            "/api/tasks", headers=headers, json={"title": "Review", "tag_ids": [tag_id]}
        ).raise_for_status()
        expected = {"id": tag_id, "name": "Edited", "color": "sage", "task_count": 1}
        assert client.patch(path, headers=auth, json={"name": " Edited "}).json() == expected
        expected["color"] = "ocean"
        assert client.patch(path, headers=auth, json={"color": "ocean"}).json() == expected
        conflict = client.patch(path, headers=auth, json={"name": "taken", "color": "mint"})
        assert conflict.status_code == 409
        for invalid in [
            {"name": None},
            {"color": None},
            {"name": " "},
            {"name": "x" * 31},
            {"color": "invalid"},
            {"task_count": 0},
        ]:
            assert client.patch(path, headers=auth, json=invalid).status_code == 422
        assert client.patch(path, headers=auth, json={}).json() == expected
        for incomplete in [{"name": "New"}, {"color": "mint"}]:
            assert client.post(tags, headers=auth, json=incomplete).status_code == 422
        client.delete(path, headers=auth).raise_for_status()


def test_task_accepts_ten_distinct_tags_and_rejects_invalid_edits_atomically(
    client, headers, token, create_tag
):
    ids = [create_tag(f"Tag {i}") for i in range(11)]
    other = {"Authorization": f"Bearer {token('bob')}"}
    foreign = create_tag("Private", auth=other)
    task = {"title": "Tagged", "tag_ids": ids[:10]}
    created = client.post("/api/tasks", headers=headers, json=task)
    assert created.status_code == 201
    saved = created.json()
    assert saved["tag_ids"] == ids[:10]
    path = "/api/tasks/" + saved["id"]
    for invalid in (ids, [ids[0], ids[0]], [ids[0], foreign], [str(uuid4())]):
        payload = {"title": "Rejected", "tag_ids": invalid}
        assert client.post("/api/tasks", headers=headers, json=payload).status_code == 422
        assert client.patch(path, headers=headers, json=payload).status_code == 422
        assert client.get(path, headers=headers).json() == saved
    assert client.get("/api/tasks", headers=headers).json()["total"] == 1


def test_filter_manage_and_export(client, headers, create_tag):
    a, b = create_tag("A", "mint"), create_tag("B", "mint")
    for name, ids in [("one", [a, b]), ("two", [b]), ("three", [])]:
        assert (
            client.post("/api/tasks", headers=headers, json={"title": name, "tag_ids": ids}).json()[
                "tag_ids"
            ]
            == ids
        )

    def titles(**params):
        result = client.get("/api/tasks", headers=headers, params=params).json()
        assert result["total"] == len(result["items"])
        return {row["title"] for row in result["items"]}

    assert titles(tag_ids=[a, b]) == {"one", "two"}
    assert titles(tag_ids=[a, b], tag_match="all") == {"one"}
    assert titles(tag_match="untagged") == {"three"}
    conflicting = {"tag_ids": [a], "tag_match": "untagged"}
    assert client.get("/api/tasks", headers=headers, params=conflicting).status_code == 422
    tagged = client.get(f"/api/tags/{b}/tasks", headers=headers, params={"query": "two"}).json()
    assert tagged["total"] == 1 and tagged["items"][0]["workspace"] == "Personal"
    assert (
        client.patch(
            "/api/tags/" + b, headers=headers, json={"name": "New", "color": "indigo"}
        ).json()["task_count"]
        == 2
    )
    assert client.delete("/api/tags/" + a, headers=headers).status_code == 204
    export = client.get("/api/account/export", headers=headers).json()
    assert export["tags"] == [{"id": b, "name": "New", "color": "indigo"}]
    assert [(t["title"], t["tag_ids"]) for t in export["tasks"]] == [
        ("one", [b]),
        ("two", [b]),
        ("three", []),
    ]


def test_occurrence_tags_and_undo(client, headers, create_tag):
    a, b = create_tag("A", "teal"), create_tag("B", "teal")
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Walk",
            "due_date": "2099-01-01",
            "recurrence": {"frequency": "day"},
            "tag_ids": [a],
        },
    ).json()
    path = "/api/tasks/" + task["id"]

    def patch(data, **params):
        res = client.patch(path, headers=headers, json=data, params=params)
        assert res.is_success, res.text
        return res.json()

    def open_tasks():
        return client.get("/api/tasks?status=open", headers=headers).json()["items"][0]

    assert patch({"tag_ids": [b], "scope": "one"})["tag_ids"] == [b]
    key = str(uuid4())
    assert patch({"completed": True}, undo_id=key)["tag_ids"] == [b]
    assert open_tasks()["tag_ids"] == [a]
    assert client.post("/api/tasks/undo/" + key, headers=headers).status_code == 204
    assert open_tasks()["tag_ids"] == [b]
    assert client.delete("/api/tags/" + a, headers=headers).is_success
    assert client.post(path + "/skip?scheduled_date=2099-01-01", headers=headers).is_success
    assert open_tasks()["tag_ids"] == []
    patch({"tag_ids": [b], "scope": "future"})
    patch({"completed": True})
    assert open_tasks()["tag_ids"] == [b]


def test_tag_usage_includes_completed_and_moved_tasks(
    client, headers, token, create_workspace, create_tag
):
    tags = [create_tag("First"), create_tag("Second")]
    path = "/api/tags/" + tags[0] + "/tasks"
    other = {"Authorization": f"Bearer {token('bob')}"}
    assert client.get(path, headers=other).status_code == 404
    work = create_workspace()
    task = client.post("/api/tasks", headers=headers, json={"title": "One", "tag_ids": tags}).json()
    moved = client.patch(
        "/api/tasks/" + task["id"],
        headers=headers,
        json={"workspace_id": work["id"], "completed": True, "tag_ids": tags[::-1]},
    )
    assert moved.json()["tag_ids"] == tags[::-1]
    for i in range(10):
        client.post(
            "/api/tasks", headers=headers, json={"title": f"Active {i}", "tag_ids": tags}
        ).raise_for_status()
    results = client.get(path, headers=headers, params={"page": 2, "page_size": 10}).json()
    assert results["total"] == 11
    assert len(results["items"]) == 1
    assert results["items"][0]["workspace"] == "Work"
    assert results["items"][0]["completed"]
    assert client.get("/api/tags", headers=headers).json()[0]["task_count"] == 11


def test_tag_counts_follow_automatic_skips_before_opening_details(client, headers, create_tag):
    tag = create_tag("Daily")
    client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Walk",
            "due_date": "2020-01-01",
            "recurrence": {"frequency": "day", "overdue": "auto_skip", "remaining": 1},
            "tag_ids": [tag],
        },
    ).raise_for_status()
    [row] = client.get("/api/tags", headers=headers).json()
    details = client.get(f"/api/tags/{tag}/tasks", headers=headers).json()
    assert row["task_count"] == details["total"] == 0


def test_export_keeps_future_values_after_one_occurrence_edits(client, headers, create_tag):
    tag = create_tag("Original")
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Weekly shop",
            "due_date": "2099-01-01",
            "recurrence": {"frequency": "week"},
            "tag_ids": [tag],
        },
    ).json()
    client.patch(
        "/api/tasks/" + task["id"], headers=headers, json={"title": "Special shop", "tag_ids": []}
    ).raise_for_status()
    [saved] = client.get("/api/account/export", headers=headers).json()["tasks"]
    assert saved["title"] == "Special shop"
    assert saved["tag_ids"] == []
    assert saved["future_values"] == {"title": "Weekly shop", "tag_ids": [tag]}


def test_list_and_export_read_ordered_tags_with_tasks(
    client, headers, create_tag, capture_sql, seed_tasks
):
    # Cross an export cursor batch and include both empty and ordered assignments.
    seed_tasks(500)
    tags = [create_tag(name) for name in ("Zulu", "Alpha", "Middle")]
    task = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Weekly shop",
            "due_date": "2099-01-01",
            "due_time": "12:00",
            "recurrence": {"frequency": "week"},
            "tag_ids": tags,
        },
    ).json()
    edited = client.patch(
        "/api/tasks/" + task["id"], headers=headers, json={"due_time": "10:00"}
    ).json()
    with capture_sql() as list_sql:
        page = client.get("/api/tasks", headers=headers).json()["items"]
    with capture_sql() as export_sql:
        exported = client.get("/api/account/export", headers=headers).json()["tasks"]
    for statements in (list_sql, export_sql):
        [tag_read] = [sql for sql in statements if "task_tags" in sql]
        assert "from tasks" in tag_read
    assert page[0] == edited
    assert page[0]["tag_ids"] == tags
    assert page[0]["series_time"] == "12:00"
    assert page[1]["tag_ids"] == []
    assert len(exported) == 501
    assert exported[-1] == {**edited, "future_values": {"due_time": "12:00"}}


def test_delete_tag_invalidates_only_linked_task_versions(client, headers, create_tag):
    pat, _ = create_token(client, headers, "full")
    removed, kept = create_tag("Old"), create_tag("Keep")

    def create(ids):
        return client.post(
            "/api/tasks", headers=headers, json={"title": "Tagged", "tag_ids": ids}
        ).json()

    linked, other = create([removed, kept]), create([kept])
    client.delete("/api/tags/" + removed, headers=headers).raise_for_status()
    for prefix, auth in [("/api", headers), ("/api/v1", pat)]:
        path = prefix + "/tasks/" + linked["id"]
        latest = client.get(path, headers=auth).json()
        assert latest["tag_ids"] == [kept]
        assert latest["updated_at"] != linked["updated_at"]
        assert (
            client.patch(
                path,
                headers=auth,
                params={"expected_updated_at": linked["updated_at"]},
                json={"title": "Stale"},
            ).status_code
            == 409
        )
    client.patch(
        path,
        headers=pat,
        params={"expected_updated_at": latest["updated_at"]},
        json={"title": "Current"},
    ).raise_for_status()
    assert (
        client.get("/api/tasks/" + other["id"], headers=headers).json()["updated_at"]
        == other["updated_at"]
    )
