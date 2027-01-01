import hashlib
import secrets
from collections import Counter
from datetime import date, datetime, timedelta
from ipaddress import collapse_addresses, ip_network
from time import time
from typing import Annotated, Literal, TypedDict
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator
from pydantic.json_schema import SkipJsonSchema
from sqlalchemy import Row, delete, func, select

from kansodo.api.auth import CurrentUser
from kansodo.api.dependencies import (
    SessionDep,
    UserDep,
    account_timezone,
    lock_account,
    owned_count,
)
from kansodo.api.token_events import HISTORY_LIMIT
from kansodo.db.models import PersonalToken, TokenActivity, TokenUsage, Workspace, utc_now
from kansodo.schemas import WORKSPACE_QUOTA, UTCTimestamp

router = APIRouter(prefix="/api/account/tokens", tags=["developer"])
TOKEN_QUOTA = 10
HISTORY_DAYS = 30
HISTORY_HOURS = 24
Permission = Literal["read", "write", "full"]
LEVELS = {"read": 1, "write": 2, "full": 3}


def require_recent_auth(user: CurrentUser):
    # Refreshing a bearer token changes iat, not the time of interactive authentication.
    auth_time = user.auth_time
    now = time()
    if type(auth_time) is not int or not now - 300 < auth_time <= now:
        raise HTTPException(403, detail={"code": "reauthentication_required"})


def expands_ips(previous: list[str] | None, proposed: list[str] | None) -> bool:
    if previous is None or previous == proposed:
        return False
    if proposed is None:
        return True
    # Compare the union of allowed addresses, including adjacent CIDRs and single hosts.
    old = [ip_network(entry) for entry in previous]
    new = [ip_network(entry) for entry in proposed]
    for version in (4, 6):
        allowed = list(collapse_addresses(net for net in old if net.version == version))
        for net in new:
            if net.version == version and not any(net.subnet_of(item) for item in allowed):
                return True
    return False


class Lifetime(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expires_at: AwareDatetime | None = Field(default_factory=lambda: utc_now() + timedelta(days=90))


TokenName = Annotated[str, Field(min_length=1, max_length=60, pattern=r"^[^\x00-\x1f\x7f]+$")]


class TokenFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    permission: Permission = "read"
    workspace_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=WORKSPACE_QUOTA)
    ip_allowlist: list[str] | None = Field(default=None, min_length=1, max_length=100)


def validated_ips(entries: list[str] | None):
    if entries is None:
        return None
    result = []
    for value in entries:
        try:
            if "%" in value or ("/" in value and not value.split("/", 1)[1].isdecimal()):
                raise ValueError
            network = ip_network(value, strict=True)
        except ValueError:
            raise HTTPException(
                422,
                "Enter a valid IPv4 or IPv6 address or CIDR network. Use the network address for a range.",
            ) from None
        entry = (
            str(network.network_address)
            if network.prefixlen == network.max_prefixlen
            else str(network)
        )
        if entry not in result:
            result.append(entry)
    return result


class TokenCreate(Lifetime, TokenFields):
    name: TokenName


class TokenEdit(TokenFields):
    name: TokenName | SkipJsonSchema[None] = None

    @field_validator("name")
    @classmethod
    def require_name_if_present(cls, value):
        if value is None:
            raise ValueError("name cannot be null")
        return value


class TokenInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    permission: Permission
    suffix: str
    created_at: UTCTimestamp
    expires_at: UTCTimestamp | None
    last_used_at: UTCTimestamp | None
    last_used_ip: str | None
    workspace_ids: list[UUID] | None
    ip_allowlist: list[str] | None


class IssuedToken(BaseModel):
    token: TokenInfo
    secret: str


class UsageDetails(TypedDict):
    endpoints: dict[str, int]
    durations: dict[str, int]
    failures: int


class UsageSeries(TypedDict):
    token_id: UUID
    name: str
    revoked: bool
    hours: list[int]
    days: list[int]
    hourly: dict[int, UsageDetails]
    daily: dict[int, UsageDetails]


class UsageHistory(TypedDict):
    hour: UTCTimestamp
    today: date
    series: list[UsageSeries]


class TokenEvent(TypedDict):
    id: int
    token_id: UUID
    name: str
    revoked: bool
    method: str
    endpoint: str
    status: int
    duration_ms: int | None
    ip: str | None
    occurred_at: UTCTimestamp


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def issue(session, token: PersonalToken, lifetime: Lifetime):
    now = utc_now()
    if lifetime.expires_at and lifetime.expires_at <= now:
        raise HTTPException(422, "Choose an expiration in the future.")
    secret = "knd_" + secrets.token_urlsafe(32)
    token.digest = digest(secret)
    token.suffix = secret[-4:]
    token.created_at = now
    token.expires_at = lifetime.expires_at
    token.last_used_at = None
    token.last_used_ip = None
    session.add(token)
    session.flush()
    result = IssuedToken(token=TokenInfo.model_validate(token), secret=secret)
    session.commit()
    return result


@router.get("", response_model=list[TokenInfo])
def list_tokens(session: SessionDep, user: UserDep):
    return session.scalars(
        select(PersonalToken)
        .where(PersonalToken.owner_id == user.id)
        .order_by(PersonalToken.created_at.desc())
    ).all()


def workspace_scope(session, user, ids):
    if ids is None:
        return None
    count = session.scalar(
        select(func.count())
        .select_from(Workspace)
        .where(Workspace.owner_id == user.id, Workspace.id.in_(ids))
    )
    if count != len(ids):
        raise HTTPException(422, "Choose distinct workspaces from your account.")
    return [str(key) for key in ids]


@router.get("/usage")
def usage(user: UserDep, request: Request):
    return request.app.state.developer_usage(user.id)


def _add_usage(totals, details, index: int, row: Row):
    totals[index] += row.requests
    if index not in details:
        details[index] = {"endpoints": Counter(), "durations": Counter(), "failures": 0}
    counts = details[index]
    counts["failures"] += row.failures
    counts["endpoints"].update(row.endpoints)
    counts["durations"].update(row.durations)


@router.get("/usage/history", response_model=UsageHistory)
def usage_history(user: UserDep, session: SessionDep):
    zone = ZoneInfo(account_timezone(session, user.id))
    now = utc_now()
    local = now.astimezone(zone)
    # Count elapsed hours in UTC so repeated hours at DST transitions stay distinct.
    hour = now - timedelta(
        minutes=local.minute, seconds=local.second, microseconds=local.microsecond
    )
    today = local.date()
    first_day = today - timedelta(days=HISTORY_DAYS - 1)
    first_hour = hour - timedelta(hours=HISTORY_HOURS - 1)
    start = datetime.combine(first_day, datetime.min.time(), tzinfo=zone)
    # A month can span thousands of quarter-hour buckets per token. Fold
    # batches into the chart totals without retaining the full ORM result.
    rows = session.execute(
        select(
            TokenUsage.token_id,
            TokenUsage.name,
            PersonalToken.id.is_(None).label("revoked"),
            TokenUsage.bucket,
            TokenUsage.requests,
            TokenUsage.failures,
            TokenUsage.endpoints,
            TokenUsage.durations,
        )
        .outerjoin(PersonalToken, PersonalToken.id == TokenUsage.token_id)
        .where(TokenUsage.owner_id == user.id, TokenUsage.bucket >= start, TokenUsage.bucket <= now)
        .order_by(TokenUsage.bucket.desc())
        .execution_options(yield_per=500)
    )

    series = {}
    for row in rows:
        if row.token_id not in series:
            series[row.token_id] = {
                "token_id": row.token_id,
                "name": row.name,
                "revoked": row.revoked,
                "hours": [0] * HISTORY_HOURS,
                "days": [0] * HISTORY_DAYS,
                "hourly": {},
                "daily": {},
            }
        item = series[row.token_id]
        day_index = (row.bucket.astimezone(zone).date() - first_day).days
        _add_usage(item["days"], item["daily"], day_index, row)
        if row.bucket >= first_hour:
            hour_index = (row.bucket - first_hour) // timedelta(hours=1)
            _add_usage(item["hours"], item["hourly"], hour_index, row)
    return {"hour": hour, "today": today, "series": list(series.values())}


@router.get("/activity", response_model=list[TokenEvent])
def activity(user: UserDep, session: SessionDep):
    statement = (
        select(
            TokenActivity.id,
            TokenActivity.token_id,
            TokenActivity.name,
            PersonalToken.id.is_(None).label("revoked"),
            TokenActivity.method,
            TokenActivity.endpoint,
            TokenActivity.status,
            TokenActivity.duration_ms,
            TokenActivity.ip,
            TokenActivity.occurred_at,
        )
        .outerjoin(PersonalToken, PersonalToken.id == TokenActivity.token_id)
        .where(TokenActivity.owner_id == user.id)
        .order_by(TokenActivity.id.desc())
        .limit(HISTORY_LIMIT)
    )
    return [dict(row) for row in session.execute(statement).mappings()]


@router.post("", status_code=201, response_model=IssuedToken)
def create_token(
    payload: TokenCreate,
    session: SessionDep,
    user: UserDep,
):
    lock_account(session, user)
    require_recent_auth(user)
    if owned_count(session, user, PersonalToken) >= TOKEN_QUOTA:
        raise HTTPException(
            409,
            f"Revoke a token before creating another. Each account can have up to {TOKEN_QUOTA}.",
        )
    ids = workspace_scope(session, user, payload.workspace_ids)
    return issue(
        session,
        PersonalToken(
            owner_id=user.id,
            name=payload.name,
            permission=payload.permission,
            workspace_ids=ids,
            ip_allowlist=validated_ips(payload.ip_allowlist),
        ),
        payload,
    )


def owned_token(session, user, token_id):
    lock_account(session, user)
    token = session.scalar(
        select(PersonalToken).where(PersonalToken.id == token_id, PersonalToken.owner_id == user.id)
    )
    if not token:
        raise HTTPException(404, "Token not found.")
    return token


@router.patch("/{token_id}", response_model=TokenInfo)
def edit_token(token_id: UUID, payload: TokenEdit, session: SessionDep, user: UserDep):
    token = owned_token(session, user, token_id)
    fields = payload.model_fields_set
    permission = payload.permission if "permission" in fields else token.permission
    ips = validated_ips(payload.ip_allowlist) if "ip_allowlist" in fields else token.ip_allowlist
    workspaces = (
        workspace_scope(session, user, payload.workspace_ids)
        if "workspace_ids" in fields
        else token.workspace_ids
    )
    if (
        LEVELS[permission] > LEVELS[token.permission]
        or (
            token.workspace_ids is not None
            and (workspaces is None or not set(workspaces).issubset(token.workspace_ids))
        )
        or expands_ips(token.ip_allowlist, ips)
    ):
        require_recent_auth(user)
    if payload.name is not None:
        token.name = payload.name
    token.permission = permission
    token.ip_allowlist = ips
    token.workspace_ids = workspaces
    session.commit()
    return token


@router.post("/{token_id}/regenerate", response_model=IssuedToken)
def regenerate(
    token_id: UUID,
    payload: Lifetime,
    session: SessionDep,
    user: UserDep,
):
    token = owned_token(session, user, token_id)
    require_recent_auth(user)
    return issue(session, token, payload)


@router.delete("/{token_id}", status_code=204)
def revoke(
    token_id: UUID,
    session: SessionDep,
    user: UserDep,
):
    token = owned_token(session, user, token_id)
    session.delete(token)
    session.commit()


@router.delete("", status_code=204)
def revoke_all(
    session: SessionDep,
    user: UserDep,
):
    lock_account(session, user)
    session.execute(delete(PersonalToken).where(PersonalToken.owner_id == user.id))
    session.commit()
