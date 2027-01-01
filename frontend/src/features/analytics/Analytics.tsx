import FieldSelect from '../../shared/ui/FieldSelect';
import type { EditTaskFromResults } from '../tasks/TaskResult';
import { useEffect, useState } from 'react';
import { CalendarClock, CircleCheck, ListPlus, RotateCcw, Target } from 'lucide-react';
import { api } from '../../shared/api';
import { loadErrorMessage } from '../../shared/errors';
import { prioritiesDescending, priorityLabels, taskTypeLabels } from '../../shared/contracts';
import type {
  Preferences,
  Report,
  TaskStatusFilter,
  TaskTypeFilter,
  Workspace,
} from '../../shared/contracts';
import { addDays, formatDate } from '../../shared/dates';
import {
  chartInterval,
  span,
  periodFor,
  previous,
  productivity,
  ranges,
  totals,
  workload,
} from './metrics';
import type { Interval, Period, Range } from './metrics';
import {
  ActivityChart,
  Bars,
  Heatmap,
  HourlyHeatmap,
  Priorities,
  shortDate,
  useChartLegend,
} from './AnalyticsCharts';
import { SelectOptions, WorkspaceOptions } from '../../shared/ui/fieldValidation';
import { formatChartPercent } from '../../shared/ui/TrendChart';
import Banner from '../../shared/ui/Banner';
import AnalyticsInfo, { ReportTitle } from './AnalyticsInfo';
import RecurringReport from './RecurringReport';
import DailyCompletions from './DailyCompletions';
import DatePicker from '../../shared/ui/DatePicker';

const earliestDate = '1900-01-01';

type CustomPeriod = Period & { invalidStart?: boolean; invalidEnd?: boolean };

function dateRangeErrors(period: CustomPeriod, today: string, format: Preferences['date_format']) {
  const { start, end, invalidStart, invalidEnd } = period;
  function error(value: string, invalid: boolean | undefined, field: string) {
    if (invalid) return `Enter ${field} date like ${formatDate('2026-01-31', format)}.`;
    if (!value) return `Enter ${field} date.`;
    if (value < earliestDate)
      return `Choose a date on or after ${formatDate(earliestDate, format)}.`;
    if (value > today) return 'Choose today or an earlier date.';
    return '';
  }
  const from = error(start, invalidStart, 'a start');
  const to = error(end, invalidEnd, 'an end');
  return {
    start: from,
    end: to || (!from && start > end ? 'Choose an end date on or after the start date.' : ''),
  };
}

function useReport(query: string | null, refresh: number | null, timezone: string, today: string) {
  const [result, setResult] = useState<{ key: string; report?: Report; error?: string }>();
  const key = timezone + '|' + today + '|' + query;
  useEffect(() => {
    if (!query || refresh === null) return;
    const controller = new AbortController();
    api
      .analytics(query, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) setResult({ key, report });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setResult((old) => {
          const report = old?.key === key ? old.report : undefined;
          const error = loadErrorMessage(
            err,
            `We couldn't ${report ? 'refresh' : 'load'} your analytics.`,
          );
          return { key, report, error };
        });
      });
    return () => controller.abort();
  }, [query, key, refresh]);
  const current = result?.key === key ? result : undefined;
  const failure = current?.error && (
    <Banner
      tone={current.report ? 'warning' : 'error'}
      message={current.error + (current.report ? " You're seeing the last successful report." : '')}
      onDismiss={() => setResult({ key, report: current.report })}
    />
  );
  return { report: current?.report, failure, loading: !current };
}

function delta(value: number, old: number, length: number) {
  if (!old) return value ? 'New this period' : null;
  const prior = length === 1 ? 'the previous day' : `the previous ${length} days`;
  if (value === old) return 'Unchanged from ' + prior;
  const amount = formatChartPercent(Math.abs((value - old) / old) * 100, 0);
  return `${value > old ? '↑' : '↓'} ${amount} from ${prior}`;
}

interface Props {
  workspaces: Workspace[];
  preferences: Preferences;
  today: string;
  refresh: number | null;
  onEdit: EditTaskFromResults;
}

export default function Analytics({ workspaces, preferences, today, refresh, onEdit }: Props) {
  const [range, setRange] = useState<Range>('month');
  const [custom = { start: addDays(today, -29), end: today }, setCustom] = useState<CustomPeriod>();
  const [workspace, setWorkspace] = useState('');
  const [priority, setPriority] = useState('all');
  const [selection, setSelection] = useState<{ day: string; hour?: number }>();
  const [taskType, setTaskType] = useState<TaskTypeFilter>('all');
  const [status, setStatus] = useState<TaskStatusFilter>('all');
  const legend = useChartLegend();
  const selected = workspaces.find((w) => w.id === workspace);
  const filtered = taskType !== 'all' || !!selected || priority !== 'all' || status !== 'all';
  function resetFilters() {
    setRange('month');
    setCustom(undefined);
    setWorkspace('');
    setPriority('all');
    setStatus('all');
    setTaskType('all');
    legend.reset();
  }
  const params = new URLSearchParams();
  for (const value of priority.split(',')) params.append('priority', value);
  params.set('status', status);
  if (taskType !== 'all') params.set('task_type', taskType);
  if (selected) params.set('workspace_id', selected.id);
  const query = params.toString();
  const selectedPeriod = periodFor(range, today, [], custom);
  const errors =
    range === 'custom' ? dateRangeErrors(custom, today, preferences.date_format) : null;
  const valid = !errors?.start && !errors?.end;
  // Workload always reflects the current snapshot. Only bound the activity query.
  const interval = chartInterval(range, selectedPeriod);
  const prior = valid && range !== 'all' ? previous(selectedPeriod) : null;
  if (prior) {
    params.set('start', prior.start);
    params.set('end', selectedPeriod.end);
    params.set('series_start', selectedPeriod.start);
    if (interval === 'hourly') params.set('hourly', 'true');
  }
  const { report, failure, loading } = useReport(
    valid ? params.toString() : null,
    refresh,
    preferences.timezone,
    today,
  );
  const period =
    range === 'all' ? periodFor(range, today, report?.days ?? [], custom) : selectedPeriod;
  const visible = selected ? [selected] : workspaces;
  const date = (d: string) => formatDate(d, preferences.date_format);
  return (
    <section className="analytics" aria-label="Task analytics">
      {valid && failure}
      <div className="page-heading report-heading">
        <h1>Analytics</h1>
        {(filtered || range !== 'month' || legend.hidden.length > 0) && (
          <button type="button" className="button secondary" onClick={resetFilters}>
            <RotateCcw size={16} aria-hidden="true" />
            Reset filters
          </button>
        )}
        {(refresh !== null || report) && (
          <p>
            {valid ? `${date(period.start)} – ${date(period.end)}` : 'Choose a report period'} ·{' '}
            {preferences.timezone}
          </p>
        )}
      </div>
      <div className="editor-fields report-filters">
        <label>
          Date range
          <FieldSelect value={range} onChange={(e) => setRange(e.target.value as Range)}>
            <SelectOptions labels={ranges} />
          </FieldSelect>
        </label>
        <label>
          Workspace
          <FieldSelect value={selected?.id ?? ''} onChange={(e) => setWorkspace(e.target.value)}>
            <option value="">All workspaces</option>
            <WorkspaceOptions workspaces={workspaces} />
          </FieldSelect>
        </label>
        <label>
          Priority
          <FieldSelect value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="all">All priorities</option>
            {prioritiesDescending.map((value) => (
              <option key={value} value={value}>
                {priorityLabels[value]}
              </option>
            ))}
            <option value="high,medium">High or medium</option>
            <option value="high,low">High or low</option>
            <option value="medium,low">Medium or low</option>
          </FieldSelect>
        </label>
        <label>
          Status
          <FieldSelect
            value={status}
            onChange={(e) => setStatus(e.target.value as TaskStatusFilter)}
          >
            <option value="all">All statuses</option>
            <option value="open">Open</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="completed">Completed</option>
          </FieldSelect>
        </label>
        <label className="task-type-filter">
          Task type
          <FieldSelect
            value={taskType}
            onChange={(e) => setTaskType(e.target.value as TaskTypeFilter)}
          >
            <option value="all">All tasks</option>
            <SelectOptions labels={taskTypeLabels} />
          </FieldSelect>
        </label>
        {range === 'custom' && (
          <>
            <DatePicker
              label="Start date"
              required
              min={earliestDate}
              max={today}
              value={custom.start}
              validationError={errors?.start}
              onChange={(start, invalidStart) => setCustom({ ...custom, start, invalidStart })}
              preferences={preferences}
            />
            <DatePicker
              label="End date"
              required
              min={
                custom.start >= earliestDate && custom.start <= today ? custom.start : earliestDate
              }
              max={today}
              value={custom.end}
              validationError={errors?.end}
              onChange={(end, invalidEnd) => setCustom({ ...custom, end, invalidEnd })}
              preferences={preferences}
            />
          </>
        )}
      </div>
      {valid && loading && <DashboardSkeleton />}
      {valid && report && (
        <Dashboard
          query={query}
          taskType={taskType}
          report={report}
          period={period}
          prior={prior}
          interval={range === 'all' ? chartInterval(range, period) : interval}
          completedOnly={status === 'completed'}
          preferences={preferences}
          today={today}
          workspaces={visible}
          filtered={filtered}
          legend={legend}
          todayOnly={range === 'today'}
          openDay={(day, hour) => setSelection({ day, hour })}
        />
      )}
      {selection && (
        <DailyCompletions
          key={preferences.timezone}
          query={selection.hour === undefined ? query : `${query}&hour_index=${selection.hour}`}
          day={selection.day}
          hourStart={
            selection.hour === undefined ? undefined : report?.hours?.[selection.hour]?.start
          }
          preferences={preferences}
          workspaces={visible}
          onClose={() => setSelection(undefined)}
          onEdit={onEdit}
        />
      )}
    </section>
  );
}

const skeletonCards = {
  activity: ['lines', 'ring'],
  productivity: ['bars', 'rows'],
  workload: ['rows', 'rows', 'rows', 'rows'],
};

function DashboardSkeleton() {
  return (
    <div className="report-skeleton" role="status" aria-label="Preparing analytics">
      <div className="overview metric-grid" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div className="overview-item metric" key={i}>
            <span className="stat-icon" />
            <div>
              <i />
              <i />
              <i />
            </div>
          </div>
        ))}
      </div>
      {Object.entries(skeletonCards).map(([section, shapes]) => (
        <div key={section} aria-hidden="true">
          {section !== 'activity' && (
            <div className="report-section">
              <i />
              <i />
            </div>
          )}
          <div className="report-grid">
            {shapes.map((shape, i) => (
              <div className="report-card" key={i}>
                <i />
                {shape === 'lines' ? (
                  <svg
                    className="placeholder-lines"
                    viewBox="0 0 300 180"
                    preserveAspectRatio="none"
                  >
                    <path d="M0 132 L42 88 L85 99 L128 44 L170 68 L215 34 L256 63 L300 15" />
                    <path d="M0 98 L42 122 L85 65 L128 104 L170 91 L215 121 L256 83 L300 72" />
                  </svg>
                ) : (
                  <div className={'placeholder-' + shape} />
                )}
                {shape === 'ring' && <i />}
              </div>
            ))}
          </div>
          {section === 'productivity' && (
            <div className="report-card">
              <i />
              <div className="placeholder-calendar" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function Dashboard({
  query,
  taskType,
  report,
  period,
  preferences,
  today,
  workspaces,
  prior,
  interval,
  completedOnly,
  todayOnly,
  openDay,
  filtered,
  legend,
}: Omit<Props, 'refresh' | 'onEdit'> & {
  query: string;
  taskType: TaskTypeFilter;
  filtered: boolean;
  legend: ReturnType<typeof useChartLegend>;
  openDay: (day: string, hour?: number) => void;
  report: Report;
  period: Period;
  prior: Period | null;
  interval: Interval;
  completedOnly: boolean;
  todayOnly: boolean;
}) {
  const { days, tasks } = report;
  const stats = totals(days, period);
  const before = prior && totals(days, prior);
  const date = (d: string) => formatDate(d, preferences.date_format);
  const comparison = prior
    ? ` Compared with ${prior.start === prior.end ? date(prior.start) : `${date(prior.start)} – ${date(prior.end)}`}.`
    : '';
  const suggestion = filtered
    ? 'Try a different workspace, priority, status or task type.'
    : 'Create a task to start tracking your workload.';
  const projected = report.recurring?.forecast ?? [];
  const load = workload(tasks, today, preferences.week_starts_on, workspaces, projected);
  const habits = productivity(days, period, preferences.week_starts_on);
  const max = Math.max(1, ...habits.weekdays.map((w) => w.count));
  const length = span(period.start, period.end) + 1;
  const hourly = todayOnly && report.hours?.length ? report.hours : undefined;
  const rateChange =
    stats.dated && before?.dated
      ? delta(stats.on_time / stats.dated, before.on_time / before.dated, length)
      : null;
  const metrics = [
    {
      label: 'Created',
      info:
        'Tasks you created in this period. Automatic repeats are counted separately. History uses current status, workspace and priority. "All statuses" includes deleted tasks using each event’s workspace and priority. Task type reflects the event date.' +
        comparison,
      value: stats.created,
      icon: ListPlus,
      style: 'green',
      change: before && delta(stats.created, before.created, length),
    },
    {
      label: 'Completed',
      info: 'Completions in this period. Completing a reopened task counts again.' + comparison,
      value: stats.completed,
      icon: CircleCheck,
      style: 'lavender',
      change: before && delta(stats.completed, before.completed, length),
    },
    {
      label: 'Overdue',
      info:
        'Active tasks past their due date or time, regardless of date range.' +
        (load.overdue.length ? ` ${load.lateDays.toFixed(1)} days late on average.` : ''),
      value: load.overdue.length,
      icon: CalendarClock,
      style: 'sand',
      change: null,
      detail: 'As of today',
    },
    {
      label: 'Punctuality',
      info:
        'On-time completion rate for dated tasks. Later timezone changes can move an event to another day but keep its original result.' +
        (rateChange ? comparison : ''),
      value: stats.rate === null ? '—' : formatChartPercent(stats.rate, 0),
      icon: Target,
      style: 'green',
      change: rateChange,
      detail: !stats.completed
        ? 'No completions'
        : !stats.dated
          ? 'No completions with due dates'
          : `${stats.on_time} of ${stats.dated} on time`,
    },
  ];
  const streakDate = period.end === today ? 'today' : shortDate(period.end);
  return (
    <>
      <div className="overview metric-grid">
        {metrics.map(({ icon: Icon, label, style, value, change, detail, info }) => (
          <div className="overview-item metric" key={label}>
            <span className={'stat-icon ' + style}>
              <Icon size={19} />
            </span>
            <div>
              <span className="stat-label">
                {label}
                <AnalyticsInfo label={label} text={info} />
              </span>
              <strong>{value}</strong>
              <small>{change ?? detail ?? 'Selected period'}</small>
            </div>
          </div>
        ))}
      </div>
      <div className="report-grid">
        <section className="report-card">
          <ReportTitle
            level="h2"
            title="Task activity"
            interval={interval}
            info="Select a label to toggle its line or a point to see totals."
          />
          {stats.created || stats.completed ? (
            <ActivityChart
              key={period.start + period.end + interval}
              report={report}
              first={preferences.week_starts_on}
              timeFormat={preferences.time_format}
              interval={interval}
              period={period}
              legend={legend}
            />
          ) : (
            <p className="report-empty">
              {!days.length && !tasks.length && !filtered
                ? 'Create or complete a task to see your activity here.'
                : 'Try another date range or adjust your filters.'}
            </p>
          )}
        </section>
        <section className="report-card">
          <ReportTitle
            level="h2"
            title="Task priorities"
            info="Current tasks by priority, including completed tasks by default."
          />
          {tasks.length ? (
            <Priorities groups={load.priorities} />
          ) : (
            <p className="report-empty">
              {filtered
                ? 'No current tasks match these filters.'
                : 'Your current tasks will appear here by priority.'}
            </p>
          )}
        </section>
      </div>
      <div className="report-section">
        <h2>Productivity</h2>
        <span>
          {date(period.start)} – {date(period.end)}
        </span>
      </div>
      <div className="report-grid" key={period.start + period.end}>
        {!stats.completed ? (
          <div className="report-card report-empty">
            {tasks.length && !filtered
              ? 'Complete a task or choose another date range to see weekday totals and streaks.'
              : filtered
                ? 'Try different filters or a longer date range to see completion patterns.'
                : 'Complete a task to start tracking your productivity.'}
          </div>
        ) : (
          <>
            <section className="report-card">
              <ReportTitle
                title="Completions by weekday"
                info="Completions by weekday in your account timezone."
              />
              <div className="weekday-bars">
                {habits.weekdays.map((day) => (
                  <div key={day.name}>
                    <b>{day.count}</b>
                    <i style={{ height: (day.count / max) * 112 + 'px' }} />
                    <span>{day.name.slice(0, 3)}</span>
                  </div>
                ))}
              </div>
            </section>
            <section className="report-card">
              <ReportTitle
                title="Completion statistics"
                info="Daily averages include days with no completions. Streaks include weekends. Finish time excludes pauses and waiting before a generated task's due day."
              />
              <dl className="report-stats">
                <div>
                  <dt>Completions per day</dt>
                  <dd>{stats.average.toFixed(2)}</dd>
                </div>
                <div>
                  <dt>Average time to finish</dt>
                  <dd>
                    {stats.hours === null
                      ? '—'
                      : stats.hours < 24
                        ? stats.hours.toFixed(1) + ' h'
                        : (stats.hours / 24).toFixed(1) + ' days'}
                  </dd>
                </div>
                <div>
                  <dt>Streak ending {streakDate}</dt>
                  <dd>
                    {habits.streak} {habits.streak === 1 ? 'day' : 'days'}
                  </dd>
                </div>
                <div>
                  <dt>Longest streak</dt>
                  <dd>
                    {habits.best} {habits.best === 1 ? 'day' : 'days'}
                  </dd>
                </div>
                <div>
                  <dt>Completed late</dt>
                  <dd>
                    {stats.dated ? stats.dated - stats.on_time : 'No completions with due dates'}
                  </dd>
                </div>
              </dl>
            </section>
          </>
        )}
      </div>
      <section className="report-card">
        <ReportTitle
          title={hourly ? 'Hourly completions' : 'Daily completions'}
          info={
            hourly
              ? 'Completions by hour. Select an hour to see tasks.'
              : 'Completions by day. Select a date to see tasks.'
          }
        />
        {hourly ? (
          <HourlyHeatmap
            key={period.start}
            hours={hourly}
            timezone={report.timezone}
            timeFormat={preferences.time_format}
            open={(index) => openDay(period.start, index)}
          />
        ) : (
          <Heatmap
            key={period.start + period.end}
            days={days}
            period={period}
            preferences={preferences}
            open={openDay}
          />
        )}
      </section>
      {taskType !== 'one_time' &&
        report.recurring &&
        (report.recurring.series.length > 0 || taskType === 'recurring') && (
          <RecurringReport
            series={report.recurring.series}
            query={query}
            period={period}
            preferences={preferences}
          />
        )}
      <div className="report-section">
        <h2>Workload</h2>
        <span>As of {date(today)}</span>
      </div>
      <div className="report-grid">
        {completedOnly ? (
          <div className="report-card report-empty">
            Choose a status that includes open tasks to see workload.
          </div>
        ) : !tasks.length && !projected.length ? (
          <div className="report-card report-empty">{suggestion}</div>
        ) : (
          <>
            <section className="report-card">
              <ReportTitle
                title="Next seven days"
                info="Active tasks and projected repeats through the next six days. Estimates assume completion on the due date or today if overdue."
              />
              {load.schedule.some((group) => group.tasks.length) ? (
                <>
                  <Bars groups={load.schedule} legend={legend} calendar />
                  {projected.length > 0 && (
                    <p className="deadline-summary">
                      Includes {projected.length} projected{' '}
                      {projected.length === 1 ? 'repeat' : 'repeats'}.
                    </p>
                  )}
                </>
              ) : (
                <p className="report-empty">No active tasks due in the next seven days.</p>
              )}
            </section>
            <section className="report-card">
              <ReportTitle
                title="Deadlines"
                info="Each active task appears once. Due later today includes all-day tasks and tasks whose deadline is still ahead today. Weeks use your preferred start day."
              />
              {load.active.length ? (
                <>
                  <Bars groups={load.deadlines} />
                  <p className="deadline-summary">
                    {load.thisWeek.length} due from today through week's end
                  </p>
                </>
              ) : (
                <p className="report-empty">No active tasks with deadlines to review.</p>
              )}
            </section>
            <section className="report-card">
              <ReportTitle
                title="Workspaces"
                info="Current tasks by workspace, based on your filters. Open includes both active and paused tasks."
              />
              <Bars groups={load.byWorkspace} />
              <div className="status-split">
                <span>
                  <b>{load.open.length}</b> Open ({load.active.length} active, {load.paused.length}{' '}
                  paused)
                </span>
                <span>
                  <b>{load.completed.length}</b> Completed
                </span>
              </div>
              <ReportTitle
                title="Overdue by priority"
                info="Active tasks past their due date or time, grouped by priority."
              />
              {load.overdue.length ? (
                <Bars groups={load.latePriorities} priorityLabels />
              ) : (
                <p className="report-empty">No overdue tasks.</p>
              )}
            </section>
            <section className="report-card">
              <ReportTitle
                title="Open task age"
                info="Days since each open task was created, even if reopened."
              />
              {load.open.length ? (
                <Bars groups={load.ages} />
              ) : (
                <p className="report-empty">No open tasks to group by age.</p>
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
