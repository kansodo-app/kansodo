import { useState } from 'react';
import type { Preferences, SeriesPerformance } from '../../shared/contracts';
import { formatChartPercent } from '../../shared/ui/TrendChart';
import SearchSelect from '../../shared/ui/SearchSelect';
import type { Period } from './metrics';
import SeriesHistory from './SeriesHistory';
import { ReportTitle } from './AnalyticsInfo';

const activityLabels = [
  ['generated', 'Generated occurrences'],
  ['paused', 'Pauses'],
  ['resumed', 'Resumptions'],
  ['schedule_changed', 'Schedule changes'],
  ['stopped', 'Stopped'],
] as const;

function percent(value: number, total: number) {
  return total ? formatChartPercent((100 * value) / total, 1).replace('.0%', '%') : '—';
}

export default function RecurringReport({
  series,
  query,
  period,
  preferences,
}: {
  series: SeriesPerformance[];
  query: string;
  period: Period;
  preferences: Preferences;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const [id, setId] = useState('');
  const selected = series.find((s) => s.id === id);
  const rows = selected ? [selected] : series;
  const total = (key: keyof Omit<SeriesPerformance, 'id' | 'title' | 'state'>) =>
    rows.reduce((n, row) => n + row[key], 0);
  const completed = total('completed');
  const skipped = total('skipped');
  const missed = total('missed');
  const outcomes = completed + skipped + missed;
  const width = (count: number) => (100 * count) / (outcomes || 1) + '%';
  const active = series.filter((s) => s.state === 'active').length;
  const paused = series.filter((s) => s.state === 'paused').length;
  const choices = [...series].sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''));
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const s of choices) {
    if (s.title && names.has(s.title)) duplicates.add(s.title);
    if (s.title) names.add(s.title);
  }
  return (
    <section aria-label="Recurring task performance">
      <div className="report-section">
        <h2>Recurring tasks</h2>
        <span>
          Now · {active} active · {paused} paused
        </span>
      </div>
      {!series.length ? (
        <p className="report-card report-empty">No recurring tasks match these filters.</p>
      ) : (
        <>
          <div className="editor-fields series-picker">
            <SearchSelect
              label="Series"
              listLabel="Series"
              value={selected?.id ?? ''}
              onChange={setId}
              options={[
                { value: '', label: 'All series' },
                ...choices.map((s, i) => {
                  const suffix = !s.title || duplicates.has(s.title) ? ` (${i + 1})` : '';
                  return {
                    value: s.id,
                    label: `${s.title || 'Deleted series'}${suffix} · ${s.state}`,
                  };
                }),
              ]}
            />
          </div>
          <div className="report-grid">
            <section className="report-card">
              <ReportTitle
                title="Consistency"
                info="How often you complete recurring tasks. Skips and misses lower your score. Paused days don't count."
              />
              <div className="consistency-value">
                <strong>{percent(completed, outcomes)}</strong>
                <span>
                  {outcomes ? `${completed} of ${outcomes} completed` : 'No outcomes yet'}
                </span>
              </div>
              <div className="bar-track consistency-bar" aria-hidden="true">
                <i style={{ width: width(completed) }} />
                <i style={{ width: width(skipped) }} />
                <i style={{ width: width(missed) }} />
              </div>
              <dl className="report-stats series-outcomes">
                <div>
                  <dt>Completed</dt>
                  <dd>{completed}</dd>
                </div>
                <div>
                  <dt>Skipped</dt>
                  <dd>{skipped}</dd>
                </div>
                <div>
                  <dt>Missed</dt>
                  <dd>{missed}</dd>
                </div>
                <div>
                  <dt>On time</dt>
                  <dd>{percent(total('on_time'), completed)}</dd>
                </div>
                {selected && (
                  <>
                    <div>
                      <dt>Streak at period end</dt>
                      <dd>{selected.streak}</dd>
                    </div>
                    <div>
                      <dt>Longest streak in period</dt>
                      <dd>{selected.longest}</dd>
                    </div>
                  </>
                )}
              </dl>
            </section>
            <section className="report-card">
              <ReportTitle
                title="Series activity"
                info="Events in the selected period. Automatic repeats are counted here separately from tasks you created."
              />
              <dl className="report-stats">
                {activityLabels.map(([key, label]) => (
                  <div key={key}>
                    <dt>{label}</dt>
                    <dd>{total(key)}</dd>
                  </div>
                ))}
              </dl>
              {selected && (
                <button
                  className="button secondary history-button"
                  onClick={() => setShowHistory(true)}
                >
                  View series history
                </button>
              )}
              {selected && showHistory && (
                <SeriesHistory
                  key={preferences.timezone}
                  series={selected}
                  query={query}
                  period={period}
                  preferences={preferences}
                  onClose={() => setShowHistory(false)}
                />
              )}
              {!selected && (
                <p className="deadline-summary">
                  Choose a series to see its streaks for this period.
                </p>
              )}
            </section>
          </div>
        </>
      )}
    </section>
  );
}
