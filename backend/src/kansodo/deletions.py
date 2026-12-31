"""The account block doubles as the recovery queue. No network I/O inside transactions."""

import logging
import random
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import delete, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from kansodo.db.accounts import lock_owner
from kansodo.db.models import (
    AccountDeletion,
    AccountPreferences,
    DeletedAccount,
    PersonalToken,
    ReminderDelivery,
    Tag,
    TaskActivity,
    TaskUndo,
    Todo,
    TokenActivity,
    TokenUsage,
    Workspace,
    utc_now,
)
from kansodo.deletion_provider import DeletionProvider, RemovalEvent, Unconfirmed

log = logging.getLogger(__name__)
AUTHORIZATION_WINDOW = timedelta(seconds=30)
WAIT_SECONDS = 2
LEASE = timedelta(seconds=45)
OVERDUE = timedelta(minutes=15)


def wake(session: Session):
    session.execute(text("NOTIFY account_deletions"))


def start(session: Session, owner: str, operation: UUID) -> datetime:
    """Caller holds the guarded owner lock. Confirm even an ambiguous first commit."""
    deadline = utc_now() + AUTHORIZATION_WINDOW
    job = AccountDeletion(
        operation_id=operation,
        owner_id=owner,
        source="self_service",
        state="authorizing",
        next_attempt_at=deadline,
    )
    session.add(job)
    try:
        session.commit()
        return deadline
    except SQLAlchemyError:
        session.close()
        lock_owner(session, owner)
        saved = session.get(AccountDeletion, operation)
        if not saved or saved.owner_id != owner or saved.state != "authorizing" or saved.lease_id:
            raise
        deadline = saved.next_attempt_at
        session.close()
        return deadline


def decide(session: Session, owner: str, operation: UUID, decision: str):
    lock_owner(session, owner)
    current = session.get(AccountDeletion, operation, with_for_update=True)
    if (
        not current
        or current.state != "authorizing"
        or current.lease_id
        or current.owner_id != owner
    ):
        raise Unconfirmed
    if decision == "approved":
        current.state = "authorized"
        current.next_attempt_at = utc_now()
        wake(session)
    elif decision in {"rejected", "limited"}:
        session.delete(current)
    elif decision == "conflict":
        current.state = "review"
        current.last_error_code = "contradiction"
        session.commit()
        log.error("Deletion requires review operation=%s", operation)
        raise Unconfirmed
    else:
        raise Unconfirmed
    session.commit()


def finished(session: Session, owner: str) -> bool:
    # A single statement avoids observing opposite sides of the purge commit.
    marker, pending = session.execute(
        select(
            select(DeletedAccount).where(DeletedAccount.owner_id == owner).exists(),
            select(AccountDeletion).where(AccountDeletion.owner_id == owner).exists(),
        )
    ).one()
    return marker and not pending


def await_cleanup(session: Session, owner: str) -> bool:
    until = time.monotonic() + WAIT_SECONDS
    while True:
        done = finished(session, owner)
        session.close()  # Return the pool slot before sleeping.
        if done or time.monotonic() >= until:
            return done
        time.sleep(0.1)


def record_event(session: Session, event: RemovalEvent):
    lock_owner(session, event.subject)
    if session.get(DeletedAccount, event.subject):
        return
    current = session.scalar(
        select(AccountDeletion).where(AccountDeletion.owner_id == event.subject).with_for_update()
    )
    if current:
        # A self-service removal produces the same event. Keep its approved
        # job. An unanswered authorization must no longer be able to unlock.
        if current.state != "authorizing":
            return
        session.delete(current)
        session.flush()
    session.add(
        AccountDeletion(
            operation_id=event.operation,
            owner_id=event.subject,
            source="admin_event",
            state="verifying_absence",
            created_at=event.created,
        )
    )
    wake(session)


@dataclass(frozen=True)
class Claim:
    operation: UUID
    owner: str
    state: str
    source: str
    lease: UUID


def claim_one(factory) -> Claim | None:
    now = utc_now()
    with factory.begin() as session:
        job = session.scalar(
            select(AccountDeletion)
            .where(
                AccountDeletion.next_attempt_at <= now,
                or_(AccountDeletion.lease_until.is_(None), AccountDeletion.lease_until <= now),
            )
            .order_by(AccountDeletion.next_attempt_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if not job:
            return None
        # A completed marker cannot normally coexist with a pending row.
        # Detect this before issuing even an approved remote removal.
        if job.state != "review" and session.get(DeletedAccount, job.owner_id):
            job.state = "review"
            job.last_error_code = "contradiction"
            log.error("Deletion requires review operation=%s", job.operation_id)
        job.lease_id = uuid4()
        job.lease_until = now + LEASE
        job.attempts += 1
        return Claim(job.operation_id, job.owner_id, job.state, job.source, job.lease_id)


def purge(session: Session, job: AccountDeletion):
    # Task deletion generates history, so remove that history afterwards.
    for model in (
        ReminderDelivery,
        Todo,
        Tag,
        TaskActivity,
        TaskUndo,
        PersonalToken,
        TokenActivity,
        TokenUsage,
        AccountPreferences,
        Workspace,
    ):
        session.execute(delete(model).where(model.owner_id == job.owner_id))
    session.execute(insert(DeletedAccount).values(owner_id=job.owner_id).on_conflict_do_nothing())
    session.delete(job)


def retry(job: AccountDeletion, code: str):
    job.last_error_code = code
    ceiling = min(900, 5 * 2 ** min(job.attempts, 8))
    job.next_attempt_at = utc_now() + timedelta(seconds=random.uniform(ceiling / 2, ceiling))
    job.lease_id = job.lease_until = None


def apply_result(factory, claim: Claim, result: str):
    with factory.begin() as session:
        lock_owner(session, claim.owner)
        job = session.get(AccountDeletion, claim.operation, with_for_update=True)
        if (
            not job
            or job.owner_id != claim.owner
            or job.lease_id != claim.lease
            or job.state != claim.state
            or job.source != claim.source
            or job.lease_until <= utc_now()
        ):
            return
        if job.state == "review" or session.get(DeletedAccount, claim.owner):
            job.state = "review"
            # Keep the latest absence check visible to operators without
            # allowing new evidence to release or purge an account in review.
            if claim.source == "admin_event" and result in {"present", "absent"}:
                retry(job, f"review_{result}")
            else:
                retry(job, "contradiction")
        elif result == "absent":
            purge(session, job)
        elif result == "closed" and job.state == "authorizing":
            session.delete(job)
        elif result == "approved" and job.state == "authorizing":
            job.state = "authorized"
            job.next_attempt_at = utc_now()
            job.lease_id = job.lease_until = job.last_error_code = None
            wake(session)
        elif result == "approved" and job.state == "authorized":
            # Completion did not commit. Stored approval still permits retry.
            retry(job, "incomplete")
        elif result in {"unavailable", "database"}:
            retry(job, result)
        else:
            job.state = "review"
            retry(job, "contradiction")
            log.error("Deletion requires review operation=%s", claim.operation)


def process_one(factory, provider: DeletionProvider) -> bool:
    claim = claim_one(factory)
    if not claim:
        return False
    try:
        result = provider.reconcile(claim.operation, claim.owner, claim.state, claim.source)
    except Unconfirmed:
        result = "unavailable"
    try:
        apply_result(factory, claim, result)
    except SQLAlchemyError:
        # The connection may have failed after committing the purge.
        with factory() as session:
            if finished(session, claim.owner):
                return True
            if result == "absent" and not session.get(AccountDeletion, claim.operation):
                log.error("Deletion records inconsistent operation=%s", claim.operation)
                return True
        log.warning("Deletion commit unconfirmed operation=%s", claim.operation)
        apply_result(factory, claim, "database")
    return True
