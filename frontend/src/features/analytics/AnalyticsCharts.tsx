import { useState, useRef, useLayoutEffect, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import TrendChart, { formatChartPercent } from '../../shared/ui/TrendChart';
import { activityClock, addDays, clampDate, dateOnly, formatDate } from '../../shared/dates';
import { chartBuckets, inPeriod, span, weekStart } from './metrics';
import type { Group, Period, Interval } from './metrics';
import { prioritiesDescending as priorities } from '../../shared/contracts';
import type { Daily, Forecast, Preferences, Report } from '../../shared/contracts';

const monthDay = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
});
const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' });
export const shortDate = (day: string) => monthDay.format(dateOnly(day));
const labelDay = (day: string) => weekday.format(dateOnly(day));

const activityKeys = ['created', 'completed'] as const;
type Series = (typeof activityKeys)[number] | (typeof priorities)[number];

export function useChartLegend() {
  const [hidden, setHidden] = useState<Series[]>([]);
  return {
    hidden,
    visible: <K extends Series>(keys: readonly K[]) => keys.filter((key) => !hidden.includes(key)),
    reset: () => setHidden([]),
    toggle: (key: Series) =>
      setHidden((old) => (old.includes(key) ? old.filter((k) => k !== key) : [...old, key])),
  };
}
type Legend = ReturnType<typeof useChartLegend>;

function ChartLegend({
  keys,
  legend,
  label,
}: {
  keys: readonly Series[];
  legend: Legend;
  label: string;
}) {
  const visible = legend.visible(keys);
  return (
    <div className="chart-legend" role="group" aria-label={label}>
      {keys.map((key) => {
        const shown = visible.includes(key);
        const last = shown && visible.length === 1;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={shown}
            aria-disabled={last}
            title={last ? 'Keep at least one series visible' : (shown ? 'Hide ' : 'Show ') + key}
            onClick={() => {
              if (!last) legend.toggle(key);
            }}
          >
            <i data-series={key} aria-hidden="true" />
            {key[0].toUpperCase() + key.slice(1)}
          </button>
        );
      })}
    </div>
  );
}

type Hours = NonNullable<Report['hours']>;
function hourlyPoints(hours: Hours, timezone: string, timeFormat: Preferences['time_format']) {
  const clock = activityClock(timezone, timeFormat);
  const zoned = activityClock(timezone, timeFormat, 'short');
  return hours.map((row) => {
    const start = new Date(row.start);
    const time = clock.format(start);
    return {
      ...row,
      axis: timeFormat === '12h' ? time.replace(':00', '') : time,
      label: zoned.format(start),
    };
  });
}

function activityPoints(
  report: Report,
  period: Period,
  first: Preferences['week_starts_on'],
  interval: Interval,
  timeFormat: Preferences['time_format'],
) {
  if (interval === 'hourly' && report.hours?.length) {
    return hourlyPoints(report.hours, report.timezone, timeFormat);
  }
  const month = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    year: 'numeric',
  });
  const showYear = period.start.slice(0, 4) !== period.end.slice(0, 4);
  const date = (day: string) => shortDate(day) + (showYear ? ', ' + day.slice(0, 4) : '');
  return chartBuckets(report.days, period, first, interval === 'hourly' ? 'daily' : interval).map(
    (row) => {
      let axis = shortDate(row.start);
      if (interval === 'monthly') axis = month.format(dateOnly(row.start));
      if (interval === 'quarterly')
        axis = 'Q' + Math.ceil(Number(row.start.slice(5, 7)) / 3) + ' ' + row.start.slice(0, 4);
      if (interval === 'yearly') axis = row.start.slice(0, 4);
      return {
        ...row,
        axis,
        label: date(row.start) + (row.end === row.start ? '' : ' – ' + date(row.end)),
      };
    },
  );
}

export function ActivityChart({
  report,
  first,
  timeFormat,
  interval,
  period,
  legend,
}: {
  report: Report;
  first: Preferences['week_starts_on'];
  timeFormat: Preferences['time_format'];
  interval: Interval;
  period: Period;
  legend: Legend;
}) {
  const buckets = useMemo(
    () => activityPoints(report, period, first, interval, timeFormat),
    [report, period, first, interval, timeFormat],
  );
  return (
    <TrendChart
      visible={legend.visible(activityKeys)}
      buckets={buckets}
      label={`Task activity grouped ${interval}`}
      labels={{ created: 'Created', completed: 'Completed' }}
    >
      <ChartLegend keys={activityKeys} legend={legend} label="Visible activity" />
    </TrendChart>
  );
}

function PriorityLabel({ label }: { label: string }) {
  return (
    <span className={`badge priority-badge ${label}`}>
      <span data-series={label} />
      {label}
    </span>
  );
}

export function Priorities({ groups }: { groups: Group[] }) {
  const total = groups.reduce((sum, g) => sum + g.tasks.length, 0);
  const share = (i: number) => (total ? (100 * groups[i].tasks.length) / total : 0);
  const first = share(0);
  const second = first + share(1);
  return (
    <div className="priority-chart">
      <div
        className="priority-ring"
        aria-hidden="true"
        style={{
          background: `conic-gradient(var(--high) 0 ${first}%, var(--medium) ${first}% ${second}%, var(--low) ${second}% 100%)`,
        }}
      >
        <div>
          <strong>{total}</strong>
          {total === 1 ? 'task' : 'tasks'}
        </div>
      </div>
      <div>
        {groups.map((g, i) => (
          <div key={g.label} className="priority-row">
            <PriorityLabel label={g.label} />
            <b>{g.tasks.length}</b>
            <span>{formatChartPercent(share(i), 0)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Bars({
  groups,
  legend,
  calendar = false,
  priorityLabels = false,
}: {
  groups: Group<Forecast>[];
  legend?: Legend;
  calendar?: boolean;
  priorityLabels?: boolean;
}) {
  const visible = legend?.visible(priorities) ?? [];
  const rows = groups.map(({ label, tasks }) => {
    const parts = visible.map((priority) => ({
      priority,
      count: tasks.filter((t) => t.priority === priority).length,
    }));
    return {
      label: calendar ? labelDay(label) + ' ' + shortDate(label) : label,
      parts,
      count: legend ? parts.reduce((total, part) => total + part.count, 0) : tasks.length,
    };
  });
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <div className="report-bars">
      {rows.map(({ label, count, parts }) => (
        <div
          className="bar-row"
          role={legend ? 'img' : undefined}
          key={label}
          aria-label={
            legend
              ? [
                  label,
                  count + ' tasks',
                  ...parts.map((part) => part.count + ' ' + part.priority),
                ].join(', ')
              : undefined
          }
        >
          {priorityLabels ? <PriorityLabel label={label} /> : <span>{label}</span>}
          <span className="bar-track">
            {legend ? (
              parts.map((part) => (
                <i
                  key={part.priority}
                  data-series={part.priority}
                  title={part.count + ' ' + part.priority}
                  style={{ width: (part.count / max) * 100 + '%' }}
                />
              ))
            ) : (
              <i
                data-series={priorityLabels ? label : undefined}
                style={{ width: (count / max) * 100 + '%' }}
              />
            )}
          </span>
          <b>{count}</b>
        </div>
      ))}
      {legend && <ChartLegend keys={priorities} legend={legend} label="Visible priorities" />}
    </div>
  );
}

function HeatKey({ label }: { label: string }) {
  return (
    <div className="heat-key">
      <span>{label}</span>
      <span>
        Less{' '}
        {[0, 1, 2, 3, 4].map((level) => (
          <i key={level} data-level={level} />
        ))}{' '}
        More
      </span>
    </div>
  );
}

export function HourlyHeatmap({
  hours,
  timezone,
  timeFormat,
  open,
}: {
  hours: Hours;
  timezone: string;
  timeFormat: Preferences['time_format'];
  open: (index: number) => void;
}) {
  const points = useMemo(
    () => hourlyPoints(hours, timezone, timeFormat),
    [hours, timezone, timeFormat],
  );
  const highest = Math.max(1, ...points.map((p) => p.completed));
  const [selected, setSelected] = useState(0);
  const summary = (index: number) =>
    points[index].label + ' · ' + points[index].completed + ' completed';
  const active = Math.min(selected, points.length - 1);
  return (
    <>
      <div className="heat-hours" role="group" aria-label="Completions by hour">
        {points.map((point, index) => {
          const duplicate = points.some((other) => other !== point && other.axis === point.axis);
          return (
            <div className="heat-column" key={point.start}>
              <span aria-hidden="true">
                {duplicate ? point.label.replace(':00', '') : point.axis}
              </span>
              <button
                type="button"
                data-hour={index}
                tabIndex={index === active ? 0 : -1}
                aria-label={summary(index)}
                title={summary(index)}
                aria-haspopup="dialog"
                data-level={Math.ceil((4 * point.completed) / highest)}
                onClick={() => open(index)}
                onMouseEnter={() => setSelected(index)}
                onFocus={() => setSelected(index)}
                onKeyDown={(event) => {
                  const grid = event.currentTarget.parentElement!.parentElement!;
                  const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
                  const moves: Record<string, number> = {
                    ArrowLeft: index - 1,
                    ArrowRight: index + 1,
                    ArrowUp: index - columns,
                    ArrowDown: index + columns,
                    Home: 0,
                    End: points.length - 1,
                  };
                  if (!(event.key in moves)) return;
                  event.preventDefault();
                  const target = Math.max(0, Math.min(points.length - 1, moves[event.key]));
                  grid.querySelector<HTMLButtonElement>(`[data-hour="${target}"]`)?.focus();
                }}
              >
                {point.completed}
              </button>
            </div>
          );
        })}
      </div>
      <HeatKey label={summary(active)} />
    </>
  );
}

// Keep a buffer on both sides so even a century of dates has a bounded DOM.
const windowWeeks = 80;
const bufferWeeks = 12;
const compactGap = 4;

export function Heatmap({
  days,
  period,
  preferences,
  open,
}: {
  days: Daily[];
  period: Period;
  preferences: Preferences;
  open: (day: string) => void;
}) {
  const { start, end } = period;
  const [selected, setSelected] = useState(end);
  const scroll = useRef<HTMLDivElement>(null);
  const pinnedToEnd = useRef(true);
  const length = span(start, end) + 1;
  const singleRow = length <= 7;
  const origin = singleRow ? start : weekStart(start, preferences.week_starts_on);
  const columns = singleRow ? length : Math.ceil((span(origin, end) + 1) / 7);
  const compact = columns > 18;
  const [touchTargets, setTouchTargets] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia?.('(max-width: 760px), (pointer: coarse)');
    if (!media) return;
    const update = () => setTouchTargets(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const weekWidth = (touchTargets ? 44 : 24) + compactGap;
  const lastOffset = Math.max(0, columns - windowWeeks);
  const [offset, setOffset] = useState(lastOffset);
  const firstColumn = Math.min(offset, lastOffset);
  const stop = Math.min(firstColumn + windowWeeks, columns);
  const pendingFocus = useRef<string | null>(null);
  const { data, highest } = useMemo(() => {
    const data = new Map<string, number>();
    let highest = 1;
    for (const row of days) {
      if (row.day < start || row.day > end) continue;
      data.set(row.day, row.completed);
      highest = Math.max(highest, row.completed);
    }
    return { data, highest };
  }, [days, start, end]);
  const summary = (day: string) =>
    formatDate(day, preferences.date_format) + ' · ' + (data.get(day) ?? 0) + ' completed';
  useLayoutEffect(() => {
    setOffset(lastOffset);
    pinnedToEnd.current = true;
  }, [start, end, origin, lastOffset]);

  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    const labels = viewport.querySelector<HTMLElement>('.heat-labels');
    const resize = () => {
      // Reserve the pinned weekdays when focus scrolls a day into view.
      viewport.style.scrollPaddingLeft = (labels?.offsetWidth ?? 0) + 'px';
      if (pinnedToEnd.current) viewport.scrollLeft = viewport.scrollWidth;
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    if (labels) observer.observe(labels);
    return () => observer.disconnect();
  }, [start, end, origin, weekWidth]);

  function focusDay(target: string) {
    const button = scroll.current?.querySelector<HTMLButtonElement>(`[data-day="${target}"]`);
    if (button) {
      button.focus();
    } else {
      pendingFocus.current = target;
      const week = Math.floor(span(origin, target) / 7);
      setOffset(Math.max(0, Math.min(lastOffset, week - bufferWeeks)));
    }
  }

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    scroll.current?.querySelector<HTMLButtonElement>(`[data-day="${target}"]`)?.focus();
  }, [firstColumn]);

  function updateWindow() {
    const viewport = scroll.current;
    if (!viewport) return;
    pinnedToEnd.current = viewport.scrollWidth - viewport.clientWidth - viewport.scrollLeft <= 1;
    if (!lastOffset) return;
    const left = Math.floor(viewport.scrollLeft / weekWidth);
    const right = left + Math.ceil(viewport.clientWidth / weekWidth);
    if (left < firstColumn + 4 || right > stop - 4) {
      setOffset(Math.max(0, Math.min(lastOffset, left - bufferWeeks)));
    }
  }
  const firstDay = firstColumn ? addDays(origin, firstColumn * 7) : start;
  const lastDay = stop === columns ? end : addDays(origin, stop * 7 - 1);
  const tabDay = clampDate(selected, firstDay, lastDay);

  if (length === 1) {
    return (
      <button
        className="single-day"
        data-day={start}
        aria-haspopup="dialog"
        onClick={() => open(start)}
      >
        {summary(start)}
        <ChevronRight size={17} />
      </button>
    );
  }

  function cell(day: string) {
    if (!inPeriod(day, period)) return <span key={day} />;
    const count = data.get(day) ?? 0;
    return (
      <button
        type="button"
        key={day}
        tabIndex={day === tabDay ? 0 : -1}
        data-day={day}
        data-level={Math.ceil((4 * count) / highest)}
        aria-label={summary(day)}
        title={summary(day)}
        aria-haspopup="dialog"
        onClick={() => open(day)}
        onMouseEnter={() => setSelected(day)}
        onFocus={(event) => {
          setSelected(day);
          event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        }}
        onKeyDown={(event) => {
          const offsets: Record<string, number> = {
            ArrowRight: singleRow ? 1 : 7,
            ArrowLeft: singleRow ? -1 : -7,
            ArrowUp: -1,
            ArrowDown: 1,
            Home: -length,
            End: length,
          };
          if (!(event.key in offsets)) return;
          event.preventDefault();
          const next = addDays(day, offsets[event.key]);
          focusDay(clampDate(next, start, end));
        }}
      >
        {!compact && count}
      </button>
    );
  }

  return (
    <>
      <div
        ref={scroll}
        onScroll={updateWindow}
        className="heat-scroll"
        role="region"
        aria-label={`Daily completions from ${start} through ${end}`}
      >
        <div
          className={`heat-grid${singleRow ? ' heat-strip' : ''}${compact ? ' heat-compact' : ''}${touchTargets ? ' heat-touch' : ''}`}
        >
          {!singleRow && (
            <div className="heat-labels" aria-hidden="true">
              <span />
              {Array.from({ length: 7 }, (_, i) => (
                <span key={i}>{labelDay(addDays(origin, i))}</span>
              ))}
            </div>
          )}
          {firstColumn > 0 && (
            <span
              aria-hidden="true"
              style={{ flex: `0 0 ${firstColumn * weekWidth - compactGap}px` }}
            />
          )}
          {Array.from({ length: stop - firstColumn }, (_, index) => {
            const i = firstColumn + index;
            const first = addDays(origin, i * (singleRow ? 1 : 7));
            const header = first < start ? start : first;
            const month =
              first.slice(8) <= '07' && i < columns - 1 ? shortDate(first).split(' ')[0] : '';
            const caption = month === 'Jan' ? first.slice(0, 4) : month;
            return (
              <div className="heat-column" key={first}>
                <span className="heat-date" aria-hidden="true">
                  {singleRow && <span>{labelDay(first)}</span>}
                  {compact ? caption : shortDate(header)}
                </span>
                {singleRow
                  ? cell(first)
                  : Array.from({ length: 7 }, (_, j) => cell(addDays(first, j)))}
              </div>
            );
          })}
          {stop < columns && (
            <span
              aria-hidden="true"
              style={{ flex: `0 0 ${(columns - stop) * weekWidth - compactGap}px` }}
            />
          )}
        </div>
      </div>
      <HeatKey label={summary(selected)} />
    </>
  );
}
