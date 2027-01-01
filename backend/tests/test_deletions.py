import json
from datetime import timedelta
from threading import Event
from unittest.mock import Mock
from uuid import UUID, uuid4

import httpx2
import pytest
from api_helpers import create_token, request_deletion
from kansodo import deletion_worker, deletions
from kansodo.db.accounts import blocked
from kansodo.db.models import AccountDeletion, DeletedAccount, Task, utc_now
from kansodo.deletion_provider import RemovalEvent
from kansodo.deletion_worker import alerts, ingest
from sqlalchemy import select
from sqlalchemy.exc import OperationalError


def make_due(factory, operation):
    with factory.begin() as session:
        job = session.get(AccountDeletion, operation)
        job.next_attempt_at = utc_now() - timedelta(seconds=1)


def test_lost_approval_and_completion_responses_recover_without_password(
    app, client, headers, deletion_transport, owner_id, caplog
):
    factory = app.state.session_factory
    upstream = deletion_transport(
        httpx2.ReadTimeout("private"), "approved", httpx2.ReadTimeout("private"), "absent"
    )
    provider = app.state.account_service.deletion_provider()
    response = request_deletion(client, headers)
    assert response.status_code == 503
    op = UUID(response.json()["reference"])
    assert not deletions.process_one(factory, provider)  # wait for authorization deadline
    make_due(factory, op)
    assert deletions.process_one(factory, provider)
    assert deletions.process_one(factory, provider)
    with factory() as session:
        job = session.get(AccountDeletion, op)
        assert job.state == "authorized" and job.last_error_code == "unavailable"
        assert job.attempts == 2 and not job.lease_id and job.next_attempt_at > utc_now()
        assert blocked(session, owner_id)
    make_due(factory, op)
    assert deletions.process_one(factory, provider)
    with factory() as session:
        assert deletions.finished(session, owner_id)
    assert "private" not in caplog.text
    assert [call.args[0].url.path.split("/")[-1] for call in upstream.call_args_list] == [
        "authorize",
        "close",
        "complete",
        "complete",
    ]
    for request in upstream.call_args_list[1:]:
        assert b"private" not in request.args[0].content
        assert "Authorization" not in request.args[0].headers


def test_crash_before_authorization_and_stale_claim(app, owner_id, deletion_transport):
    factory = app.state.session_factory
    with factory.begin() as session:
        session.add(AccountDeletion(owner_id=owner_id, source="self_service", state="authorizing"))
    stale = deletions.claim_one(factory)
    assert not deletions.claim_one(factory)
    with factory.begin() as session:
        session.get(AccountDeletion, stale.operation).lease_until = utc_now() - timedelta(seconds=1)
    current = deletions.claim_one(factory)
    deletions.apply_result(factory, stale, "closed")
    with factory() as session:
        assert session.get(AccountDeletion, stale.operation).lease_id == current.lease
    deletions.apply_result(factory, current, "unavailable")
    make_due(factory, stale.operation)
    deletion_transport("closed", "closed")
    assert deletions.process_one(factory, app.state.account_service.deletion_provider())
    with factory.begin() as session:
        assert not blocked(session, owner_id)
        session.add(AccountDeletion(owner_id=owner_id, source="self_service", state="authorizing"))
    deletions.apply_result(factory, stale, "absent")
    with factory() as session:
        assert blocked(session, owner_id)
        assert not session.get(DeletedAccount, owner_id)


def deliver_admin_event(app, capture_requests, event, *, acknowledgment="acknowledged"):
    account = app.state.account_service
    upstream = capture_requests(
        account,
        httpx2.Response(200, json=[event.model_dump(mode="json")]),
        httpx2.Response(200, json={"state": acknowledgment}),
    )
    ingest(app.state.session_factory, account.deletion_provider())
    fetch, ack = [call.args[0] for call in upstream.call_args_list]
    assert fetch.url.path.endswith("/events") and ack.url.path.endswith("/ack")
    assert json.loads(ack.content) == [
        {"operation": str(event.operation), "subject": event.subject}
    ]


def test_overdue_monitor_and_duplicate_admin_event(
    app, owner_id, caplog, deletion_transport, capture_requests
):
    factory = app.state.session_factory
    event = RemovalEvent(
        operation=uuid4(), subject=owner_id, created=utc_now() - timedelta(minutes=16)
    )
    deliver_admin_event(app, capture_requests, event, acknowledgment="pending")
    assert "acknowledgment failed" in caplog.text
    with factory() as session:
        assert blocked(session, owner_id)
    deliver_admin_event(app, capture_requests, event)
    alerts(factory)
    assert f"operation={event.operation} category=verifying_absence" in caplog.text
    assert owner_id not in caplog.text
    with factory() as session:
        assert blocked(session, owner_id)
        assert session.scalars(select(AccountDeletion.operation_id)).all() == [event.operation]
    upstream = deletion_transport("present", "absent")
    worker = app.state.account_service.deletion_provider()
    assert deletions.process_one(factory, worker)
    make_due(factory, event.operation)
    assert deletions.process_one(factory, worker)
    assert [req.args[0].url.path.split("/")[-1] for req in upstream.call_args_list] == [
        "absence",
        "absence",
    ]
    with factory() as session:
        job = session.get(AccountDeletion, event.operation)
        assert job.state == "review"
        assert job.last_error_code == "review_absent"
        assert blocked(session, owner_id)
        assert not session.get(DeletedAccount, owner_id)


@pytest.mark.parametrize("after_commit", [False, True])
def test_failed_cleanup_transaction_rechecked_or_retried(
    app, client, headers, owner_id, after_commit, deletion_transport
):
    from sqlalchemy import event

    factory = app.state.session_factory
    task = client.post("/api/tasks", headers=headers, json={"title": "Purge"}).json()
    deletion_transport("approved", "approved", "absent", "absent")
    provider = app.state.account_service.deletion_provider()
    response = request_deletion(client, headers)
    assert response.status_code == 202
    op = UUID(response.json()["reference"])

    def fail_commit(session):
        if any(isinstance(row, AccountDeletion) for row in session.deleted):
            if not after_commit:
                raise OperationalError("unavailable", {}, OSError())
            event.listen(session, "after_commit", fail_after, once=True)

    def fail_after(session):
        raise OperationalError("connection lost", {}, OSError())

    event.listen(factory, "before_commit", fail_commit)
    try:
        assert deletions.process_one(factory, provider)
    finally:
        event.remove(factory, "before_commit", fail_commit)
    if not after_commit:
        with factory() as session:
            assert session.get(Task, UUID(task["id"]))
            assert session.get(AccountDeletion, op).last_error_code == "database"
            assert blocked(session, owner_id)
        make_due(factory, op)
        assert deletions.process_one(factory, provider)
    with factory() as session:
        assert deletions.finished(session, owner_id)
        assert not session.get(Task, UUID(task["id"]))


def test_first_commit_lost_response_is_verified_before_approval(
    app, client, headers, deletion_transport, monkeypatch
):
    session_class = app.state.session_factory.class_
    commit = session_class.commit

    def lose_first_ack(session):
        first = any(isinstance(job, AccountDeletion) for job in session.new)
        commit(session)
        if first:
            raise OperationalError("connection lost", {}, OSError())

    monkeypatch.setattr(session_class, "commit", lose_first_ack)
    upstream = deletion_transport("approved", "approved")
    assert request_deletion(client, headers).status_code == 202
    assert upstream.call_count == 2


def test_conflicting_approval_never_unlocks_or_deletes(
    app, client, headers, deletion_transport, owner_id
):
    deletion_transport("rejected", "approved")
    response = request_deletion(client, headers)
    assert response.status_code == 503
    with app.state.session_factory() as session:
        job = session.get(AccountDeletion, UUID(response.json()["reference"]))
        assert job.state == "review"
        assert blocked(session, owner_id)


@pytest.mark.parametrize("mismatch", ["operation", "subject"])
def test_mismatched_absence_confirmation_never_purges_local_data(
    app, owner_id, seed_tasks, capture_requests, mismatch
):
    factory = app.state.session_factory
    [task] = seed_tasks(1)
    operation = uuid4()
    with factory.begin() as session:
        session.add(
            AccountDeletion(
                operation_id=operation, owner_id=owner_id, source="self_service", state="authorized"
            )
        )
    identity = {"operation": str(operation), "subject": owner_id}
    account = app.state.account_service
    upstream = capture_requests(
        account,
        httpx2.Response(200, json={**identity, "state": "completed"}),
        httpx2.Response(200, json={**identity, mismatch: str(uuid4()), "state": "absent"}),
    )
    assert deletions.process_one(factory, account.deletion_provider())
    requests = [call.args[0] for call in upstream.call_args_list]
    assert [r.url.path.split("/")[-1] for r in requests] == ["complete", "status"]
    assert all(json.loads(r.content) == identity for r in requests)
    with factory() as session:
        assert session.get(AccountDeletion, operation).state == "review"
        assert blocked(session, owner_id)
        assert session.get(Task, UUID(task)).owner_id == owner_id
        assert session.get(DeletedAccount, owner_id) is None


def test_admin_removal_supersedes_an_unconfirmed_deletion(
    app, client, headers, owner_id, deletion_transport, seed_tasks, capture_requests
):
    factory = app.state.session_factory
    [task] = seed_tasks(1)
    deletion_transport(httpx2.ReadTimeout("lost response"))
    pending = request_deletion(client, headers)
    assert pending.status_code == 503
    original = UUID(pending.json()["reference"])
    make_due(factory, original)
    claim = deletions.claim_one(factory)

    event = RemovalEvent(operation=uuid4(), subject=owner_id, created=utc_now())
    deliver_admin_event(app, capture_requests, event)

    # A late close from the old worker must not release the administrator's block.
    deletions.apply_result(factory, claim, "closed")
    with factory() as session:
        assert session.get(AccountDeletion, original) is None
        assert session.get(AccountDeletion, event.operation).state == "verifying_absence"
        assert session.get(Task, UUID(task))
    assert client.get("/api/tasks", headers=headers).status_code == 401
    deletion_transport("absent")
    assert deletions.process_one(factory, app.state.account_service.deletion_provider())
    with factory() as session:
        assert deletions.finished(session, owner_id)
        assert session.get(Task, UUID(task)) is None


@pytest.mark.parametrize("pat", [False, True])
def test_writer_waiting_on_owner_lock_rechecks_after_block_commits(
    app, client, headers, owner_id, pat
):
    from concurrent.futures import ThreadPoolExecutor

    from kansodo.db.accounts import lock_owner
    from kansodo.db.models import PersonalToken
    from sqlalchemy import event

    factory = app.state.session_factory
    entered = Event()
    if pat:
        headers, _ = create_token(client, headers)

    def before_lock(_conn, _cursor, statement, *_args):
        if "pg_advisory_xact_lock" in statement:
            entered.set()

    with ThreadPoolExecutor(max_workers=1) as pool:
        with factory.begin() as blocker:
            lock_owner(blocker, owner_id)
            engine = blocker.get_bind()
            event.listen(engine, "before_cursor_execute", before_lock)
            try:
                if pat:
                    waiting = pool.submit(client.get, "/api/v1/tasks", headers=headers)
                else:
                    waiting = pool.submit(
                        client.post,
                        "/api/tasks",
                        headers=headers,
                        json={"title": "Should not be created"},
                    )
                assert entered.wait(timeout=3)
                blocker.add(
                    AccountDeletion(owner_id=owner_id, source="self_service", state="authorizing")
                )
            finally:
                event.remove(engine, "before_cursor_execute", before_lock)
        assert waiting.result().status_code == 401
    with factory() as session:
        assert session.scalar(select(Task)) is None
        if pat:
            assert session.scalar(select(PersonalToken)).last_used_at is None


def test_inconsistent_marker_allows_only_status_checks(app, owner_id, deletion_transport):
    factory = app.state.session_factory
    operation = uuid4()
    with factory.begin() as session:
        session.add(DeletedAccount(owner_id=owner_id))
        session.add(
            AccountDeletion(
                operation_id=operation, owner_id=owner_id, source="self_service", state="authorized"
            )
        )
    upstream = deletion_transport("absent")
    assert deletions.process_one(factory, app.state.account_service.deletion_provider())
    upstream.assert_called_once()
    assert upstream.call_args.args[0].url.path.endswith("/status")
    with factory() as session:
        assert session.get(AccountDeletion, operation).state == "review"
        assert session.get(DeletedAccount, owner_id)


def test_ingest_acknowledges_only_committed_blocks(app, monkeypatch):
    factory = app.state.session_factory
    provider = Mock()
    events = [
        RemovalEvent(operation=uuid4(), subject=str(uuid4()), created=utc_now()) for _ in range(3)
    ]
    provider.events.return_value = events

    def record(session, event):
        deletions.record_event(session, event)
        if event == events[1]:
            raise OperationalError("rollback", {}, OSError())

    monkeypatch.setattr(deletion_worker, "record_event", record)
    ingest(factory, provider)
    provider.acknowledge.assert_called_once_with([events[0], events[2]])
    with factory() as session:
        assert [blocked(session, event.subject) for event in events] == [True, False, True]


def test_overdue_checks_continue_while_ingestion_is_blocked(monkeypatch):
    fetching = Event()
    checked = Event()

    def scan(factory):
        if scans.call_count == 1:
            raise RuntimeError("database unavailable")
        if fetching.is_set():
            checked.set()

    def stalled_fetch(*args):
        fetching.set()
        checked.wait(3)
        raise KeyboardInterrupt

    scans = Mock(side_effect=scan)
    monkeypatch.setattr(deletion_worker, "ALERT_INTERVAL_SECONDS", 0.01)
    monkeypatch.setattr(deletion_worker, "alerts", scans)
    monkeypatch.setattr(deletion_worker, "ingest", stalled_fetch)
    with pytest.raises(KeyboardInterrupt):
        deletion_worker.monitor(Mock(), Mock())
    assert checked.is_set()
