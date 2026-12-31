"""Narrow, role-specific Keycloak calls. Never propagate upstream bodies or credentials."""

from datetime import datetime
from uuid import UUID

import httpx2
from pydantic import BaseModel, Field, SecretStr, TypeAdapter

from kansodo.config import Settings
from kansodo.schemas import AccountDelete


class RemovalEvent(BaseModel):
    operation: UUID
    subject: str = Field(min_length=1, max_length=255)
    created: datetime


_events = TypeAdapter(list[RemovalEvent])


class Unconfirmed(Exception):
    pass


class DeletionProvider:
    def __init__(self, settings: Settings, client: httpx2.Client, secret: SecretStr | None):
        if not settings.keycloak_internal_url or not secret or len(secret.get_secret_value()) < 32:
            raise Unconfirmed
        self.url = f"{settings.account_realm_url}/kansodo-account/deletion"
        self.client = client
        self.secret = secret

    def _post(self, action: str, body: dict | list[dict], token: str | None = None):
        headers = {"X-Kansodo-Service": self.secret.get_secret_value()}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        try:
            response = self.client.post(
                f"{self.url}/{action}", json=body, headers=headers, timeout=4
            )
            if response.status_code == 200:
                return response.json()
        except httpx2.HTTPError, TimeoutError, OSError, ValueError:
            pass
        raise Unconfirmed

    def request(self, action: str, operation: UUID, subject: str, *, token=None, **fields) -> str:
        result = self._post(
            action, {"operation": str(operation), "subject": subject, **fields}, token
        )
        if not isinstance(result, dict) or not isinstance(result.get("state"), str):
            raise Unconfirmed
        if result.get("operation") != str(operation) or result.get("subject") != subject:
            return "conflict"
        if result["state"] not in {
            "approved",
            "closed",
            "limited",
            "rejected",
            "completed",
            "present",
            "absent",
            "conflict",
            "acknowledged",
        }:
            raise Unconfirmed
        return result["state"]

    def authorize(
        self, operation: UUID, subject: str, deadline: datetime, token: str, payload: AccountDelete
    ) -> str:
        result = self.request(
            "authorize",
            operation,
            subject,
            token=token,
            deadline=int(deadline.timestamp()),
            confirmation=payload.confirmation,
            currentPassword=payload.current_password.get_secret_value(),
        )
        # Read the committed decision in a separate request before reporting
        # approval or releasing a block. Never retry a password submission.
        if result == "conflict":
            return "conflict"
        if result not in {"approved", "rejected", "limited"}:
            raise Unconfirmed
        expected = "approved" if result == "approved" else "closed"
        stored = self.request("approval", operation, subject)
        if stored == "conflict" or (stored in {"approved", "closed"} and stored != expected):
            return "conflict"
        if stored != expected:
            raise Unconfirmed
        return result

    def events(self) -> list[RemovalEvent]:
        try:
            return _events.validate_python(self._post("events", {}))
        except ValueError:
            raise Unconfirmed from None

    def acknowledge(self, events: list[RemovalEvent]) -> None:
        body = [{"operation": str(event.operation), "subject": event.subject} for event in events]
        if self._post("ack", body) != {"state": "acknowledged"}:
            raise Unconfirmed

    def reconcile(self, operation: UUID, subject: str, state: str, source: str) -> str:
        # Administrative outbox IDs have no approval ledger entry, even in review.
        if source == "admin_event":
            return self.request("absence", operation, subject)
        action = {
            "authorizing": "close",
            "authorized": "complete",
            "review": "status",
        }[state]
        result = self.request(action, operation, subject)
        # Independently verify effects of writes before destructive cleanup or unlock.
        if result == "completed" or (action == "close" and result == "closed"):
            return self.request("status", operation, subject)
        return result
