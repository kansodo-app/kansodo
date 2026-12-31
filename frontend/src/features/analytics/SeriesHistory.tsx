import { useCallback } from 'react';
import { historyPageSize } from '../../shared/contracts';
import { api } from '../../shared/api';
import type { Preferences, SeriesPerformance } from '../../shared/contracts';
import { formatDate, formatTime, formatTimestamp } from '../../shared/dates';
import Modal from '../../shared/ui/Modal';
import { useDialogPage } from '../../shared/ui/Pagination';
import type { Period } from './metrics';

const labels: Record<string, string> = {
  created: 'Created',
  generated: 'Occurrence generated',
  completed: 'Completed',
  skipped: 'Skipped',
  missed: 'Missed',
  paused: 'Paused',
  resumed: 'Resumed',
  schedule_changed: 'Schedule changed',
  stopped: 'Stopped repeating',
  deleted: 'Deleted',
  rescheduled: 'Rescheduled',
  reopened: 'Reopened',
};

export default function SeriesHistory({
  series,
  query,
  period,
  preferences,
  onClose,
}: {
  series: SeriesPerformance;
  query: string;
  period: Period;
  preferences: Preferences;
  onClose: () => void;
}) {
  const load = useCallback(
    (page: number, signal: AbortSignal) =>
      api.seriesHistory(query, series.id, period.start, period.end, page, signal),
    [series.id, query, period.start, period.end, preferences.timezone],
  );
  const { data, error, list, pagination } = useDialogPage(
    load,
    historyPageSize,
    "We couldn't load the series history.",
    'Series history pages',
  );
  const date = (day: string, time?: string | null) =>
    formatDate(day, preferences.date_format) +
    (time ? ' ' + formatTime(time, preferences.time_format) : '');
  return (
    <Modal
      closeFooter
      title="Series history"
      description={series.title || 'Deleted series'}
      busy={false}
      error={error}
      onClose={onClose}
    >
      <div className="editor-fields modal-results" ref={list}>
        {!data && !error && <p role="status">Loading history…</p>}
        {data?.total === 0 && <p className="field-label">No events in the selected period.</p>}
        {data?.items.map((row, index) => (
          <div className="field-control" key={index}>
            <span>
              <strong>{labels[row.kind] || row.kind}</strong>
              <small>
                {row.kind === 'missed' && row.due_date
                  ? date(row.due_date, row.due_time)
                  : formatTimestamp(row.occurred_at, preferences)}
              </small>
              {row.kind !== 'missed' && row.due_date && (
                <small>
                  Due{' '}
                  {row.previous_due &&
                    (row.previous_due !== row.due_date || row.previous_due_time !== row.due_time) &&
                    date(row.previous_due, row.previous_due_time) + ' → '}
                  {date(row.due_date, row.due_time)}
                </small>
              )}
            </span>
          </div>
        ))}
        {pagination}
      </div>
    </Modal>
  );
}
