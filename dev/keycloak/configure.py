import json
import os
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


def configure_registration(api, flow):
    executions = api(f"authentication/flows/{quote(flow, safe='')}/executions")
    password_steps = [
        step
        for step in executions
        if step.get("providerId") == "registration-password-action"
        and step.get("requirement") != "DISABLED"
    ]
    if not password_steps:
        raise ValueError("The registration flow must contain an enabled Password Validation step")
    for step in password_steps:
        config_id = step.get("authenticationConfig")
        config = (
            api(f"authentication/config/{config_id}")
            if config_id
            else {"alias": f"kansodo-signup-password-{step['id']}", "config": {}}
        )
        # Collect and validate the password during signup, before email verification.
        config.setdefault("config", {})["always_set_password_on_register_form"] = "true"
        if config_id:
            api(f"authentication/config/{config_id}", config)
        else:
            api(f"authentication/executions/{step['id']}/config", config, method="POST")


def find_client(api, client_id, description):
    clients = api("clients?" + urlencode({"clientId": client_id}))
    if len(clients) != 1:
        raise ValueError(f"Expected one {description} client")
    return clients[0]


def configure_web_client(api, app_url):
    client_id = os.getenv("KANSODO_WEB_CLIENT_ID", "kansodo-web")
    client = find_client(api, client_id, "Kansodo web")
    client.update(
        {
            "fullScopeAllowed": False,
            "rootUrl": app_url,
            "baseUrl": f"{app_url}/",
            "redirectUris": [f"{app_url}/", f"{app_url}/account", f"{app_url}/analytics"],
            "webOrigins": [app_url],
        }
    )
    client.setdefault("attributes", {})["post.logout.redirect.uris"] = f"{app_url}/"
    audience = os.getenv("KEYCLOAK_AUDIENCE", "kansodo-api")
    for mapper in client.get("protocolMappers", []):
        if mapper.get("name") == "kansodo-api-audience":
            mapper.setdefault("config", {})["included.custom.audience"] = audience
    api(f"clients/{client['id']}", client)
    account_id = find_client(api, "account", "Keycloak account")["id"]
    roles = [
        api(f"clients/{account_id}/roles/{role}") for role in ("manage-account", "view-profile")
    ]
    api(f"clients/{client['id']}/scope-mappings/clients/{account_id}", roles, method="POST")


def configure():
    base = "http://keycloak:8080"
    app_url = os.environ["KANSODO_APP_URL"].rstrip("/")
    credentials = urlencode(
        {
            "grant_type": "password",
            "client_id": "admin-cli",
            "username": os.environ["KEYCLOAK_ADMIN_USERNAME"],
            "password": os.environ["KEYCLOAK_ADMIN_PASSWORD"],
        }
    ).encode()

    request = Request(
        f"{base}/realms/master/protocol/openid-connect/token",
        data=credentials,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urlopen(request, timeout=15) as response:
        token = json.load(response)["access_token"]

    def api(path="", payload=None, method=None):
        request = Request(
            f"{base}/admin/realms/kansodo" + (f"/{path}" if path else ""),
            data=json.dumps(payload).encode() if payload is not None else None,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            method=method or ("PUT" if payload is not None else "GET"),
        )
        with urlopen(request, timeout=15) as response:
            if response.status == 204:
                return None
            body = response.read()
            return json.loads(body) if body else None

    realm = api()
    settings = {
        "loginTheme": "kansodo",
        "accountTheme": "kansodo",
        "emailTheme": "kansodo",
        "verifyEmail": False,
        "revokeRefreshToken": True,
        "refreshTokenMaxReuse": 0,
    }
    settings["eventsListeners"] = list(
        dict.fromkeys([*realm.get("eventsListeners", ["jboss-logging"]), "email"])
    )
    if os.getenv("KANSODO_LOCAL_EMAIL") == "true":
        settings["smtpServer"] = {
            "host": "mailpit",
            "port": "1025",
            "from": "noreply@kansodo.test",
            "fromDisplayName": "Kansodo",
            "auth": "false",
            "ssl": "false",
            "starttls": "false",
        }
    # Only Kansodo can commit the local block before self-service deletion.
    for action in api("authentication/required-actions"):
        if action["providerId"] == "delete_account":
            action.update(enabled=False, defaultAction=False)
            api(f"authentication/required-actions/{quote(action['alias'], safe='')}", action)
    # Verify signup through its required action; email changes use UPDATE_EMAIL
    # confirmation while the existing address remains active.
    verify_action = api("authentication/required-actions/VERIFY_EMAIL")
    verify_action["enabled"] = True
    verify_action["defaultAction"] = True
    verify_action.setdefault("config", {})["emailResendCooldownSeconds"] = "60"
    api("authentication/required-actions/VERIFY_EMAIL", verify_action)
    api(payload=settings)
    profile = api("users/profile")
    for attribute in profile["attributes"]:
        if attribute["name"] in {"firstName", "lastName"}:
            attribute.pop("required", None)
    api("users/profile", profile)
    email_action = api("authentication/required-actions/UPDATE_EMAIL")
    email_action["enabled"] = True
    email_action.setdefault("config", {})["verifyEmail"] = "true"
    api("authentication/required-actions/UPDATE_EMAIL", email_action)
    configure_registration(api, realm.get("registrationFlow", "registration"))
    configure_web_client(api, app_url)
    print(f"Keycloak Kansodo theme and web client configured for {app_url}")


if __name__ == "__main__":
    try:
        configure()
    except HTTPError as exc:
        raise SystemExit(
            f"Keycloak configuration failed (HTTP {exc.code}). Check the administrator credentials in the deployment environment file."
        ) from None
    except (URLError, KeyError, ValueError) as exc:
        raise SystemExit(f"Keycloak configuration failed: {exc}") from None
