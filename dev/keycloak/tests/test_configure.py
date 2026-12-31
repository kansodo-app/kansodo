import io
import json
import runpy
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

ROOT = Path(__file__).resolve().parents[3]


@pytest.mark.parametrize(
    "client_id,local_email,existing_password_config",
    [
        ("kansodo-web", False, False),
        ("kansodo-web", True, True),
        ("custom-web", False, True),
        ("custom-web", True, False),
    ],
)
def test_identity_configuration_keeps_urls_and_token_audience_consistent(
    monkeypatch, client_id, local_email, existing_password_config
):
    monkeypatch.setenv("KANSODO_APP_URL", "https://tasks.example.test/")
    monkeypatch.setenv("KEYCLOAK_AUDIENCE", "custom-api")
    monkeypatch.setenv("KANSODO_WEB_CLIENT_ID", client_id)
    monkeypatch.setenv("KEYCLOAK_ADMIN_USERNAME", "test-admin")
    monkeypatch.setenv("KEYCLOAK_ADMIN_PASSWORD", "test-password")
    monkeypatch.setenv("KANSODO_LOCAL_EMAIL", "true" if local_email else "false")
    realm_import = json.loads((ROOT / "dev/keycloak/kansodo-realm.json").read_text())
    assert realm_import["clients"][0]["clientId"] == "${KANSODO_WEB_CLIENT_ID}"
    assert realm_import["clientScopeMappings"]["account"][0]["client"] == "${KANSODO_WEB_CLIENT_ID}"
    client = {
        "id": "web-id",
        "clientId": client_id,
        "attributes": {"pkce.code.challenge.method": "S256"},
        "protocolMappers": [
            {"name": "kansodo-api-audience", "config": {"included.custom.audience": "kansodo-api"}},
            {"name": "unrelated", "config": {"value": "keep"}},
        ],
    }
    profile = {
        "attributes": [
            {"name": "email", "required": {"roles": ["user"]}},
            {
                "name": "firstName",
                "required": {"roles": ["user"]},
                "validations": {"length": {"max": 255}},
                "permissions": {"view": ["admin", "user"], "edit": ["admin", "user"]},
            },
            {"name": "lastName", "required": {}},
            {"name": "custom", "required": {"scopes": ["custom-scope"]}},
        ],
        "groups": [{"name": "custom-group"}],
    }
    updates = {}
    realm_state = {
        "registrationFlow": "custom registration",
        "revokeRefreshToken": False,
        "refreshTokenMaxReuse": 3,
        "eventsListeners": ["jboss-logging", "custom-listener"],
    }
    password_step = {
        "id": "password-step",
        "providerId": "registration-password-action",
        "requirement": "REQUIRED",
    }
    password_config = {
        "id": "password-config",
        "alias": "existing-password-config",
        "config": {"unrelated": "preserve"},
    }
    if existing_password_config:
        password_step["authenticationConfig"] = "password-config"
    created_configs = []
    scoped_roles = []

    def identity_server(request, timeout):
        path = urlsplit(request.full_url).path
        body = {}
        status = 200
        if path.endswith("/token"):
            body = {"access_token": "admin-token"}
        elif request.get_method() == "POST" and path.endswith(
            "/clients/web-id/scope-mappings/clients/account-id"
        ):
            scoped_roles[:] = json.loads(request.data)
            status = 204
        elif request.get_method() == "POST" and path.endswith("/executions/password-step/config"):
            created = json.loads(request.data)
            created_configs.append(created)
            password_config.clear()
            password_config.update(created, id="password-config")
            password_step["authenticationConfig"] = "password-config"
            status = 201
        elif request.get_method() == "PUT":
            updates[path] = json.loads(request.data)
            if path == "/admin/realms/kansodo":
                realm_state.update(updates[path])
            elif path.endswith("/clients/web-id"):
                client.update(updates[path])
            elif path.endswith("/users/profile"):
                profile.update(updates[path])
            elif path.endswith("/authentication/config/password-config"):
                password_config.update(updates[path])
            status = 204
        elif path == "/admin/realms/kansodo":
            body = realm_state
        elif path.endswith("/flows/custom%20registration/executions"):
            body = [
                password_step,
                {"id": "profile-step", "providerId": "registration-user-creation"},
            ]
        elif path.endswith("/authentication/config/password-config"):
            body = password_config
        elif path.endswith("/users/profile"):
            body = profile
        elif path.endswith("/required-actions"):
            body = [{"alias": "delete_account", "providerId": "delete_account", "enabled": True}]
        elif path.endswith("/UPDATE_EMAIL"):
            body = {
                "alias": "UPDATE_EMAIL",
                "enabled": False,
                "config": {"max_auth_age": "300", "verifyEmail": "false"},
            }
        elif path.endswith("/VERIFY_EMAIL"):
            body = {"alias": "VERIFY_EMAIL", "enabled": True, "config": {"max_auth_age": "300"}}
        elif path.endswith("/clients"):
            requested_id = parse_qs(urlsplit(request.full_url).query)["clientId"][0]
            if requested_id == "account":
                body = [{"id": "account-id", "clientId": "account"}]
            else:
                body = [client] if requested_id == client["clientId"] else []
        elif "/clients/account-id/roles/" in path:
            role = path.rsplit("/", 1)[-1]
            body = {"id": f"{role}-id", "name": role}
        else:
            raise AssertionError(f"Unexpected identity request: {path}")
        response = io.BytesIO(b"" if status == 201 else json.dumps(body).encode())
        response.status = status
        return response

    monkeypatch.setattr("urllib.request.urlopen", identity_server)
    configure = runpy.run_path(str(ROOT / "dev/keycloak/configure.py"))["configure"]
    configure()
    configure()  # Reapplying configuration preserves the imported client.
    realm = updates["/admin/realms/kansodo"]
    for settings in (realm_import, realm):
        assert settings["revokeRefreshToken"] is True
        assert settings["refreshTokenMaxReuse"] == 0
    assert not updates["/admin/realms/kansodo/authentication/required-actions/delete_account"][
        "enabled"
    ]
    assert realm["verifyEmail"] is False
    assert realm["emailTheme"] == "kansodo"
    assert realm["eventsListeners"] == ["jboss-logging", "custom-listener", "email"]
    assert password_config["config"]["always_set_password_on_register_form"] == "true"
    assert len(created_configs) == (0 if existing_password_config else 1)
    if existing_password_config:
        assert password_config["alias"] == "existing-password-config"
        assert password_config["config"]["unrelated"] == "preserve"
    if local_email:
        assert realm["smtpServer"] == {
            "host": "mailpit",
            "port": "1025",
            "from": "noreply@kansodo.test",
            "fromDisplayName": "Kansodo",
            "auth": "false",
            "ssl": "false",
            "starttls": "false",
        }
    else:
        # Normal startup must leave an existing SMTP configuration alone.
        assert "smtpServer" not in realm
    saved = updates["/admin/realms/kansodo/clients/web-id"]
    assert saved["clientId"] == client_id
    assert saved["rootUrl"] == "https://tasks.example.test"
    assert saved["baseUrl"] == "https://tasks.example.test/"
    assert saved["fullScopeAllowed"] is False
    assert scoped_roles == [
        {"id": "manage-account-id", "name": "manage-account"},
        {"id": "view-profile-id", "name": "view-profile"},
    ]
    assert saved["redirectUris"] == [
        "https://tasks.example.test/",
        "https://tasks.example.test/account",
        "https://tasks.example.test/analytics",
    ]
    assert saved["webOrigins"] == ["https://tasks.example.test"]
    assert saved["attributes"] == {
        "pkce.code.challenge.method": "S256",
        "post.logout.redirect.uris": "https://tasks.example.test/",
    }
    assert saved["protocolMappers"][0]["config"]["included.custom.audience"] == "custom-api"
    assert saved["protocolMappers"][1] == {"name": "unrelated", "config": {"value": "keep"}}
    assert updates["/admin/realms/kansodo/authentication/required-actions/UPDATE_EMAIL"]["enabled"]
    assert updates["/admin/realms/kansodo/authentication/required-actions/UPDATE_EMAIL"][
        "config"
    ] == {
        "max_auth_age": "300",
        "verifyEmail": "true",
    }
    assert updates["/admin/realms/kansodo/authentication/required-actions/VERIFY_EMAIL"] == {
        "alias": "VERIFY_EMAIL",
        "enabled": True,
        "defaultAction": True,
        "config": {"max_auth_age": "300", "emailResendCooldownSeconds": "60"},
    }
    saved_profile = updates["/admin/realms/kansodo/users/profile"]
    assert saved_profile == {
        "attributes": [
            {"name": "email", "required": {"roles": ["user"]}},
            {
                "name": "firstName",
                "validations": {"length": {"max": 255}},
                "permissions": {"view": ["admin", "user"], "edit": ["admin", "user"]},
            },
            {"name": "lastName"},
            {"name": "custom", "required": {"scopes": ["custom-scope"]}},
        ],
        "groups": [{"name": "custom-group"}],
    }


def test_registration_without_enabled_password_validation_is_rejected():
    configure = runpy.run_path(str(ROOT / "dev/keycloak/configure.py"))

    def executions(path):
        assert path == "authentication/flows/registration/executions"
        return [
            {"providerId": "registration-password-action", "requirement": "DISABLED"},
            {"providerId": "registration-user-creation", "requirement": "REQUIRED"},
        ]

    with pytest.raises(ValueError, match="enabled Password Validation"):
        configure["configure_registration"](executions, "registration")


@pytest.mark.parametrize("clients", [[], [{"id": "first"}, {"id": "second"}]])
def test_missing_or_ambiguous_web_client_cannot_receive_account_roles(monkeypatch, clients):
    monkeypatch.setenv("KANSODO_WEB_CLIENT_ID", "tasks")
    configure = runpy.run_path(str(ROOT / "dev/keycloak/configure.py"))

    def lookup(path):
        assert path == "clients?clientId=tasks"
        return clients

    with pytest.raises(ValueError, match="Expected one Kansodo web client"):
        configure["configure_web_client"](lookup, "https://tasks.example.test")
