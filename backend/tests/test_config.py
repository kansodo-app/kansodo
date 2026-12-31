import os

import pytest
from kansodo.config import Settings
from sqlalchemy.engine import make_url


@pytest.fixture(autouse=True)
def isolate_settings_environment(monkeypatch):
    for name in os.environ:
        if name.startswith(("KANSODO_", "KEYCLOAK_")):
            monkeypatch.delenv(name)


def test_keycloak_audience_reads_the_environment_and_allows_explicit_override(monkeypatch):
    monkeypatch.setenv("KEYCLOAK_AUDIENCE", "custom-api")
    assert Settings(_env_file=None).keycloak_audience == "custom-api"
    assert (
        Settings(_env_file=None, keycloak_audience="explicit-api").keycloak_audience
        == "explicit-api"
    )


def test_keycloak_audience_reads_the_env_file(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text("KEYCLOAK_AUDIENCE=custom-api\n")
    assert Settings(_env_file=env_file).keycloak_audience == "custom-api"


def test_public_urls_follow_the_configured_host():
    settings = Settings(_env_file=None, host="192.0.2.10")
    assert settings.app_url == "https://192.0.2.10:5173"
    assert settings.auth_url == "https://192.0.2.10:8080"
    assert settings.keycloak_issuer == "https://192.0.2.10:8080/realms/kansodo"
    assert settings.cors_origins == ["https://192.0.2.10:5173"]
    assert (
        settings.jwks_url == "https://192.0.2.10:8080/realms/kansodo/protocol/openid-connect/certs"
    )


def test_native_url_overrides_keep_issuer_and_origins_consistent():
    settings = Settings(
        _env_file=None,
        host="192.0.2.10",
        app_url="http://localhost:5173/",
        auth_url="http://localhost:18080/",
        keycloak_jwks_url="http://keycloak:8080/realms/kansodo/protocol/openid-connect/certs",
    )
    assert settings.app_url == "http://localhost:5173"
    assert settings.keycloak_issuer == "http://localhost:18080/realms/kansodo"
    assert settings.cors_origins == ["http://localhost:5173"]
    assert settings.jwks_url == "http://keycloak:8080/realms/kansodo/protocol/openid-connect/certs"


def test_database_url_has_no_default_password():
    assert make_url(Settings(_env_file=None).database_url).password is None


def test_database_urls_encode_passwords_for_both_native_and_container_hosts():
    for host in ("localhost", "backend-db"):
        settings = Settings(
            _env_file=None, database_url="", db_host=host, db_password="p@ss:/?#%word"
        )
        url = make_url(settings.database_url)
        assert url.host == host
        assert url.password == "p@ss:/?#%word"
        assert url.database == "kansodo"


def test_explicit_database_urls_take_precedence_over_connection_defaults():
    url = "postgresql+psycopg://user:secret@custom-db:6543/tasks"
    assert Settings(_env_file=None, database_url=url, db_host="backend-db").database_url == url
