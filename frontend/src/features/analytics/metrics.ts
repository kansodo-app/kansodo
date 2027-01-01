import { analyticsCounters, prioritiesDescending, weekDays } from '../../shared/contracts';
import type {
  Counts,
  Daily,
  Forecast,
  Preferences,
  Snapshot,
  Workspace,
} from '../../shared/contracts';
import { addDays, dateOnly, isoDate, millisecondsPerDay, weekdayIndex } from '../../shared/dates';

export type Period = { start: string; end: string };
export const ranges = {
  month: 'Last 30 days',
  today: 'Today',
  week: 'Last 7 days',
  quarter: 'Last 90 days',
  year: 'This year',
  all: 'All time',
  custom: 'Custom range',
};
export type Range = keyof typeof ranges;
export type Group<T = Snapshot> = { label: string; tasks: T[] };

export function span(first: string, last: string) {
  return Math.round((dateOnly(last).getTime() - dateOnly(first).getTime()) / millisecondsPerDay);
}
export function periodFor(range: Range, today: string, days: Daily[], custom: Period): Period {
  if (range === 'custom') return custom;
  if (range === 'all') return { start: days[0]?.day || today, end: today };
  if (range === 'year') return { start: today.slice(0, 4) + '-01-01', end: today };
  const length = { today: 1, week: 7, month: 30, quarter: 90 }[range];
  return { start: addDays(today, 1 - length), end: today };
}
export function previous({ start, end }: Period) {
  return { start: addDays(start, -span(start, end) - 1), end: addDays(start, -1) };
}
export function weekStart(today: string, first: Preferences['week_starts_on']) {
  return addDays(today, -weekdayIndex(today, weekDays.indexOf(first)));
}
export function inPeriod(day: string, { start, end }: Period) {
  return day >= start && day <= end;
}
export function totals(days: Daily[], period: Period) {
  const counts: Counts = {
    created: 0,
    completed: 0,
    dated: 0,
    on_time: 0,
    seconds: 0,
  };
  for (const row of days) {
    if (!inPeriod(row.day, period)) continue;
    for (const key of analyticsCounters) counts[key] += Number(row[key]);
  }
  return {
    ...counts,
    rate: counts.dated ? (100 * counts.on_time) / counts.dated : null,
    hours: counts.completed ? counts.seconds / 3600 / counts.completed : null,
    average: counts.completed / (span(period.start, period.end) + 1),
  };
}

export function productivity(days: Daily[], period: Period, first: Preferences['week_starts_on']) {
  const firstDay = weekDays.indexOf(first);
  const weekdays = Array.from({ length: 7 }, (_, i) => ({
    name: weekDays[(firstDay + i) % 7],
    count: 0,
  }));
  let streak = 0,
    best = 0,
    last = '';
  for (const d of days) {
    if (!inPeriod(d.day, period) || !d.completed) continue;
    weekdays[weekdayIndex(d.day, firstDay)].count += d.completed;
    streak = last && addDays(last, 1) === d.day ? streak + 1 : 1;
    best = Math.max(best, streak);
    last = d.day;
  }
  return {
    weekdays,
    best,
    streak: last === period.end ? streak : 0,
  };
}

export function workload(
  tasks: Snapshot[],
  today: string,
  first: Preferences['week_starts_on'],
  workspaces: Workspace[],
  forecast: Forecast[] = [],
  now = Date.now(),
) {
  const open = tasks.filter((t) => !t.completed);
  const active = open.filter((t) => !t.paused);
  const paused = open.filter((t) => t.paused);
  const pastDue = (task: Snapshot) =>
    task.due_at ? Date.parse(task.due_at) <= now : !!task.due_date && task.due_date < today;
  const overdue = active.filter(pastDue);
  const daysLate = (task: Snapshot) =>
    task.due_at
      ? (now - Date.parse(task.due_at)) / millisecondsPerDay
      : span(task.due_date!, today);
  const tomorrow = addDays(today, 1);
  const next = addDays(weekStart(today, first), 7);
  const after = addDays(next, 7);
  const between = (start: string, end: string) =>
    active.filter((t) => t.due_date && t.due_date >= start && t.due_date < end);
  const deadlines: Group[] = [
    { label: 'Overdue', tasks: overdue },
    { label: 'Due later today', tasks: between(today, tomorrow).filter((task) => !pastDue(task)) },
    { label: 'Rest of this week', tasks: between(tomorrow, next) },
    { label: 'Next week', tasks: between(next, after) },
    { label: 'Later', tasks: active.filter((t) => t.due_date && t.due_date >= after) },
    { label: 'No due date', tasks: active.filter((t) => !t.due_date) },
  ];
  // Local ISO dates sort chronologically. Compute each boundary once per report.
  const cutoffs = [today, addDays(today, -7), addDays(today, -30), addDays(today, -90)];
  const ages = cutoffs.map((latest, i) => ({
    label: ['Under 7 days', '7–29 days', '30–89 days', '90+ days'][i],
    tasks: open.filter((t) => t.created <= latest && t.created > (cutoffs[i + 1] ?? '')),
  }));
  const byWorkspace = workspaces.map((w) => ({
    label: w.name,
    tasks: tasks.filter((t) => t.workspace_id === w.id),
  }));
  const prioritiesFor = (items: Snapshot[]) =>
    prioritiesDescending.map((label) => ({
      label,
      tasks: items.filter((task) => task.priority === label),
    }));
  const scheduled = [...active, ...forecast];
  const schedule = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(today, i);
    return { label: day, tasks: scheduled.filter((task) => task.due_date === day) };
  });
  return {
    open,
    active,
    paused,
    overdue,
    deadlines,
    ages,
    byWorkspace,
    schedule,
    priorities: prioritiesFor(tasks),
    latePriorities: prioritiesFor(overdue),
    completed: tasks.filter((t) => t.completed),
    lateDays: overdue.length
      ? overdue.reduce((sum, t) => sum + daysLate(t), 0) / overdue.length
      : 0,
    thisWeek: between(today, next),
  };
}

export function chartInterval(range: Range, period: Period) {
  const length = span(period.start, period.end) + 1;
  if (range === 'year') return 'monthly';
  if (range !== 'all') {
    if (length === 1) return 'hourly';
    if (length <= 31) return 'daily';
    if (length <= 180) return 'weekly';
  }
  if (length <= 731) return 'monthly';
  if (length <= 3653) return 'quarterly';
  return 'yearly';
}
export type Interval = ReturnType<typeof chartInterval>;

export function chartBuckets(
  days: Daily[],
  period: Period,
  first: Preferences['week_starts_on'],
  interval: Exclude<Interval, 'hourly'>,
) {
  function nextBoundary(start: string) {
    if (interval === 'daily') return addDays(start, 1);
    if (interval === 'weekly') return addDays(weekStart(start, first), 7);
    const months = { monthly: 1, quarterly: 3, yearly: 12 }[interval];
    const date = dateOnly(start);
    date.setUTCMonth((Math.floor(date.getUTCMonth() / months) + 1) * months, 1);
    return isoDate(date);
  }
  const buckets = [];
  let start = period.start;
  // The API orders daily totals by local date, so each row is visited only once.
  let index = 0;
  while (index < days.length && days[index].day < start) index++;
  while (start <= period.end) {
    const next = nextBoundary(start);
    const end = next > period.end ? period.end : addDays(next, -1);
    let created = 0;
    let completed = 0;
    while (index < days.length && days[index].day <= end) {
      created += days[index].created;
      completed += days[index].completed;
      index++;
    }
    buckets.push({ start, end, created, completed });
    start = next;
  }
  return buckets;
}
