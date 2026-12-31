"""Run recovery and the independent administrative event/alert monitor as separate services."""

import argparse
import logging
import time
from threading import Event, Thread

import httpx2
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from kansodo.config import Settings
from kansodo.db.engine import make_engine
from kansodo.db.models import AccountDeletion, utc_now
from kansodo.deletion_provider import DeletionProvider, Unconfirmed
from kansodo.deletions import OVERDUE, process_one, record_event

log = logging.getLogger(__name__)
ALERT_INTERVAL_SECONDS = 30


def alerts(factory):
    with factory() as session:
        for job in session.scalars(
            select(AccountDeletion).where(AccountDeletion.created_at <= utc_now() - OVERDUE)
        ):
            log.error(
                "Overdue deletion operation=%s category=%s",
                job.operation_id,
                job.last_error_code or job.state,
            )


def ingest(factory, provider):
    committed = []
    for event in provider.events():
        if utc_now() - event.created >= OVERDUE:
            log.error("Overdue deletion operation=%s category=event_lag", event.operation)
        try:
            with factory.begin() as session:
                record_event(session, event)
            committed.append(event)
        except Exception:
            log.error("Deletion event delivery failed operation=%s", event.operation)
    # A crash or failed acknowledgment replays only unacknowledged events.
    if committed:
        try:
            provider.acknowledge(committed)
        except Unconfirmed:
            log.error("Deletion event acknowledgment failed count=%d", len(committed))


def watch_overdue(factory, stop: Event):
    while not stop.is_set():
        try:
            alerts(factory)
        except Exception as exc:
            log.error("Deletion alert check failed (%s)", type(exc).__name__)
        stop.wait(ALERT_INTERVAL_SECONDS)


def monitor(factory, provider):
    # Event delivery can block on Keycloak or individual account locks.
    # The alert thread uses its own database sessions and no provider client.
    stop = Event()
    watcher = Thread(target=watch_overdue, args=(factory, stop), daemon=True)
    watcher.start()
    try:
        while True:
            try:
                ingest(factory, provider)
            except Exception as exc:
                log.error("Deletion monitor unavailable (%s)", type(exc).__name__)
            time.sleep(3)
    finally:
        stop.set()
        watcher.join()


def recover(engine, factory, provider):
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as listener:
        listener.exec_driver_sql("LISTEN account_deletions")
        while True:
            if not process_one(factory, provider):
                # Notifications carry no data. Poll even on lost notifications or restarts.
                for _ in listener.connection.driver_connection.notifies(timeout=2, stop_after=1):
                    pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--monitor", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.WARNING)
    settings = Settings()
    secret = settings.deletion_monitor_secret if args.monitor else settings.deletion_worker_secret
    engine = make_engine(settings.database_url)
    factory = sessionmaker(engine)
    try:
        with httpx2.Client(trust_env=False, follow_redirects=False) as client:
            provider = DeletionProvider(settings, client, secret)
            if args.monitor:
                return monitor(factory, provider)
            while True:
                try:
                    recover(engine, factory, provider)
                except Exception as exc:
                    log.error("Deletion worker unavailable (%s)", type(exc).__name__)
                    time.sleep(5)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
