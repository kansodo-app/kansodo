import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Repeat2 } from 'lucide-react';
import { api } from '../../shared/api';
import { weekDays, type Preferences, type Recurrence } from '../../shared/contracts';
import {
  calendarWeekdays,
  dateOnly,
  effectiveDeadline,
  formatDate,
  formatTime,
  shiftMonthStart,
  weekdayIndex,
} from '../../shared/dates';
import Modal from '../../shared/ui/Modal';
import { repeatLabel } from './RepeatFields';

const monthName = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const dayName = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });
type Projection = Awaited<ReturnType<typeof api.schedule>>;
type DatesProps = Projection & { preferences: Preferences };
const labels = { next: 'Next occurrence', scheduled: 'Scheduled', final: 'Final occurrence' };

function status(day: string, { dates, final }: Projection) {
  if (day === final) return 'final';
  if (day === dates[0]) return 'next';
  if (dates.includes(day)) return 'scheduled';
}

function Month({ month, ...props }: DatesProps & { month: string }) {
  const first = month + '-01';
  const start = weekDays.indexOf(props.preferences.week_starts_on);
  const end = dateOnly(first);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const title = monthName.format(end);
  return (
    <section className="date-calendar" aria-label={title}>
      <h4>{title}</h4>
      <div className="calendar-week">
        {calendarWeekdays(start).map((name) => (
          <span className="schedule-weekday" key={name} aria-hidden="true">
            {name.slice(0, 2)}
          </span>
        ))}
        {Array.from({ length: end.getUTCDate() }, (_, i) => {
          const date = month + '-' + String(i + 1).padStart(2, '0');
          const state = status(date, props);
          return (
            <time
              key={date}
              dateTime={date}
              data-state={state}
              style={i === 0 ? { gridColumnStart: weekdayIndex(first, start) + 1 } : undefined}
              aria-label={
                formatDate(date, props.preferences.date_format) +
                (state ? ', ' + labels[state] : '')
              }
            >
              {i + 1}
            </time>
          );
        })}
      </div>
    </section>
  );
}

function Calendar(props: DatesProps) {
  const [offset, setOffset] = useState(0);
  const months = [...new Set(props.dates.map((day) => day.slice(0, 7)))];
  if (months.length === 1 && months[0] < '9999-12') {
    months.push(shiftMonthStart(months[0], 1).slice(0, 7));
  }
  return (
    <>
      <div className="schedule-months" aria-live="polite">
        {months.slice(offset, offset + 2).map((month) => (
          <Month key={month} month={month} {...props} />
        ))}
      </div>
      <div className="schedule-key">
        {Object.entries(labels).map(([key, label]) => (
          <span key={key}>
            <i data-state={key} />
            {label}
          </span>
        ))}
        {months.length > 2 && (
          <div className="schedule-pages">
            <button
              type="button"
              className="icon-button"
              disabled={offset === 0}
              aria-label="Previous scheduled month"
              onClick={() => setOffset(offset - 1)}
            >
              <ChevronLeft size={17} />
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={offset + 2 >= months.length}
              aria-label="Next scheduled month"
              onClick={() => setOffset(offset + 1)}
            >
              <ChevronRight size={17} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}

function ScheduleList(props: DatesProps) {
  return (
    <ol className="schedule-list">
      {props.dates.map((date, i) => {
        const state = status(date, props);
        return (
          <li key={i}>
            <span>{String(i + 1).padStart(2, '0')}</span>
            <i data-state={state} />
            <span>{dayName.format(dateOnly(date))}</span>
            <time dateTime={date}>{formatDate(date, props.preferences.date_format)}</time>
            {state && state !== 'scheduled' && <small>{labels[state]}</small>}
          </li>
        );
      })}
    </ol>
  );
}

export default function SchedulePreview({
  title,
  rule,
  due,
  dueTime,
  seriesTime,
  scheduled,
  anchor,
  preferences,
  onClose,
  onEdit,
}: {
  title: string;
  rule: Recurrence;
  due: string;
  dueTime?: string | null;
  seriesTime?: string | null;
  scheduled: string;
  anchor: number;
  preferences: Preferences;
  onClose: () => void;
  onEdit: () => void;
}) {
  const [calendar, setCalendar] = useState(true);
  const [data, setData] = useState<Projection>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError('');
    api.schedule(rule, scheduled, due, anchor, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setData(result);
      },
      () => {
        if (!controller.signal.aborted)
          setError("We couldn't load this schedule. Check the repeat settings and try again.");
      },
    );
    return () => controller.abort();
  }, [rule, scheduled, due, anchor, attempt, preferences.timezone]);
  const end = data?.final ?? rule.until;
  const clock = (value?: string | null) =>
    value ? formatTime(value, preferences.time_format) : 'No time';
  const times = data?.dates.map((date, index) =>
    effectiveDeadline(date, index === 0 && date === due ? dueTime : seriesTime, preferences),
  );
  const firstTime = times?.[0]?.time ?? null;
  return (
    <Modal title={title.trim() || 'Schedule preview'} onClose={onClose} busy={false} error={error}>
      <div className="schedule-preview">
        <div className="schedule-info">
          <span className="badge repeat-label">
            <Repeat2 size={14} aria-hidden="true" />
            {repeatLabel(rule)}
          </span>
          {data && data.dates.length > 0 && (firstTime || seriesTime) && (
            <span>
              {data.dates.length > 1 && firstTime !== seriesTime
                ? `Next occurrence · ${clock(firstTime)} / Later dates · ${clock(seriesTime)}`
                : clock(firstTime)}
            </span>
          )}
          {data?.remaining != null && (
            <span>
              {data.remaining} {data.remaining === 1 ? 'occurrence' : 'occurrences'} left
            </span>
          )}
        </div>
        {times?.map(
          (time, index) => time?.adjustment && <small key={index}>{time.adjustment}</small>,
        )}
        <div className="schedule-heading">
          <h3>{rule.mode === 'completion' ? 'Estimated dates' : 'Upcoming dates'}</h3>
          <div className="schedule-switch" role="group" aria-label="Schedule view">
            <button type="button" aria-pressed={!calendar} onClick={() => setCalendar(false)}>
              List
            </button>
            <button type="button" aria-pressed={calendar} onClick={() => setCalendar(true)}>
              Calendar
            </button>
          </div>
        </div>
        {error ? (
          <button
            type="button"
            className="button secondary"
            onClick={() => setAttempt(attempt + 1)}
          >
            Retry
          </button>
        ) : !data ? (
          <p role="status">Checking dates…</p>
        ) : !data.dates.length ? (
          <p>No occurrences remain after automatic skips.</p>
        ) : calendar ? (
          <Calendar {...data} preferences={preferences} />
        ) : (
          <ScheduleList {...data} preferences={preferences} />
        )}
        <div className="schedule-footer">
          <span>
            {end
              ? (rule.mode === 'completion' && !rule.until ? 'Estimated end ' : 'Ends ') +
                formatDate(end, preferences.date_format)
              : data && data.dates.length === 10
                ? 'Showing the next 10 occurrences'
                : ''}
          </span>
          <button type="button" className="button secondary" onClick={onEdit}>
            Edit schedule
          </button>
        </div>
      </div>
    </Modal>
  );
}
