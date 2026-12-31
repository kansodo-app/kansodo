// @vitest-environment node
import { expect, it } from 'vitest';
import { defaultPreferences, weekDays } from '../../src/shared/contracts';
import {
  addDays,
  calendarWeekdays,
  dueLabel,
  formatDate,
  formatTimestamp,
  parseDate,
  todayInTimezone,
  weekdayIndex,
  weekdayNumber,
} from '../../src/shared/dates';

it('keeps Monday-based weekday numbers independent of calendar column order', () => {
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  for (const [number, name] of names.entries()) {
    const date = addDays('2026-03-02', number);
    expect(weekdayNumber(date)).toBe(number);
    expect(weekDays[number]).toBe(name.toLowerCase());
    for (const first of weekDays.keys()) {
      const column = weekdayIndex(date, first);
      expect(calendarWeekdays(first)[column]).toBe(name);
    }
  }
});

it('uses the selected timezone on either side of midnight and across DST', () => {
  const instant = new Date('2026-03-08T04:30:00Z');
  expect(todayInTimezone('America/New_York', instant)).toBe('2026-03-07');
  expect(todayInTimezone('Asia/Tokyo', instant)).toBe('2026-03-08');
  const prefs = { ...defaultPreferences, timezone: 'America/New_York' };
  expect(dueLabel('2026-03-08', prefs, todayInTimezone(prefs.timezone, instant))).toBe('Tomorrow');
  expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
});

it('formats and parses date-only values without shifting their day', () => {
  for (const [format, output] of [
    ['MMM D, YYYY', 'Jan 31, 2026'],
    ['MM/DD/YYYY', '01/31/2026'],
    ['DD/MM/YYYY', '31/01/2026'],
    ['YYYY-MM-DD', '2026-01-31'],
  ] as const) {
    expect(formatDate('2026-01-31', format)).toBe(output);
    expect(parseDate(output, format)).toBe('2026-01-31');
    if (format !== 'YYYY-MM-DD') expect(parseDate('2026-01-31', format)).toBe('2026-01-31');
  }
  expect(parseDate('3/4/2026', 'MM/DD/YYYY')).toBe('2026-03-04');
  expect(parseDate('3/4/2026', 'DD/MM/YYYY')).toBe('2026-04-03');
  expect(parseDate('Feb 29, 2024', 'MMM D, YYYY')).toBe('2024-02-29');
  expect(parseDate('Feb 29, 2025', 'MMM D, YYYY')).toBeNull();
  expect(parseDate('0000-01-01', 'YYYY-MM-DD')).toBeNull();
  expect(parseDate('31/02/2026', 'DD/MM/YYYY')).toBeNull();
  expect(parseDate('2026-02-30', 'YYYY-MM-DD')).toBeNull();
  expect(parseDate('2026-13-01', 'YYYY-MM-DD')).toBeNull();
  expect(parseDate('surprise', 'MMM D, YYYY')).toBeNull();
});

it('formats session timestamps with the selected timezone and date format', () => {
  expect(
    formatTimestamp('2026-01-01T01:30:00Z', {
      ...defaultPreferences,
      timezone: 'America/Los_Angeles',
      date_format: 'DD/MM/YYYY',
    }),
  ).toMatch(/^31\/12\/2025,/);
});
