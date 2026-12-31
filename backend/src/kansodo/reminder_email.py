import smtplib
import ssl
from contextlib import nullcontext, suppress
from email.message import EmailMessage
from html import escape
from http.cookiejar import CookieJar
from zoneinfo import ZoneInfo

import httpx2

from kansodo.account_service import NoCookies
from kansodo.reminders import local_instant

# Light theme from taskList.css and workspaces.css (text, background, optional dot).
PRIORITY_COLORS = {
    "high": ("#91603e", "#f9efe7"),
    "medium": ("#7a691f", "#f8f5e5"),
    "low": ("#526f3f", "#edf2e8"),
}
TAG_COLORS = {
    "sage": ("#41583b", "#e5ecdf", "#4b6547"),
    "terracotta": ("#8a4836", "#f4e2d9", "#bd806b"),
    "sand": ("#77602e", "#f4eedc", "#dacc9e"),
    "lavender": ("#6a5685", "#ece6f4", "#b7a3d0"),
    "slate": ("#4b606b", "#e4ebee", "#7e939d"),
    "ocean": ("#365b70", "#e0eaf0", "#4a7183"),
    "rose": ("#82485e", "#f5e5eb", "#d7a1ae"),
    "peach": ("#875337", "#f8ebdf", "#e4ba98"),
    "mint": ("#3c6752", "#e4f0e9", "#a5c5b4"),
    "plum": ("#704975", "#eee4ef", "#86608d"),
    "marigold": ("#80540e", "#fbefd0", "#e4ab42"),
    "teal": ("#205f5a", "#dbefec", "#287973"),
    "indigo": ("#424c85", "#e5e8f7", "#545e9c"),
}


def _badge(label, color, background, dot=None, *, priority=False):
    layout = (
        "margin: -4px 0 0 4px; vertical-align: middle; min-width: 80px; text-align: center;"
        if priority
        else "margin: 0 7px 6px 0;"
    )
    return (
        f'<span style="display: inline-block; box-sizing: border-box; {layout} '
        "padding: 4px 7px; border-radius: 4px; max-width: 100%; "
        f"font-family: 'DM Sans', Arial, sans-serif; font-size: 12px; font-weight: 500; "
        f'line-height: 1; color: {color}; background-color: {background};">'
        f'<span style="display: inline-block; width: 4px; height: 4px; margin-right: 5px; '
        f'vertical-align: middle; border-radius: 50%; background-color: {dot or color};"></span>'
        f"{escape(label)}</span>"
    )


def recipient_client():
    return httpx2.Client(timeout=3, trust_env=False, cookies=CookieJar(policy=NoCookies()))


def verified_address(http, settings, owner):
    response = http.post(
        f"{settings.account_realm_url}/kansodo-account/reminder-recipient",
        headers={"Authorization": f"Bearer {settings.reminder_client_secret.get_secret_value()}"},
        json={"owner": owner},
    )
    if response.status_code == 204:
        return None
    response.raise_for_status()
    data = response.json()
    if not isinstance(data, dict) or not isinstance(data.get("email"), str) or not data["email"]:
        raise ValueError("Invalid recipient response")
    return data["email"]


def message(settings, recipient, task, workspace, prefs, job, now, tags=()):
    day = task.due_date
    date_text = {
        "YYYY-MM-DD": day.isoformat(),
        "DD/MM/YYYY": day.strftime("%d/%m/%Y"),
        "MM/DD/YYYY": day.strftime("%m/%d/%Y"),
        "MMM D, YYYY": f"{day:%b} {day.day}, {day.year}",
    }[prefs.date_format]
    zone = ZoneInfo(prefs.timezone)
    local_day = now.astimezone(zone).date()
    due = f"Due {date_text}"
    subject = due
    if task.due_time:
        deadline = local_instant(day, task.due_time, zone).astimezone(zone)
        clock = (
            deadline.strftime("%I:%M %p").lstrip("0")
            if prefs.time_format == "12h"
            else deadline.strftime("%H:%M")
        )
        due += f" at {clock} {deadline.tzname()}"
        subject = due
        if day == local_day:
            subject = f"Due today at {clock}"
            # Only show a relative subject during the intended minute.
            if (
                job.scheduled_at == job.original_at
                and (now - job.original_at).total_seconds() < 60
                and task.reminder > 0
            ):
                minutes = task.reminder
                unit = "hour" if minutes % 60 == 0 else "minute"
                count = minutes // 60 if unit == "hour" else minutes
                subject = f"Due in {count} {unit}{'s' if count != 1 else ''}"
    title = " ".join(task.title.splitlines())
    link = f"{settings.app_url}/?task={task.id}"
    later = f"{link}&snooze={job.receipt}"
    complete = f"{link}&complete={job.id}"
    manage = f"{settings.app_url}/account?section=reminders"
    msg = EmailMessage()
    msg["From"] = f"Kansodo <{settings.smtp_from}>"
    msg["To"] = recipient
    msg["Subject"] = f"{subject} · {title}"
    msg["Message-ID"] = f"<{job.receipt}@{settings.smtp_from.rsplit('@', 1)[1]}>"
    intro = f"{workspace} · {due}" if prefs.email_workspace else due
    details = [intro]
    heading = escape(title)
    if prefs.email_priority:
        priority = task.priority.capitalize()
        details.append(f"{priority} priority")
        heading += "&nbsp;" + _badge(priority, *PRIORITY_COLORS[task.priority], priority=True)
    extra = ""
    if prefs.email_description and task.description:
        details.append("Description:\n" + task.description)
        description = "<br>".join(escape(line) for line in task.description.splitlines())
        extra = (
            '<p style="margin: 0 0 18px; overflow-wrap: anywhere;">'
            f"<strong>Description</strong><br>{description}</p>"
        )
    if prefs.email_tags and tags:
        details.append("Tags: " + ", ".join(name for name, _ in tags))
        labels = "".join(
            _badge(name, *TAG_COLORS.get(color, TAG_COLORS["sage"])) for name, color in tags
        )
        extra += (
            '<div style="margin: 0 0 20px; overflow-wrap: anywhere;"><strong>Tags</strong>'
            f'<div style="margin-top: 5px; line-height: 1;">{labels}</div></div>'
        )
    plain = "\n".join(details)
    msg.set_content(
        f"{title}\n\n{plain}\n\nOpen task:\n{link}\n\nSnooze:\n{later}\n\n"
        f"Complete task:\n{complete}\n\n"
        f"Manage email reminders:\n{manage}"
    )
    secondary = (
        "display: inline-block; margin: 0 8px 8px 0; padding: 11px 18px; "
        "border: 1px solid #4b6547; border-radius: 7px; background-color: #ffffff; "
        "color: #4b6547; font-weight: bold; text-decoration: none;"
    )
    # Match the Keycloak kansodo-layout.ftl message and button macros.
    msg.add_alternative(
        f"""<!doctype html>
<html lang="en">
<head><meta name="viewport" content="width=device-width">
<style>@media (max-width: 480px) {{ h1 {{ line-height: 1.23; text-wrap: balance; }} }}</style>
</head>
<body style="overflow-wrap: anywhere;">
    <div style="max-width: 520px; margin: 0 auto; padding: 24px; font-family: Arial, sans-serif; font-size: 16px; line-height: 1.6; color: #30382f;">
        <h1 style="margin: 0 0 20px; font-family: Georgia, serif; font-size: 30px; font-weight: normal; color: #3c4e32;">{heading}</h1>
        <p style="margin: 0 0 24px;">{escape(intro)}</p>
        {extra}
        <p style="margin: 0 0 16px;">
            <span style="display: inline-block; margin: 0 8px 8px 0;"><a href="{escape(link)}" style="display: inline-block; padding: 12px 24px; border-radius: 7px; background-color: #4b6547; color: #ffffff; font-weight: bold; text-decoration: none;">Open task</a></span>
            <a href="{escape(later)}" style="{secondary}">Snooze</a>
            <a href="{escape(complete)}" style="{secondary}">Complete task</a>
        </p>
        <p style="margin: 0;"><a href="{escape(manage)}" style="color: #4b6547;">Manage email reminders</a></p>
    </div>
</body>
</html>""",
        subtype="html",
    )
    return msg


class ReminderSMTP(smtplib.SMTP):
    """Track the server's invitation to transmit the message body."""

    body_started = False

    def getreply(self):
        code, reply = super().getreply()
        if code == 354:
            # smtplib sends the body immediately after this reply to DATA.
            self.body_started = True
        return code, reply


def deliver(settings, task, workspace, prefs, job, now, tags=(), *, http=None):
    """Distinguish explicit refusals from a lost connection after DATA."""
    with recipient_client() if http is None else nullcontext(http) as client:
        address = verified_address(client, settings, task.owner_id)
    if not address:
        return "suppressed"
    msg = message(settings, address, task, workspace, prefs, job, now, tags)
    smtp = ReminderSMTP(settings.smtp_host, settings.smtp_port, timeout=4)
    try:
        if settings.smtp_starttls:
            smtp.starttls(context=ssl.create_default_context())
        if settings.smtp_user:
            smtp.login(settings.smtp_user, settings.smtp_password.get_secret_value())
        try:
            smtp.send_message(msg, from_addr=settings.smtp_from, to_addrs=[address])
        except smtplib.SMTPRecipientsRefused as exc:
            return "retry" if exc.recipients[address][0] < 500 else "failed"
        except smtplib.SMTPResponseException as exc:
            return "retry" if exc.smtp_code < 500 else "failed"
        except OSError:
            return "unknown" if smtp.body_started else "retry"
        return "sent"
    finally:
        # A socket cleanup error must not turn an accepted message into a retry.
        with suppress(OSError):
            smtp.close()
