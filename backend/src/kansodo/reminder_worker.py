import logging
import time
from datetime import timedelta
from functools import partial
from zoneinfo import ZoneInfo

import httpx2
from fastapi import HTTPException
from sqlalchemy import Date, and_, cast, func, or_, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from kansodo.api.auth import CurrentUser
from kansodo.api.dependencies import lock_account, sync_schedules
from kansodo.config import Settings
from kansodo.db.engine import make_engine
from kansodo.db.models import (
    AccountPreferences,
    ReminderDelivery,
    Tag,
    Task,
    TaskTag,
    Workspace,
    utc_now,
)
from kansodo.reminder_email import deliver, recipient_client
from kansodo.reminders import GRACE, matches
from kansodo.schemas import Preferences

log = logging.getLogger(__name__)


def advance_series(factory):
    # Use each owner's calendar, even if they haven't opened the app today.
    today = cast(func.timezone(func.coalesce(AccountPreferences.timezone, "UTC"), func.now()), Date)
    due = (
        select(Task.owner_id)
        .outerjoin(AccountPreferences, AccountPreferences.owner_id == Task.owner_id)
        .where(
            Task.series_id.is_not(None),
            ~Task.completed,
            or_(
                Task.reminder.is_not(None), Task.future_values["reminder"].as_string().is_not(None)
            ),
            or_(
                and_(Task.paused, Task.resume_on <= today),
                and_(
                    ~Task.paused,
                    Task.due_date < today,
                    Task.recurrence["overdue"].as_string() == "auto_skip",
                ),
            ),
        )
        .distinct()
    )
    with factory() as session:
        owners = session.scalars(due).all()
    for owner in owners:
        try:
            with factory() as session:
                sync_schedules(session, CurrentUser(owner, owner))
        except Exception as exc:
            log.error("Schedule reconciliation failed (%s)", type(exc).__name__)


def _retry(job, now):
    retry = now + timedelta(seconds=min(300, 15 * 2 ** min(job.attempts, 5)))
    if retry <= job.scheduled_at + GRACE:
        job.status = "pending"
        job.next_attempt = retry
    else:
        job.status = "failed"
        job.next_attempt = None


def dispatch_one(factory, settings, *, send=deliver, clock=utc_now):
    with factory.begin() as session:
        now = clock()
        job = session.scalar(
            select(ReminderDelivery)
            .where(ReminderDelivery.next_attempt <= now)
            .order_by(ReminderDelivery.next_attempt)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if not job:
            return False
        if job.status == "sending":
            # A crashed process may already have handed this message to SMTP.
            job.status = "unknown"
            job.next_attempt = None
            log.warning("Unconfirmed reminder delivery %s", job.id)
            return True
        job.status = "sending"
        claim_until = now + timedelta(minutes=2)
        job.next_attempt = claim_until
        job.attempts += 1
        key, owner = job.id, job.owner_id

    with factory() as session:
        # Same lock order as edits, undo and account deletion. Never hold the
        # queue claim transaction while waiting for the owner's lock.
        user = CurrentUser(owner, owner)
        try:
            lock_account(session, user)
        except HTTPException as exc:
            if exc.status_code != 401:
                raise
            # An authorization may still be rejected. We have not contacted
            # SMTP, so defer only this claim without spending a delivery attempt.
            job = session.get(ReminderDelivery, key, with_for_update=True)
            if job and job.status == "sending" and job.next_attempt == claim_until:
                now = clock()
                deadline = job.scheduled_at + GRACE
                job.attempts -= 1
                if now >= deadline:
                    job.status = "expired"
                    job.next_attempt = None
                else:
                    job.status = "pending"
                    job.next_attempt = min(now + timedelta(seconds=30), deadline)
                session.commit()
            return True
        except OperationalError as exc:
            if getattr(exc.orig, "sqlstate", None) != "55P03":
                raise
            # No send was attempted. Requeue only our own claim, as an edit
            # could have cancelled the delivery while we waited.
            session.rollback()
            job = session.get(ReminderDelivery, key, with_for_update=True)
            if job and job.status == "sending" and job.next_attempt == claim_until:
                _retry(job, clock())
                outcome = job.status
                session.commit()
                log.warning("Reminder %s account lock timed out, status=%s", key, outcome)
            return True
        job = session.get(ReminderDelivery, key, with_for_update=True)
        if not job or job.status != "sending" or job.next_attempt != claim_until:
            return True
        task = session.get(Task, job.task_id)
        prefs = session.get(AccountPreferences, owner) or Preferences()
        now = clock()
        job.next_attempt = None
        zone = ZoneInfo(prefs.timezone)
        if not prefs.email_reminders or not matches(job, task, zone):
            job.status = "cancelled"
        elif (
            task.recurrence
            and task.recurrence.get("overdue") == "auto_skip"
            and task.due_date < now.astimezone(zone).date()
        ):
            # Midnight may have passed since the last successful series scan.
            job.status = "cancelled"
        elif now - job.scheduled_at > GRACE:
            job.status = "expired"
        else:
            workspace = (
                session.get(Workspace, task.workspace_id).name if prefs.email_workspace else None
            )
            tags = []
            if prefs.email_tags:
                tags = session.execute(
                    select(Tag.name, Tag.color)
                    .join(TaskTag, Tag.id == TaskTag.tag_id)
                    .where(TaskTag.task_id == task.id, Tag.owner_id == owner)
                    .order_by(TaskTag.position)
                ).all()
            try:
                job.status = send(settings, task, workspace, prefs, job, now, tags)
            except (httpx2.HTTPError, OSError, ValueError, KeyError) as exc:
                log.warning("Reminder %s delivery error (%s)", key, type(exc).__name__)
                job.status = "retry"
            if job.status == "sent":
                job.sent_at = clock()
            elif job.status == "retry":
                _retry(job, clock())
        outcome = job.status
        attempt = job.attempts
        delay = ((job.sent_at if outcome == "sent" else now) - job.scheduled_at).total_seconds()
        session.commit()
        log.info(
            "Reminder %s status=%s attempt=%d delay_seconds=%.1f",
            key,
            outcome,
            attempt,
            delay,
        )
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx2").setLevel(logging.WARNING)
    settings = Settings()
    if (
        not settings.smtp_host
        or not settings.reminder_client_secret
        or len(settings.reminder_client_secret.get_secret_value()) < 32
    ):
        raise SystemExit("Configure the reminder client and SMTP host before starting.")
    if settings.smtp_user and (not settings.smtp_password or not settings.smtp_starttls):
        raise SystemExit("SMTP authentication requires a password and STARTTLS.")
    engine = make_engine(settings.database_url)
    try:
        with recipient_client() as http:
            run_worker(sessionmaker(engine), settings, partial(deliver, http=http))
    finally:
        engine.dispose()


def run_worker(factory, settings, send):
    while True:
        try:
            advance_series(factory)
        except Exception as exc:
            # Existing deliveries are independently validated under the owner lock.
            log.error("Reminder schedule scan failed (%s)", type(exc).__name__)
        try:
            until = time.monotonic() + 15
            while time.monotonic() < until and dispatch_one(factory, settings, send=send):
                pass
            time.sleep(max(0, until - time.monotonic()))
        except Exception as exc:
            log.error("Reminder processing failed (%s)", type(exc).__name__)
            time.sleep(5)


if __name__ == "__main__":
    main()
