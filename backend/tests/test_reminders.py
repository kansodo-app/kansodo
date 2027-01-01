import re
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx2
import pytest
from api_helpers import create_token, request_deletion
from kansodo.config import Settings
from kansodo.db.models import ReminderDelivery, Task
from kansodo.reminder_email import deliver
from kansodo.reminder_worker import advance_series, dispatch_one
from kansodo.reminders import reminder_at
from pydantic import SecretStr
from sqlalchemy import select

DAY = "2098-01-14"
WHEN = datetime(2098, 1, 14, 9, 45, tzinfo=UTC)
ALL_DAY = {"days_before": 1, "time": "09:00"}
PREFS = "/api/account/preferences"


def create(client, headers, **overrides):
    r = client.post(
        "/api/tasks",
        headers=headers,
        json={
            "title": "Invoices <urgent>",
            "due_date": DAY,
            "due_time": "10:00",
            "reminder": 15,
            **overrides,
        },
    )
    r.raise_for_status()
    return r.json()


def pending(app):
    with app.state.session_factory() as s:
        return list(
            s.scalars(
                select(ReminderDelivery)
                .where(ReminderDelivery.status == "pending")
                .order_by(ReminderDelivery.scheduled_at)
            )
        )


def test_defaults_clear_timezone_and_pause(app, client, headers):
    client.patch(
        PREFS,
        headers=headers,
        json={"default_timed_reminder": 0, "default_all_day_reminder": ALL_DAY},
    ).raise_for_status()
    for value in (None, "10:00"):
        client.post(
            "/api/tasks",
            headers=headers,
            json={"title": "Default", "due_date": DAY, "due_time": value},
        ).raise_for_status()
    task = create(client, headers, reminder=None)
    assert [j.scheduled_at for j in pending(app)] == [
        WHEN.replace(day=13, hour=9, minute=0),
        WHEN.replace(hour=10, minute=0),
    ]
    path = "/api/tasks/" + task["id"]
    client.patch(path, headers=headers, json={"reminder": 15}).raise_for_status()
    client.patch(path, headers=headers, json={"title": "Edited"}).raise_for_status()
    assert len(pending(app)) == 3
    client.patch(PREFS, headers=headers, json={"email_reminders": False}).raise_for_status()
    assert not pending(app)
    client.patch(
        PREFS,
        headers=headers,
        json={
            "email_reminders": True,
            "timezone": "America/New_York",
            "default_timed_reminder": None,
        },
    ).raise_for_status()
    assert pending(app)[1].scheduled_at == WHEN + timedelta(hours=5)
    assert client.get(path, headers=headers).json()["reminder"] == 15
    client.patch(path, headers=headers, json={"due_date": None}).raise_for_status()
    assert client.get(path, headers=headers).json().get("reminder") is None
    assert len(pending(app)) == 2


def test_invalid_reminders_leave_no_task_or_delivery(app, client, headers, subtests):
    for due_time, reminder in [
        ("10:00", -1),
        ("10:00", True),
        ("10:00", 40321),
        ("10:00", "0"),
        ("10:00", ALL_DAY),
        (None, 0),
        (None, {"days_before": 0, "time": "25:10"}),
        (None, {"days_before": 2, "time": "09:00"}),
    ]:
        with subtests.test(due_time=due_time, reminder=reminder):
            response = client.post(
                "/api/tasks",
                headers=headers,
                json={"title": "Test", "due_date": DAY, "due_time": due_time, "reminder": reminder},
            )
            assert response.status_code == 422
    assert client.get("/api/tasks", headers=headers).json()["total"] == 0
    assert not pending(app)


def test_invalid_deadline_edit_preserves_maximum_timed_reminder(app, client, headers):
    task = create(client, headers, reminder=40320)
    path = "/api/tasks/" + task["id"]
    assert client.patch(path, headers=headers, json={"due_time": None}).status_code == 422
    saved = client.get(path, headers=headers).json()
    assert saved["reminder"] == 40320
    assert saved["due_time"] == task["due_time"]
    assert [job.scheduled_at for job in pending(app)] == [
        WHEN.replace(hour=10, minute=0) - timedelta(days=28)
    ]


def test_series_override_skip_undo_completion_and_export(app, client, headers):
    task = create(client, headers, recurrence={"frequency": "day"})
    path = "/api/tasks/" + task["id"]
    client.patch(
        path, headers=headers, json={"reminder": ALL_DAY, "due_time": None}
    ).raise_for_status()
    [saved] = client.get("/api/account/export", headers=headers).json()["tasks"]
    assert saved["reminder"] == ALL_DAY and saved["future_values"]["reminder"] == 15
    token = str(uuid4())
    client.post(
        path + "/skip", headers=headers, params={"scheduled_date": DAY, "undo_id": token}
    ).raise_for_status()
    assert [j.scheduled_at for j in pending(app)] == [WHEN + timedelta(days=1)]
    client.post("/api/tasks/undo/" + token, headers=headers).raise_for_status()
    assert [j.scheduled_at for j in pending(app)] == [WHEN.replace(day=13, hour=9, minute=0)]
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    assert [j.scheduled_at for j in pending(app)] == [WHEN + timedelta(days=1)]
    [item] = client.get("/api/tasks?status=open", headers=headers).json()["items"]
    assert item["reminder"] == 15 and datetime.fromisoformat(
        item["reminder_at"]
    ) == WHEN + timedelta(days=1)


def test_send_retry_snooze_and_cancel(app, client, headers, token, settings):
    task = create(client, headers)
    [job] = pending(app)
    factory = app.state.session_factory
    sender = Mock(side_effect=["retry", "sent"])

    def tick(at):
        return dispatch_one(factory, settings, send=sender, clock=lambda: at)

    assert not tick(WHEN - timedelta(seconds=1))
    assert tick(WHEN)
    assert not tick(WHEN)
    assert tick(WHEN + timedelta(seconds=30))
    assert not tick(WHEN + timedelta(seconds=31))
    assert sender.call_count == 2
    url = f"/api/reminders/{task['id']}/{job.receipt}/snooze"
    assert (
        client.post(url, headers={"Authorization": "Bearer " + token("other")}).status_code == 404
    )
    with patch("kansodo.api.routes.account.utc_now", return_value=WHEN + timedelta(minutes=1)):
        assert client.post(url, headers=headers, params={"minutes": 15}).status_code == 422
        assert client.post(url, headers=headers).status_code == 204
        duplicate = client.post(url, headers=headers)
        assert duplicate.status_code == 404
        assert duplicate.json()["detail"] == (
            "This reminder has already been snoozed or is no longer available."
        )
    [snoozed] = pending(app)
    assert snoozed.scheduled_at == WHEN + timedelta(minutes=11)
    assert snoozed.receipt != job.receipt
    saved = client.get("/api/tasks/" + task["id"], headers=headers).json()
    assert saved["due_date"] == DAY and saved["due_time"] == task["due_time"]
    client.delete("/api/tasks/" + task["id"], headers=headers).raise_for_status()
    assert not pending(app)
    with factory() as session:
        assert session.get(ReminderDelivery, job.id) is None


def test_permanent_delete_removes_only_that_tasks_delivery_history(app, client, headers):
    task = create(client, headers)
    path = "/api/tasks/" + task["id"]
    client.patch(path, headers=headers, json={"due_time": "11:00"}).raise_for_status()
    client.patch(path, headers=headers, json={"reminder": None}).raise_for_status()
    other = create(client, headers)
    client.delete(path, headers=headers).raise_for_status()
    with app.state.session_factory() as session:
        [job] = session.scalars(select(ReminderDelivery))
        assert str(job.task_id) == other["id"]
        assert job.status == "pending"


def test_sent_reminder_survives_completion_undo(app, client, headers, settings):
    task = create(client, headers)
    sender = Mock(return_value="sent")
    assert dispatch_one(app.state.session_factory, settings, send=sender, clock=lambda: WHEN)
    sender.assert_called_once()
    undo = str(uuid4())
    client.patch(
        "/api/tasks/" + task["id"],
        headers=headers,
        json={"completed": True},
        params={"undo_id": undo},
    ).raise_for_status()
    client.post("/api/tasks/undo/" + undo, headers=headers).raise_for_status()
    assert not pending(app)
    assert not dispatch_one(app.state.session_factory, settings, send=sender, clock=lambda: WHEN)
    sender.assert_called_once()


def test_automatic_skip_without_visit(app, client, headers, today):
    with patch(
        "kansodo.reminders.utc_now",
        return_value=datetime.combine(today, datetime.min.time(), UTC) - timedelta(days=1),
    ):
        create(
            client,
            headers,
            due_date=str(today - timedelta(days=1)),
            due_time="23:59",
            reminder=0,
            recurrence={"frequency": "day", "overdue": "auto_skip"},
        )
    advance_series(app.state.session_factory)
    with app.state.session_factory() as session:
        assert session.scalar(select(Task.due_date)) == today


def test_recipient_cutover_and_suppression(app, client, headers, settings):
    settings.reminder_client_secret = SecretStr("test")
    lookup = Mock(
        side_effect=[
            httpx2.Response(200, json={"email": "old@example.test"}),
            httpx2.Response(200, json={"email": "new@example.test"}),
            httpx2.Response(204),
        ]
    )
    factory = app.state.session_factory
    with (
        httpx2.Client(transport=httpx2.MockTransport(lookup)) as http,
        patch("kansodo.reminder_email.ReminderSMTP") as smtp,
    ):
        for expected in ("old@example.test", "new@example.test", None):
            create(client, headers)
            [job] = pending(app)
            smtp.reset_mock()
            assert dispatch_one(
                factory, settings, clock=lambda: WHEN, send=partial(deliver, http=http)
            )
            if expected is None:
                smtp.assert_not_called()
                with factory() as session:
                    assert session.get(ReminderDelivery, job.id).status == "suppressed"
            else:
                send = smtp.return_value.send_message
                send.assert_called_once()
                assert send.call_args.kwargs["to_addrs"] == [expected]
                assert send.call_args.args[0]["To"] == expected


def test_reminder_message_escapes_title_and_excludes_private_notes(
    app, client, headers, settings, create_tag
):
    task = create(client, headers, description="private note", tag_ids=[create_tag("Hidden tag")])
    [job] = pending(app)
    with (
        patch("kansodo.reminder_email.verified_address", return_value="new@example.test"),
        patch("kansodo.reminder_email.ReminderSMTP") as smtp,
    ):
        assert dispatch_one(app.state.session_factory, settings, clock=lambda: WHEN)
    send = smtp.return_value.send_message
    send.assert_called_once()
    mail = send.call_args.args[0]
    assert "Due in 15 minutes" in mail["Subject"]
    html = mail.get_body(("html",)).get_content()
    assert "&lt;urgent&gt;" in html and "private note" not in html
    link = f"{settings.app_url}/?task={task['id']}"
    actions = next(p for p in html.split("</p>") if ">Open task</a>" in p)
    assert f'href="{link}"' in actions
    assert f'href="{link}&amp;snooze={job.receipt}"' in actions
    assert f'href="{link}&amp;complete={job.id}"' in actions
    heading, body = html.split("</h1>")
    assert "&lt;urgent&gt;" in heading and "Medium</span>" in heading
    assert "#7a691f" in heading and "#f8f5e5" in heading
    assert "Personal" in body and "Medium" not in body
    assert "Hidden tag" not in html and "<strong>Tags</strong>" not in html
    assert re.search(r"<a [^>]*display: inline-block[^>]*>Snooze</a>", actions)
    templates = Path(__file__).resolve().parents[2] / "keycloak/themes/kansodo/email/html"
    for template in ("kansodo-layout.ftl", "password-reset.ftl"):
        for style in re.findall(r'style="[^"]+"', (templates / template).read_text()):
            assert style in html
    plain = mail.get_body(("plain",)).get_content()
    assert "Medium priority" in plain and "private note" not in plain and "Hidden tag" not in plain
    for label in ("Open task", "Snooze", "Complete task", "Manage email reminders"):
        assert f"{label}:\n{settings.app_url}/" in plain


@pytest.mark.parametrize(
    "zone, wall_time, expected",
    [
        ("America/New_York", "2027-03-14T02:30", "2027-03-14T07:00Z"),
        ("America/New_York", "2027-11-07T01:30", "2027-11-07T05:30Z"),
        ("Australia/Lord_Howe", "2027-10-03T02:10", "2027-10-02T15:30Z"),
    ],
)
def test_reminders_use_first_valid_minute_after_gap_or_first_fold(zone, wall_time, expected):
    local = datetime.fromisoformat(wall_time)
    assert reminder_at(local.date(), local.time(), 0, ZoneInfo(zone)) == datetime.fromisoformat(
        expected
    )


def test_no_backlog_after_disable_or_temporary_outage(app, client, headers, settings):
    create(client, headers)
    client.patch(PREFS, headers=headers, json={"email_reminders": False}).raise_for_status()
    with patch("kansodo.reminders.utc_now", return_value=WHEN + timedelta(minutes=1)):
        client.patch(PREFS, headers=headers, json={"email_reminders": True}).raise_for_status()
    assert not pending(app)
    create(client, headers, reminder=0)
    sender = Mock(return_value="sent")
    assert dispatch_one(
        app.state.session_factory, settings, send=sender, clock=lambda: WHEN + timedelta(minutes=31)
    )
    sender.assert_not_called()
    assert not pending(app)


def test_worker_claim_and_ambiguous_outcome(app, client, headers, settings):
    create(client, headers)
    factory = app.state.session_factory

    def claim(*args):
        # Another worker cannot dispatch the same reminder while SMTP is in flight.
        assert not dispatch_one(factory, settings, send=claim, clock=lambda: WHEN)
        return "unknown"

    assert dispatch_one(factory, settings, send=claim, clock=lambda: WHEN)
    assert not dispatch_one(
        factory, settings, send=claim, clock=lambda: WHEN + timedelta(minutes=3)
    )
    with factory() as session:
        assert session.scalar(select(ReminderDelivery.status)) == "unknown"


def test_interrupted_delivery_is_not_resent_after_worker_restart(app, client, headers, settings):
    create(client, headers)
    factory = app.state.session_factory
    # Interrupt after the worker has committed its claim but before it records a result.
    sender = Mock(side_effect=SystemExit)
    with pytest.raises(SystemExit):
        dispatch_one(factory, settings, send=sender, clock=lambda: WHEN)
    assert not dispatch_one(
        factory, settings, send=sender, clock=lambda: WHEN + timedelta(minutes=1)
    )
    assert dispatch_one(factory, settings, send=sender, clock=lambda: WHEN + timedelta(minutes=2))
    sender.assert_called_once()
    with factory() as session:
        [job] = session.scalars(select(ReminderDelivery))
        assert job.status == "unknown" and job.next_attempt is None


def test_temporary_failures_stop_retrying_at_end_of_grace_period(app, client, headers, settings):
    create(client, headers)
    factory = app.state.session_factory
    sender = Mock(return_value="retry")
    deadline = WHEN + timedelta(minutes=15)
    assert dispatch_one(
        factory, settings, send=sender, clock=lambda: deadline - timedelta(seconds=30)
    )
    [retry] = pending(app)
    assert retry.next_attempt == deadline
    assert dispatch_one(factory, settings, send=sender, clock=lambda: deadline)
    assert sender.call_count == 2
    with factory() as session:
        job = session.get(ReminderDelivery, retry.id)
        assert job.status == "failed" and job.next_attempt is None


def test_series_pause_resume_and_remove(app, client, headers):
    task = create(client, headers, recurrence={"frequency": "day"})
    path = "/api/tasks/" + task["id"]
    client.post(path + "/pause", headers=headers, json={"scheduled_date": DAY}).raise_for_status()
    assert not pending(app)
    client.post(path + "/resume", headers=headers).raise_for_status()
    assert [j.scheduled_at for j in pending(app)] == [WHEN]
    client.patch(
        path, headers=headers, json={"reminder": None, "scope": "future"}
    ).raise_for_status()
    assert not pending(app)
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    assert not pending(app)


@pytest.mark.parametrize("delay, expected", [(5, True), (901, False)])
def test_auto_skip_at_midnight(app, client, headers, delay, expected):
    from kansodo.api.auth import CurrentUser
    from kansodo.api.dependencies import sync_schedules

    create(
        client,
        headers,
        due_time="00:15",
        recurrence={"frequency": "day", "overdue": "auto_skip"},
    )
    [old] = pending(app)
    midnight = WHEN.replace(day=15, hour=0, minute=0)
    with (
        patch("kansodo.api.dependencies.local_today", return_value=midnight.date()),
        patch("kansodo.reminders.utc_now", return_value=midnight + timedelta(seconds=delay)),
        app.state.session_factory() as session,
    ):
        sync_schedules(session, CurrentUser(old.owner_id, old.owner_id))
    assert [job.scheduled_at for job in pending(app)] == ([midnight] if expected else [])


@pytest.mark.parametrize(
    "replies, outcome, close_error",
    [
        (b"", "retry", False),
        (b"451 temporarily unavailable\r\n", "retry", False),
        (b"354 continue\r\n", "unknown", False),
        (b"354 continue\r\n451 try later\r\n", "retry", False),
        (b"354 continue\r\n550 refused\r\n", "failed", False),
        (b"354 continue\r\n250 accepted\r\n", "sent", False),
        (b"354 continue\r\n250 accepted\r\n", "sent", True),
    ],
)
def test_smtp_delivery_boundary(replies, outcome, close_error):
    from email.message import EmailMessage
    from io import BytesIO

    settings = Settings(_env_file=None, smtp_host="smtp.example.test", smtp_starttls=False)
    sock = Mock()
    if close_error:
        sock.close.side_effect = OSError("socket close failed")
    sock.makefile.return_value = BytesIO(
        b"220 ready\r\n250 hello\r\n250 sender\r\n250 recipient\r\n" + replies
    )
    msg = EmailMessage()
    msg.set_content("test")
    with (
        patch("smtplib.SMTP._get_socket", return_value=sock),
        patch("kansodo.reminder_email.verified_address", return_value="user@example.test"),
        patch("kansodo.reminder_email.message", return_value=msg),
    ):
        assert deliver(settings, Mock(), "workspace", None, None, WHEN) == outcome


def test_reenable_after_midnight_does_not_catch_up_disabled_series(app, client, headers):
    create(
        client,
        headers,
        due_time="00:15",
        recurrence={"frequency": "day", "overdue": "auto_skip"},
    )
    client.patch(PREFS, headers=headers, json={"email_reminders": False}).raise_for_status()
    midnight = WHEN.replace(day=15, hour=0, minute=0)
    with (
        patch("kansodo.api.dependencies.local_today", return_value=midnight.date()),
        patch("kansodo.reminders.utc_now", return_value=midnight + timedelta(seconds=5)),
    ):
        client.patch(PREFS, headers=headers, json={"email_reminders": True}).raise_for_status()
        response = client.get("/api/tasks", headers=headers)
        assert response.json()["items"][0]["due_date"] == str(midnight.date())
    assert not pending(app)


def test_title_change_preserves_pending_delivery_without_queue_reads(
    client, headers, app, capture_sql
):
    task = create(client, headers)
    [original] = pending(app)
    with capture_sql() as statements:
        client.patch(
            "/api/tasks/" + task["id"], headers=headers, json={"title": "Revised"}
        ).raise_for_status()
    assert [j.id for j in pending(app)] == [original.id]
    assert not any("reminder_deliveries" in sql for sql in statements)


def test_busy_account_retries_before_sending(app, client, headers, settings, owner_id):
    from kansodo.api.auth import CurrentUser
    from kansodo.api.dependencies import lock_account
    from sqlalchemy import event

    create(client, headers)
    factory = app.state.session_factory
    send = Mock(return_value="sent")
    with factory.begin() as blocker:
        lock_account(blocker, CurrentUser(owner_id, owner_id))

        def shorten_wait(conn):
            conn.exec_driver_sql("SET LOCAL lock_timeout = '100ms'")

        engine = blocker.get_bind()
        event.listen(engine, "begin", shorten_wait)
        try:
            assert dispatch_one(factory, settings, send=send, clock=lambda: WHEN)
        finally:
            event.remove(engine, "begin", shorten_wait)

    send.assert_not_called()
    [retry] = pending(app)
    assert WHEN < retry.next_attempt <= WHEN + timedelta(minutes=1)
    assert dispatch_one(factory, settings, send=send, clock=lambda: retry.next_attempt)
    send.assert_called_once()


def test_malformed_recipient_result_retries_without_logging_response(
    app, client, headers, settings, caplog
):
    create(client, headers)
    settings.reminder_client_secret = SecretStr("test")
    lookup = httpx2.MockTransport(
        lambda request: httpx2.Response(200, json=["private@example.test"])
    )
    with (
        httpx2.Client(transport=lookup) as http,
        patch("kansodo.reminder_email.ReminderSMTP") as smtp,
    ):
        assert dispatch_one(
            app.state.session_factory,
            settings,
            clock=lambda: WHEN,
            send=partial(deliver, http=http),
        )
        smtp.assert_not_called()
    [job] = pending(app)
    assert job.next_attempt == WHEN + timedelta(seconds=30)
    assert "ValueError" in caplog.text
    assert "private@example.test" not in caplog.text


def test_account_toggle_leaves_completed_receipts_out_of_reconciliation(
    client, headers, app, capture_sql
):
    task = create(client, headers)
    path = "/api/tasks/" + task["id"]
    client.patch(path, headers=headers, json={"completed": True}).raise_for_status()
    with capture_sql() as statements:
        client.patch(PREFS, headers=headers, json={"email_reminders": False}).raise_for_status()
        client.patch(PREFS, headers=headers, json={"email_reminders": True}).raise_for_status()
    assert not any("reminder_deliveries" in sql for sql in statements)
    client.patch(path, headers=headers, json={"completed": False}).raise_for_status()
    assert [job.scheduled_at for job in pending(app)] == [WHEN]


def test_deletion_after_claim_does_not_interrupt_dispatch(
    app, client, headers, settings, deletion_transport
):
    from kansodo.api.dependencies import lock_account

    create(client, headers)
    deletion_transport("approved", "approved", "completed", "absent", run_worker=True)

    def delete_before_lock(session, user):
        request_deletion(client, headers).raise_for_status()
        lock_account(session, user)

    sender = Mock()
    with patch("kansodo.reminder_worker.lock_account", side_effect=delete_before_lock):
        assert dispatch_one(app.state.session_factory, settings, send=sender, clock=lambda: WHEN)
    sender.assert_not_called()
    assert not dispatch_one(app.state.session_factory, settings, send=sender, clock=lambda: WHEN)


def test_rescheduling_a_claimed_reminder_sends_only_the_replacement(app, client, headers, settings):
    from kansodo.api.dependencies import lock_account

    task = create(client, headers)
    factory = app.state.session_factory
    sender = Mock(return_value="sent")

    def reschedule_before_lock(session, user):
        client.patch(
            "/api/tasks/" + task["id"], headers=headers, json={"due_time": "11:00"}
        ).raise_for_status()
        lock_account(session, user)

    with patch("kansodo.reminder_worker.lock_account", side_effect=reschedule_before_lock):
        assert dispatch_one(factory, settings, send=sender, clock=lambda: WHEN)
    sender.assert_not_called()
    [replacement] = pending(app)
    assert replacement.scheduled_at == WHEN + timedelta(hours=1)
    assert dispatch_one(factory, settings, send=sender, clock=lambda: replacement.scheduled_at)
    assert not dispatch_one(factory, settings, send=sender, clock=lambda: replacement.scheduled_at)
    sender.assert_called_once()


def test_undo_preserves_future_snooze_after_original_time(app, client, headers, settings):
    task = create(client, headers)
    [job] = pending(app)
    sender = Mock(return_value="sent")
    assert dispatch_one(app.state.session_factory, settings, send=sender, clock=lambda: WHEN)
    later = WHEN + timedelta(hours=1)
    url = f"/api/reminders/{task['id']}/{job.receipt}/snooze"
    with patch("kansodo.api.routes.account.utc_now", return_value=later):
        client.post(url, headers=headers).raise_for_status()
    [snoozed] = pending(app)

    undo = str(uuid4())
    with patch("kansodo.reminders.utc_now", return_value=later + timedelta(minutes=1)):
        client.patch(
            "/api/tasks/" + task["id"],
            headers=headers,
            json={"completed": True},
            params={"undo_id": undo},
        ).raise_for_status()
        assert not pending(app)
        client.post("/api/tasks/undo/" + undo, headers=headers).raise_for_status()
    [restored] = pending(app)
    assert restored.receipt == snoozed.receipt
    assert restored.next_attempt == later + timedelta(minutes=10)


@pytest.mark.parametrize("minutes", [10, 30, 60])
def test_snooze_duration_and_list_indicator(app, client, headers, settings, minutes):
    task = create(client, headers)
    [job] = pending(app)
    assert dispatch_one(
        app.state.session_factory, settings, send=Mock(return_value="sent"), clock=lambda: WHEN
    )
    path = f"/api/reminders/{task['id']}/{job.receipt}/snooze"
    detail = f"/api/tasks/{task['id']}?snooze_receipt={job.receipt}"
    assert client.get(detail, headers=headers).json()["snooze_available"] is True
    with patch("kansodo.api.routes.account.utc_now", return_value=WHEN):
        assert client.post(path, headers=headers, params={"minutes": minutes}).status_code == 204
        assert client.post(path, headers=headers).status_code == 404
    until = WHEN + timedelta(minutes=minutes)
    with patch("kansodo.api.routes.tasks.utc_now", return_value=WHEN):
        linked = client.get(detail, headers=headers).json()
        assert linked["snooze_available"] is False
        assert linked["snoozed_until"].endswith("Z")
        assert datetime.fromisoformat(linked["snoozed_until"]) == until
        page = client.get("/api/tasks", headers=headers).json()
        [item] = page["items"]
        assert item["snoozed_until"] == linked["snoozed_until"]
        assert datetime.fromisoformat(item["reminder_at"]) == WHEN
        assert item["due_time"] == task["due_time"]
        assert page["refresh_after"] == minutes * 60
    with patch("kansodo.api.routes.tasks.utc_now", return_value=until):
        assert "snoozed_until" not in client.get("/api/tasks", headers=headers).json()["items"][0]


def test_complete_from_email_after_snooze_and_undo(app, client, headers, settings, token):
    task = create(client, headers, recurrence={"frequency": "day"})
    [job] = pending(app)
    url = f"/api/reminders/{task['id']}/{job.id}/complete"
    undo_id = str(uuid4())
    params = {"expected_updated_at": task["updated_at"], "undo_id": undo_id}
    assert client.post(url, headers=headers, params=params).status_code == 404
    assert dispatch_one(
        app.state.session_factory, settings, send=Mock(return_value="sent"), clock=lambda: WHEN
    )
    other = {"Authorization": "Bearer " + token("other")}
    assert client.post(url, headers=other, params=params).status_code == 404
    with patch("kansodo.api.routes.account.utc_now", return_value=WHEN):
        client.post(
            f"/api/reminders/{task['id']}/{job.receipt}/snooze", headers=headers
        ).raise_for_status()
    assert client.post(url, headers=headers, params=params).status_code == 204
    assert client.post(url, headers=headers, params=params).status_code == 409
    [successor] = pending(app)
    assert successor.scheduled_at == WHEN + timedelta(days=1)
    client.post("/api/tasks/undo/" + undo_id, headers=headers).raise_for_status()
    [restored] = pending(app)
    assert restored.scheduled_at == WHEN + timedelta(minutes=10)


def test_previous_email_cannot_complete_or_snooze_next_occurrence(app, client, headers, settings):
    task = create(client, headers, recurrence={"frequency": "day"})
    [job] = pending(app)
    assert dispatch_one(
        app.state.session_factory, settings, send=Mock(return_value="sent"), clock=lambda: WHEN
    )
    path = "/api/tasks/" + task["id"]
    client.post(path + "/skip", headers=headers, params={"scheduled_date": DAY}).raise_for_status()
    current = client.get(path, headers=headers).json()
    result = client.post(
        f"/api/reminders/{task['id']}/{job.id}/complete",
        headers=headers,
        params={"expected_updated_at": current["updated_at"]},
    )
    assert result.status_code == 409
    snooze = client.post(f"/api/reminders/{task['id']}/{job.receipt}/snooze", headers=headers)
    assert snooze.status_code == 409
    assert snooze.json()["detail"] == "This reminder is no longer active."
    assert not current["completed"]
    assert client.get(path, headers=headers).json() == current
    [next_job] = pending(app)
    assert next_job.scheduled_at == WHEN + timedelta(days=1)


def test_reminder_uses_current_privacy_choices_for_both_formats(
    app, client, headers, settings, create_tag
):
    create(
        client,
        headers,
        description="First line\n<private> & more",
        tag_ids=[create_tag("Studio & print", "ocean"), create_tag("Draft", "lavender")],
        priority="high",
    )
    client.patch(
        PREFS,
        headers=headers,
        json={
            "email_workspace": False,
            "email_priority": False,
            "email_tags": True,
            "email_description": True,
        },
    ).raise_for_status()
    with (
        patch("kansodo.reminder_email.verified_address", return_value="new@example.test"),
        patch("kansodo.reminder_email.ReminderSMTP") as smtp,
    ):
        assert dispatch_one(app.state.session_factory, settings, clock=lambda: WHEN)
    mail = smtp.return_value.send_message.call_args.args[0]
    html = mail.get_body(("html",)).get_content()
    plain = mail.get_body(("plain",)).get_content()
    for body in (plain, html):
        assert "Personal" not in body and "High priority" not in body
        assert "Invoices" in body and "Due " in body
    assert "Studio & print, Draft" in plain and "First line\n<private> & more" in plain
    assert "High" not in html and "#f9efe7" not in html
    assert plain.index("Description:") < plain.index("Tags:")
    description, tags = html.split("<strong>Tags</strong>")
    assert "<strong>Description</strong>" in description
    first, second = tags.split("Studio &amp; print")
    assert all(color in first for color in ("#365b70", "#e0eaf0", "#4a7183"))
    assert all(color in second for color in ("#6a5685", "#ece6f4", "#b7a3d0"))
    assert "Draft" in second
    assert "First line<br>&lt;private&gt; &amp; more" in html


def test_pending_deletion_defers_claim_until_rejection(app, client, headers, owner_id, settings):
    from kansodo.db.models import AccountDeletion

    create(client, headers)
    factory = app.state.session_factory
    with factory.begin() as session:
        session.add(AccountDeletion(owner_id=owner_id, source="self_service", state="authorizing"))
    sender = Mock(return_value="sent")
    assert dispatch_one(factory, settings, send=sender, clock=lambda: WHEN)
    sender.assert_not_called()
    [job] = pending(app)
    assert job.next_attempt > WHEN and job.attempts == 0
    with factory.begin() as session:
        session.delete(session.scalar(select(AccountDeletion)))
    assert dispatch_one(factory, settings, send=sender, clock=lambda: job.next_attempt)
    sender.assert_called_once()


def test_undeliverable_reminders_rejected_atomically_on_both_apis(app, client, headers):
    pat, _ = create_token(client, headers, "full")
    for path, auth in [("/api/tasks", headers), ("/api/v1/tasks", pat)]:
        payload = {"title": "Due", "due_date": DAY, "due_time": "10:00"}
        client.patch(
            PREFS, headers=headers, json={"email_reminders": True, "default_timed_reminder": 15}
        ).raise_for_status()
        with patch("kansodo.reminders.utc_now", return_value=WHEN):
            for changes in [
                {},
                {"reminder": 15},
                {"reminder": 30},
                {"due_time": None, "reminder": ALL_DAY},
            ]:
                assert (
                    client.post(path, headers=auth, json={**payload, **changes}).status_code == 422
                )
            assert not pending(app)
            task = client.post(path, headers=auth, json={**payload, "reminder": 0}).json()
            item = path + "/" + task["id"]
            assert client.patch(item, headers=auth, json={"due_time": "09:00"}).status_code == 422
            assert client.get(item, headers=auth).json()["updated_at"] == task["updated_at"]
            assert len(pending(app)) == 1
        client.patch(PREFS, headers=headers, json={"email_reminders": False}).raise_for_status()
        assert client.post(path, headers=auth, json=payload).status_code == 422
        assert client.patch(item, headers=auth, json={"reminder": 30}).status_code == 422
        client.patch(item, headers=auth, json={"priority": "high"}).raise_for_status()
        client.patch(item, headers=auth, json={"reminder": None}).raise_for_status()
        client.post(path, headers=auth, json={**payload, "reminder": None}).raise_for_status()
        assert not pending(app)


def test_blocked_account_stops_deferring_after_grace(app, client, headers, settings, owner_id):
    from kansodo.db.models import AccountDeletion

    create(client, headers)
    factory = app.state.session_factory
    with factory.begin() as session:
        session.add(AccountDeletion(owner_id=owner_id, source="self_service", state="review"))
    send = Mock()
    assert dispatch_one(factory, settings, send=send, clock=lambda: WHEN)
    [retry] = pending(app)
    assert retry.attempts == 0 and retry.next_attempt == WHEN + timedelta(seconds=30)
    assert dispatch_one(factory, settings, send=send, clock=lambda: WHEN + timedelta(minutes=16))
    send.assert_not_called()
    with factory() as session:
        expired = session.get(ReminderDelivery, retry.id)
        assert expired.status == "expired" and expired.next_attempt is None


def test_failed_series_scan_does_not_stop_queued_reminders(app, client, headers, settings, caplog):
    from kansodo.reminder_worker import run_worker

    create(client, headers)
    factory = app.state.session_factory
    send = Mock(return_value="sent")
    with (
        patch("kansodo.reminder_worker.advance_series", side_effect=RuntimeError("private")),
        patch("kansodo.reminder_worker.dispatch_one", partial(dispatch_one, clock=lambda: WHEN)),
        patch("kansodo.reminder_worker.time.sleep", side_effect=SystemExit),
        pytest.raises(SystemExit),
    ):
        run_worker(factory, settings, send)
    send.assert_called_once()
    assert "RuntimeError" in caplog.text and "private" not in caplog.text


def test_dispatch_after_midnight_skips_obsolete_occurrence(app, client, headers, settings):
    create(
        client,
        headers,
        due_time="23:59",
        reminder=0,
        recurrence={"frequency": "day", "overdue": "auto_skip"},
    )
    factory = app.state.session_factory
    send = Mock(return_value="sent")
    midnight = datetime(2098, 1, 15, tzinfo=UTC)
    assert dispatch_one(factory, settings, send=send, clock=lambda: midnight)
    send.assert_not_called()
    with factory() as session:
        assert session.scalar(select(ReminderDelivery.status)) == "cancelled"
