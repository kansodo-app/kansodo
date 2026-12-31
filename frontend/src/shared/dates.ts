import { weekDays, type Preferences } from './contracts';

export const millisecondsPerDay = 86_400_000;
export const shortMonths = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const lowercaseMonths = shortMonths.map((month) => month.toLowerCase());
const timezoneFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(timezone: string) {
  let formatter = timezoneFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      calendar: 'gregory',
      numberingSystem: 'latn',
    });
    // Keep reuse bounded when a user switches between many timezones.
    if (timezoneFormatters.size >= 16)
      timezoneFormatters.delete(timezoneFormatters.keys().next().value!);
    timezoneFormatters.set(timezone, formatter);
  }
  return formatter;
}

// The server and the browser can have different versions of the timezone database.
export function displayTimezone(timezone: string) {
  try {
    dateFormatter(timezone);
    return timezone;
  } catch (error) {
    if (error instanceof RangeError) return 'UTC';
    throw error;
  }
}

export function todayInTimezone(timezone: string, now = new Date()): string {
  const parts = dateFormatter(displayTimezone(timezone)).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// A task's due date is a calendar date, so changing timezone must never shift it.
export function dateOnly(value: string): Date {
  return new Date(`${value}T12:00:00Z`);
}

export const weekdayLabels = Object.fromEntries(
  weekDays.map((day) => [day, day[0].toUpperCase() + day.slice(1)]),
) as Record<Preferences['week_starts_on'], string>;

export function calendarWeekdays(firstDay: number) {
  return weekDays.map((_, index) => weekdayLabels[weekDays[(firstDay + index) % 7]]);
}

// JavaScript numbers Sunday as 0. Convert once at the calendar date boundary.
export function weekdayNumber(day: string): number {
  return (dateOnly(day).getUTCDay() + 6) % 7;
}

export function weekdayIndex(day: string, firstDay: number): number {
  return (weekdayNumber(day) - firstDay + 7) % 7;
}

export function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function addDays(value: string, days: number): string {
  const date = dateOnly(value);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}

export function shiftMonthStart(month: string, offset: number): string {
  const date = dateOnly(month + '-01');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return isoDate(date);
}

export function clampDate(day: string, min: string, max: string) {
  return day < min ? min : day > max ? max : day;
}

export function formatDate(value: string, format: Preferences['date_format']): string {
  const [year, month, day] = value.split('-');
  if (format === 'YYYY-MM-DD') return value;
  if (format === 'DD/MM/YYYY') return `${day}/${month}/${year}`;
  if (format === 'MM/DD/YYYY') return `${month}/${day}/${year}`;
  const name = shortMonths[Number(month) - 1];
  return `${name} ${Number(day)}, ${year}`;
}

export function parseDate(value: string, format: Preferences['date_format']): string | null {
  let iso = value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    if (format === 'MM/DD/YYYY' || format === 'DD/MM/YYYY') {
      const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
      if (!match) return null;
      const [, first, second, year] = match;
      const [month, day] = format === 'MM/DD/YYYY' ? [first, second] : [second, first];
      iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    } else if (format === 'MMM D, YYYY') {
      const match = /^([A-Za-z]{3}) (\d{1,2}), (\d{4})$/.exec(value);
      if (!match) return null;
      const month = lowercaseMonths.indexOf(match[1].toLowerCase()) + 1;
      if (!month) return null;
      iso = `${match[3]}-${String(month).padStart(2, '0')}-${match[2].padStart(2, '0')}`;
    } else return null;
  }
  const date = dateOnly(iso);
  return Number.isNaN(date.getTime()) || isoDate(date) !== iso || iso.startsWith('0000-')
    ? null
    : iso;
}

// A due time is a local clock reading. Keep it independent of the browser timezone.
export function formatTime(value: string, format: Preferences['time_format']): string {
  if (format !== '12h') return value;
  const hour = Number(value.slice(0, 2));
  return `${hour % 12 || 12}:${value.slice(3)} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function parseTime(text: string, format: Preferences['time_format']): string | null {
  const match = /^(\d{1,2}):([0-5]\d)\s*(am|pm)?$/i.exec(text.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const period = match[3]?.toUpperCase();
  if (period) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (period === 'PM' ? 12 : 0);
  } else if (hour > 23 || (format === '12h' && hour >= 1 && hour <= 12)) {
    return null;
  }
  return String(hour).padStart(2, '0') + ':' + match[2];
}

export function dueLabel(value: string, preferences: Preferences, today: string): string {
  if (value === today) return 'Today';
  if (value === addDays(today, 1)) return 'Tomorrow';
  return formatDate(value, preferences.date_format);
}

export function activityTimeOptions(
  timezone: string,
  format: Preferences['time_format'],
): Intl.DateTimeFormatOptions {
  return {
    timeZone: displayTimezone(timezone),
    hour: 'numeric',
    hourCycle: format === '12h' ? 'h12' : 'h23',
    minute: '2-digit',
  };
}

export function activityClock(
  timezone: string,
  format: Preferences['time_format'],
  timeZoneName?: 'short',
) {
  return new Intl.DateTimeFormat('en-US', {
    ...activityTimeOptions(timezone, format),
    timeZoneName,
  });
}

export function formatTimestampParts(value: string, preferences: Preferences) {
  const date = new Date(value);
  const day = todayInTimezone(preferences.timezone, date);
  const time = date.toLocaleTimeString(undefined, {
    ...activityTimeOptions(preferences.timezone, preferences.time_format),
    hour: '2-digit',
    timeZoneName: 'short',
  });
  return { date: formatDate(day, preferences.date_format), time };
}

export function formatTimestamp(value: string, preferences: Preferences): string {
  const { date, time } = formatTimestampParts(value, preferences);
  return `${date}, ${time}`;
}
