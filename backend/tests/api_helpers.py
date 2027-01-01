MANAGE = "/api/account/tokens"
TASKS = "/api/v1/tasks"


def create_token(client, headers, permission="read", **kwargs):
    response = client.post(
        MANAGE, headers=headers, json={"name": "Daily planner", "permission": permission, **kwargs}
    )
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    return {"Authorization": "Bearer " + body["secret"]}, body["token"]


def request_deletion(client, headers, *, password="private"):
    return client.request(
        "DELETE",
        "/api/account",
        headers=headers,
        json={"current_password": password, "confirmation": "DELETE"},
    )
