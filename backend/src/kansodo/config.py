from pathlib import Path

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

ENV_FILE = Path(__file__).resolve().parents[3] / "dev" / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ENV_FILE, env_prefix="KANSODO_", extra="ignore", validate_by_name=True
    )

    database_url: str = ""
    db_host: str = "localhost"
    db_password: str | None = None
    host: str = "localhost"
    app_url: str = ""
    auth_url: str = ""
    keycloak_issuer: str = ""
    keycloak_jwks_url: str | None = None
    keycloak_audience: str = Field("kansodo-api", validation_alias="KEYCLOAK_AUDIENCE")
    keycloak_internal_url: str = ""
    cors_origins: list[str] = []
    deletion_api_secret: SecretStr | None = None
    deletion_worker_secret: SecretStr | None = None
    deletion_monitor_secret: SecretStr | None = None
    reminder_client_secret: SecretStr | None = None
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_starttls: bool = True
    smtp_user: str = ""
    smtp_password: SecretStr | None = None
    smtp_from: str = "noreply@kansodo.test"

    @model_validator(mode="after")
    def configure_defaults(self):
        self.app_url = (self.app_url or f"https://{self.host}:5173").rstrip("/")
        self.auth_url = (self.auth_url or f"https://{self.host}:8080").rstrip("/")
        self.keycloak_issuer = self.keycloak_issuer or f"{self.auth_url}/realms/kansodo"
        self.cors_origins = self.cors_origins or [self.app_url]
        if not self.database_url:
            self.database_url = URL.create(
                "postgresql+psycopg",
                username="kansodo",
                password=self.db_password,
                host=self.db_host,
                port=5432,
                database="kansodo",
            ).render_as_string(hide_password=False)
        return self

    @property
    def jwks_url(self) -> str:
        return self.keycloak_jwks_url or f"{self.keycloak_issuer}/protocol/openid-connect/certs"

    @property
    def account_realm_url(self) -> str:
        if self.keycloak_internal_url:
            realm = self.keycloak_issuer.rstrip("/").rsplit("/", 1)[-1]
            return f"{self.keycloak_internal_url.rstrip('/')}/realms/{realm}"
        return self.keycloak_issuer.rstrip("/")
