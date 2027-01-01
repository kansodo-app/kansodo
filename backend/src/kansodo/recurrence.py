from calendar import monthrange
from collections.abc import Iterator
from datetime import date, timedelta

from kansodo.schemas import Recurrence


def next_date(
    rule: Recurrence, scheduled: date, anchor_day: int, today: date, *, skip=False
) -> date | None:
    if rule.remaining == 1:
        return None
    if rule.mode == "completion":
        scheduled = max(scheduled, today) if skip else today
        anchor_day = scheduled.day
    # Catch-up always consumes a single scheduled date, even when overdue.
    cutoff = scheduled if rule.overdue == "catch_up" else max(today, scheduled)
    return _next_scheduled_date(rule, scheduled, anchor_day, cutoff)


def next_in_window(
    rule: Recurrence, scheduled: date, anchor_day: int, start: date
) -> tuple[date, Recurrence] | None:
    """Find a fixed successor on or after start, accounting for spent occurrences."""
    if rule.remaining is None:
        # An unlimited series can jump directly to the right calendar cycle.
        cutoff = start - timedelta(days=1) if start > scheduled else scheduled
        following = _next_scheduled_date(rule, scheduled, anchor_day, cutoff)
        return (following, rule) if following else None
    while following := next_date(rule, scheduled, anchor_day, scheduled):
        rule = advance(rule)
        if following >= start:
            return following, rule
        scheduled = following
    return None


def following_dates(
    rule: Recurrence,
    scheduled: date,
    anchor_day: int,
    cutoff: date,
    *,
    window_start: date | None = None,
) -> Iterator[date]:
    """Project successors, optionally spending fixed occurrences before the window."""
    if window_start and scheduled < window_start:
        first = next_in_window(rule, scheduled, anchor_day, window_start)
        if first is None:
            return
        scheduled, rule = first
        yield scheduled
        cutoff = scheduled
    while following := next_date(rule, scheduled, anchor_day, cutoff):
        yield following
        scheduled = cutoff = following
        rule = advance(rule)


def limit_to_calendar(rule: Recurrence, scheduled: date, anchor_day: int) -> Recurrence:
    """Keep fixed counts within the dates the preview can actually generate."""
    if rule.remaining is None or rule.mode != "fixed":
        return rule
    # A final partial cycle may use a later weekday, month or day than the anchor.
    days_per_unit = {"day": 1, "week": 7, "month": 31, "year": 366}
    span = ((rule.remaining - 1) * rule.interval + 1) * days_per_unit[rule.frequency]
    if span <= (date.max - scheduled).days:
        return rule
    count = 1 + sum(1 for _ in following_dates(rule, scheduled, anchor_day, scheduled))
    return rule.model_copy(update={"remaining": count})


def resume_date(
    rule: Recurrence, scheduled: date, due: date, anchor_day: int, on: date
) -> date | None:
    """Keep outstanding work, advancing past the break without spending occurrences."""
    if due >= on:
        return due
    candidate = on if rule.mode == "completion" else scheduled
    if candidate < on:
        return _next_scheduled_date(rule, scheduled, anchor_day, on - timedelta(days=1))
    return None if rule.until and candidate > rule.until else candidate


def _month_dates(rule: Recurrence, year: int, month: int, anchor_day: int):
    last = monthrange(year, month)[1]
    if rule.days_before_end:
        yield date(year, month, last - rule.days_before_end)
    elif pattern := rule.monthly_weekday:
        matches = []
        for day in range(1, last + 1):
            candidate = date(year, month, day)
            weekday = candidate.weekday()
            if (
                pattern.weekday == weekday
                or (pattern.weekday == "weekday" and weekday < 5)
                or (pattern.working_days and weekday in pattern.working_days)
            ):
                matches.append(candidate)
        yield matches[-1 if pattern.position == -1 else pattern.position - 1]
    else:
        # Clamp short months and coalesce dates such as February 30 and 31.
        for day in rule.month_days or [last if rule.last_day else anchor_day]:
            yield date(year, month, min(day, last))
            if day >= last:
                break


def _next_scheduled_date(
    rule: Recurrence, scheduled: date, anchor_day: int, cutoff: date
) -> date | None:
    try:
        candidate = _after(rule, scheduled, anchor_day, cutoff)
    except OverflowError, ValueError:
        # Dates beyond the supported calendar have no successor.
        return None
    return None if rule.until and candidate > rule.until else candidate


def _after(rule: Recurrence, scheduled: date, anchor_day: int, cutoff: date) -> date:
    # Jump straight to the cycle containing the cutoff, even after years away.
    elapsed = (cutoff - scheduled).days
    if rule.frequency == "day":
        return scheduled + timedelta(days=(elapsed // rule.interval + 1) * rule.interval)
    if rule.frequency == "week":
        period = rule.interval * 7
        days = rule.weekdays or [scheduled.weekday()]
        offset = (elapsed + scheduled.weekday()) % period
        return cutoff + timedelta(days=min((day - offset) % period or period for day in days))

    if rule.months:
        year = cutoff.year - (cutoff.year - scheduled.year) % rule.interval
        for cycle in (year, year + rule.interval):
            for month in rule.months:
                candidate = date(cycle, month, min(anchor_day, monthrange(cycle, month)[1]))
                if candidate > cutoff:
                    return candidate

    period = rule.interval * (12 if rule.frequency == "year" else 1)
    start = scheduled.year * 12 + scheduled.month - 1
    elapsed_months = cutoff.year * 12 + cutoff.month - 1 - start
    month = start + elapsed_months // period * period
    for index in (month, month + period):
        year, zero_based = divmod(index, 12)
        for candidate in _month_dates(rule, year, zero_based + 1, anchor_day):
            if candidate > cutoff:
                return candidate
    raise AssertionError("Expected a future month")


def advance(rule: Recurrence) -> Recurrence:
    if rule.remaining is None:
        return rule
    return rule.model_copy(update={"remaining": rule.remaining - 1})
