import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from time import monotonic
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient, PyJWKClientConnectionError, PyJWTError

from kansodo.config import Settings
from kansodo.db.accounts import blocked

bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class CurrentUser:
    id: str
    username: str
    workspace_ids: frozenset[UUID] | None = None
    auth_time: int | None = None


class SigningKeyClient(PyJWKClient):
    _retry_after = 0.0

    def fetch_data(self):
        # PyJWT serializes key lookups. After a failed fetch, let queued
        # requests fail promptly instead of each waiting another five seconds.
        if monotonic() < self._retry_after:
            raise PyJWKClientConnectionError("Signing keys temporarily unavailable")
        try:
            return super().fetch_data()
        except (PyJWTError, OSError, ValueError, TypeError) as exc:
            self._retry_after = monotonic() + 1
            logging.getLogger(__name__).warning(
                "Unable to fetch sign-in service keys (%s)", type(exc).__name__
            )
            raise PyJWKClientConnectionError("Signing keys temporarily unavailable") from None


class TokenVerifier:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.jwks = SigningKeyClient(settings.jwks_url, cache_jwk_set=True, lifespan=300, timeout=5)

    def verify(self, token: str) -> CurrentUser:
        if token.startswith("knd_"):
            raise HTTPException(
                401, "Personal tokens require /api/v1/", headers={"WWW-Authenticate": "Bearer"}
            )
        try:
            signing_key = self.jwks.get_signing_key_from_jwt(token)
            claims = jwt.decode(
                token,
                signing_key.key,
                algorithms=["RS256"],
                audience=self.settings.keycloak_audience,
                issuer=self.settings.keycloak_issuer,
                options={"require": ["exp", "iat", "sub", "iss", "aud", "typ"]},
            )
            if claims["typ"] != "Bearer" or not claims["sub"]:
                raise jwt.InvalidTokenError("An access token is required")
            return CurrentUser(
                id=claims["sub"],
                username=claims.get("preferred_username", claims["sub"]),
                auth_time=claims.get("auth_time"),
            )
        except PyJWKClientConnectionError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="We couldn't connect to the sign-in service. Please try again.",
            ) from exc
        except (PyJWTError, ValueError, TypeError) as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired access token",
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc


def get_verified_user(
    request: Request,
    response: Response,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> CurrentUser:
    try:
        if credentials is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sign in to access your tasks",
                headers={"WWW-Authenticate": "Bearer"},
            )
        user = request.app.state.token_verifier.verify(credentials.credentials)
        with request.app.state.session_factory() as session:
            if blocked(session, user.id):
                raise HTTPException(401, "This account is unavailable.")
    except HTTPException:
        request.app.state.reserve_rate_limit(request, response)
        raise
    return user


@contextmanager
def identity_operation(
    request: Request, response: Response, user: CurrentUser, *, session_check: bool = False
):
    """Reserve quota, then let an identity operation enforce the live session.

    Profile and session list endpoints authenticate and read or update in
    one Keycloak call. Every other endpoint still requires check_session.
    """
    request.state.rate_limit_user_id = user.id
    refund = request.app.state.reserve_rate_limit(request, response)
    try:
        yield
    except HTTPException as exc:
        if session_check or exc.status_code in {401, 403, 503}:
            refund()
            request.state.rate_limit_user_id = None
            request.app.state.reserve_rate_limit(request, response)
        raise


def get_profile_user(
    request: Request,
    response: Response,
    user: Annotated[CurrentUser, Depends(get_verified_user)],
) -> Iterator[CurrentUser]:
    # Reserve before body validation too. The profile endpoint's single Keycloak
    # operation must authenticate the live session before reading or writing.
    with identity_operation(request, response, user):
        yield user


def get_current_user(
    request: Request,
    response: Response,
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)],
    user: Annotated[CurrentUser, Depends(get_verified_user)],
) -> CurrentUser:
    # Signature validation alone accepts a revoked session until its token expires.
    with identity_operation(request, response, user, session_check=True):
        request.app.state.account_service.check_session(credentials.credentials)
    return user
