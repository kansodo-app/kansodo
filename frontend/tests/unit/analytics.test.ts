// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  chartBuckets,
  chartInterval,
  periodFor,
  previous,
  productivity,
  totals,
  weekStart,
  workload,
} from '../../src/features/analytics/metrics';
import { addDays } from '../../src/shared/dates';
import type { Daily, Snapshot } from '../../src/shared/contracts';

const week = { start: '2026-03-02', end: '2026-03-08' };
const empty = {
  created: 0,
  completed: 0,
  seconds: 0,
  on_time: 0,
  dated: 0,
};
const days: Daily[] = [
  { ...empty, day: '2026-03-01', created: 10 },
  { ...empty, day: '2026-03-02', created: 5, completed: 1, seconds: 3600, dated: 1, on_time: 1 },
  { ...empty, day: '2026-03-03', completed: 2, seconds: 7200, dated: 1 },
  { ...empty, day: '2026-03-08', completed: 1, seconds: 3600 },
];
const sample: Snapshot = {
  workspace_id: 'a',
  priority: 'high',
  created: '2026-02-01',
  paused: false,
  completed: false,
  due_date: null,
};

describe('analytics', () => {
  it('uses inclusive calendar days and equally sized preceding periods', () => {
    expect(periodFor('week', week.end, days, week)).toEqual(week);
    expect(periodFor('all', week.end, days, week).start).toBe('2026-03-01');
    expect(previous(week)).toEqual({ start: '2026-02-23', end: '2026-03-01' });
    expect(weekStart(week.end, 'monday')).toBe(week.start);
    expect(weekStart(week.end, 'sunday')).toBe(week.end);
  });
  it('counts every completion but only dated ones affect the on-time rate', () => {
    expect(totals(days, week)).toMatchObject({
      rate: 50,
      hours: 1,
      average: 4 / 7,
      completed: 4,
    });
    expect(totals([], week)).toMatchObject({ rate: null, hours: null, average: 0 });
  });
  it('breaks streaks on missing dates and respects preferred weekday ordering', () => {
    const stats = productivity(days, week, 'monday');
    expect(stats).toMatchObject({ streak: 1, best: 2 });
    expect(stats.weekdays[0]).toEqual({ name: 'monday', count: 1 });
    expect(stats.weekdays[1]).toEqual({ name: 'tuesday', count: 2 });
    expect(productivity(days, { ...week, end: '2026-03-09' }, 'sunday').streak).toBe(0);
  });
  it('chooses calendar units for presets and custom ranges', () => {
    const period = (start: string) => ({ start, end: week.end });
    expect(chartInterval('today', period(week.end))).toBe('hourly');
    expect(chartInterval('week', week)).toBe('daily');
    expect(chartInterval('month', period('2026-02-07'))).toBe('daily');
    expect(chartInterval('quarter', period('2025-12-09'))).toBe('weekly');
    expect(chartInterval('year', period('2026-01-01'))).toBe('monthly');
    expect(chartInterval('all', period('2023-01-01'))).toBe('quarterly');
    expect(chartInterval('custom', period('1900-01-01'))).toBe('yearly');
  });
  it('clips calendar grouping to both edges and follows week preferences', () => {
    expect(chartBuckets(days, week, 'sunday', 'weekly')).toEqual([
      { start: week.start, end: '2026-03-07', created: 5, completed: 3 },
      { start: week.end, end: week.end, created: 0, completed: 1 },
    ]);
    const period = { start: '2023-12-31', end: '2024-04-02' };
    for (const [unit, ends] of [
      ['monthly', ['2023-12-31', '2024-01-31', '2024-02-29', '2024-03-31', '2024-04-02']],
      ['quarterly', ['2023-12-31', '2024-03-31', '2024-04-02']],
      ['yearly', ['2023-12-31', '2024-04-02']],
    ] as const) {
      expect(chartBuckets([], period, 'sunday', unit).map((b) => b.end)).toEqual(ends);
    }
  });
  it('includes both ends of a long period and keeps empty months in order', () => {
    const buckets = chartBuckets(
      [...days, { ...empty, day: '2026-12-31', completed: 2 }],
      { start: '2026-03-01', end: '2026-12-31' },
      'monday',
      'monthly',
    );
    expect(buckets).toHaveLength(10);
    expect(buckets[0]).toEqual({
      start: '2026-03-01',
      end: '2026-03-31',
      created: 15,
      completed: 4,
    });
    expect(buckets.slice(1, -1).every((b) => b.created === 0 && b.completed === 0)).toBe(true);
    expect(buckets.at(-1)).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
      created: 0,
      completed: 2,
    });
  });
  it('keeps activity within the selected dates and handles a partial last bucket', () => {
    const buckets = chartBuckets(
      [
        ...days,
        { ...empty, day: '2026-04-03', created: 2, completed: 1 },
        { ...empty, day: '2026-04-04', completed: 10 },
      ],
      { start: week.start, end: '2026-04-03' },
      'monday',
      'weekly',
    );
    expect(buckets[0]).toEqual({
      start: '2026-03-02',
      end: '2026-03-08',
      created: 5,
      completed: 4,
    });
    expect(buckets.at(-1)).toEqual({
      start: '2026-03-30',
      end: '2026-04-03',
      created: 2,
      completed: 1,
    });
  });
  it('includes paused tasks in open counts and age but excludes them from deadlines and forecasts', () => {
    const active = { ...sample, due_date: week.end };
    const paused = { ...active, paused: true };
    const latePaused = { ...paused, due_date: week.start };
    const completed = { ...active, completed: true };
    const load = workload([active, paused, latePaused, completed], week.end, 'monday', []);
    expect(load.open).toEqual([active, paused, latePaused]);
    expect(load.active).toEqual([active]);
    expect(load.paused).toEqual([paused, latePaused]);
    expect(load.completed).toEqual([completed]);
    expect(load.overdue).toEqual([]);
    expect(load.ages.flatMap((group) => group.tasks)).toHaveLength(3);
    expect(load.schedule.flatMap((group) => group.tasks)).toEqual([active]);
    expect(load.deadlines.flatMap((group) => group.tasks)).toEqual([active]);
  });

  it('groups task ages at local date boundaries and excludes future dates', () => {
    const today = '2024-03-01';
    const tasks = [-1, 0, 6, 7, 29, 30, 89, 90, 365].map((age) => ({
      ...sample,
      created: addDays(today, -age),
    }));
    const { ages } = workload(tasks, today, 'monday', []);
    expect(ages.map((group) => group.tasks)).toEqual([
      tasks.slice(1, 3),
      tasks.slice(3, 5),
      tasks.slice(5, 7),
      tasks.slice(7),
    ]);
  });
  it('moves timed tasks from due later today to overdue without double counting', () => {
    const task = { ...sample, due_date: week.end, due_at: week.end + 'T11:00:00Z' };
    const allDay = { ...sample, due_date: week.end };
    const at = (now: number) => workload([task, allDay], week.end, 'monday', [], [], now);
    const deadline = Date.parse(task.due_at);
    const before = at(deadline - 1);
    expect(before.overdue).toEqual([]);
    expect(before.deadlines[1].tasks).toEqual([task, allDay]);
    const due = at(deadline);
    expect(due.overdue).toEqual([task]);
    expect(due.deadlines[1]).toEqual({ label: 'Due later today', tasks: [allDay] });
    expect(at(Date.parse(week.end + 'T17:00:00Z')).lateDays).toBe(0.25);
  });

  it('counts open deadlines once, even on the last day of a week', () => {
    const tasks = [
      sample,
      { ...sample, due_date: week.start },
      { ...sample, due_date: week.end },
      { ...sample, due_date: '2026-03-09' },
      { ...sample, due_date: week.start, completed: true },
    ];
    const load = workload(tasks, week.end, 'monday', []);
    expect(load.deadlines.map((g) => g.tasks)).toEqual([
      [tasks[1]],
      [tasks[2]],
      [],
      [tasks[3]],
      [],
      [sample],
    ]);
    expect(load.schedule.map((day) => day.tasks)).toEqual([
      [tasks[2]],
      [tasks[3]],
      [],
      [],
      [],
      [],
      [],
    ]);
    expect(load.completed).toHaveLength(1);
    expect(load.lateDays).toBe(6);
    expect(load.thisWeek).toHaveLength(1);
    expect(load.ages[2].tasks).toHaveLength(4);
  });
  it('includes projected repeats only in the seven-day schedule', () => {
    const repeat = {
      workspace_id: sample.workspace_id,
      priority: sample.priority,
      due_date: week.end,
    };
    const load = workload([sample], week.end, 'monday', [], [repeat]);
    expect(load.schedule[0].tasks).toEqual([repeat]);
    expect(load.open).toEqual([sample]);
    expect(load.thisWeek).toHaveLength(0);
  });
  it('keeps an empty day available for the chart tooltip', () => {
    expect(chartBuckets([], { start: week.end, end: week.end }, 'sunday', 'daily')).toMatchObject([
      { start: week.end, end: week.end, created: 0, completed: 0 },
    ]);
  });
});
