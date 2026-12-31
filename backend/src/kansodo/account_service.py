import logging
from datetime import UTC, datetime
from http.cookiejar import CookieJar, DefaultCookiePolicy
from urllib.parse import quote

import httpx2
from fastapi import HTTPException
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from kansodo.config import Settings
from kansodo.deletion_provider import DeletionProvider
from kansodo.schemas import (
    AccountProfile,
    AccountSession,
    AccountUpdate,
    EmailChange,
    PasswordChange,
)


class _IdentitySession(BaseModel):
    id: str
    browser: str | None = None
    device: str | None = None
    ip_address: str | None = Field(default=None, alias="ipAddress")
    started: int
    last_access: int = Field(alias="lastAccess")
    current: bool = False


_session_list = TypeAdapter(list[_IdentitySession])


class NoCookies(DefaultCookiePolicy):
    def set_ok(self, cookie, request):
        return False

    def return_ok(self, cookie, request):
        return False


class AccountService:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.base_url = settings.account_realm_url
        # Shared by synchronous request workers. Credentials remain per request;
        # cookies and redirects must never carry a user's identity to another call.
        self.client = httpx2.Client(
            follow_redirects=False,
            trust_env=False,
            cookies=CookieJar(policy=NoCookies()),
            timeout=httpx2.Timeout(10, connect=3, pool=2),
            limits=httpx2.Limits(
                max_connections=40,
                max_keepalive_connections=20,
                keepalive_expiry=30,
            ),
        )

    def close(self) -> None:
        self.client.close()

    def _request(
        self,
        method: str,
        path: str,
        token: str,
        payload: dict | None = None,
        *,
        expect_json: bool = False,
    ):
        try:
            response = self.client.request(
                method,
                f"{self.base_url}/kansodo-account/{path}",
                json=payload,
                headers={
                    "Authorization": f"Bearer {token}",
                    "Accept": "application/json",
                    "Content-Type": "application/json",
                },
            )
            if not response.is_success:
                raise self._http_error(response)
            # Only a 204 confirms a no-content operation.
            if response.status_code != (200 if expect_json else 204):
                raise HTTPException(502, "Account settings are temporarily unavailable.")
            return response.json() if expect_json else None
        except (httpx2.RequestError, TimeoutError, OSError, ValueError) as exc:
            # The full path can include a session ID. Never log request bodies or exception text.
            logging.getLogger(__name__).warning(
                "Account service failure on %s %s (%s)",
                method,
                path.partition("/")[0],
                type(exc).__name__,
            )
            raise HTTPException(503, "We couldn’t reach your account. Please try again.") from None

    @staticmethod
    def _http_error(error: httpx2.Response) -> HTTPException:
        if error.status_code == 401:
            return HTTPException(401, "Your session has expired. Please sign in again.")
        if error.status_code == 403:
            return HTTPException(403, "We couldn’t update your account right now.")
        if error.status_code not in {400, 404, 409, 429, 503}:
            return HTTPException(502, "Account settings are temporarily unavailable.")
        try:
            body = error.json()
        except ValueError, OSError:
            body = None
        detail = body.get("detail") if isinstance(body, dict) else None
        if not isinstance(detail, str) or not detail.strip():
            detail = "We couldn’t update your account."
        headers = None
        if error.status_code == 429 and error.headers.get("Retry-After"):
            headers = {"Retry-After": error.headers["Retry-After"]}
        return HTTPException(error.status_code, detail, headers=headers)

    @staticmethod
    def _profile(data) -> AccountProfile:
        try:
            return AccountProfile.model_validate(data)
        except ValidationError:
            raise HTTPException(502, "Account settings are temporarily unavailable.") from None

    def read(self, token: str) -> AccountProfile:
        return self._profile(self._request("GET", "profile", token, expect_json=True))

    def check_session(self, token: str) -> None:
        self._request("GET", "active", token)

    def update(self, token: str, payload: AccountUpdate) -> AccountProfile:
        data = self._request(
            "PATCH", "profile", token, payload.model_dump(exclude_unset=True), expect_json=True
        )
        return self._profile(data)

    def change_email(self, token: str, payload: EmailChange) -> AccountProfile:
        # Requesting confirmation leaves the current profile unchanged. Read it
        # first so an unavailable profile cannot turn a sent email into an error.
        profile = self.read(token)
        self._request(
            "POST",
            "email",
            token,
            {
                "currentPassword": payload.current_password.get_secret_value(),
                "email": payload.email,
            },
        )
        return profile

    def change_password(self, token: str, payload: PasswordChange) -> None:
        self._request(
            "POST",
            "password",
            token,
            {
                "currentPassword": payload.current_password.get_secret_value(),
                "newPassword": payload.new_password.get_secret_value(),
            },
        )

    def sessions(self, token: str) -> list[AccountSession]:
        data = self._request("GET", "sessions", token, expect_json=True)
        try:
            return [
                AccountSession(
                    id=item.id,
                    browser=item.browser or "Unknown browser",
                    device=item.device or "Unknown device",
                    ip_address=item.ip_address or "Unknown address",
                    started=datetime.fromtimestamp(item.started, UTC),
                    last_access=datetime.fromtimestamp(item.last_access, UTC),
                    current=item.current,
                )
                for item in _session_list.validate_python(data)
            ]
        except ValueError, OverflowError, OSError:
            raise HTTPException(502, "Account settings are temporarily unavailable.") from None

    def sign_out_sessions(self, token: str, session_id: str | None = None) -> None:
        path = "sessions"
        if session_id is not None:
            path += "/" + quote(session_id, safe="")
        self._request("DELETE", path, token)

    def deletion_provider(self) -> DeletionProvider:
        return DeletionProvider(self.settings, self.client, self.settings.deletion_api_secret)
