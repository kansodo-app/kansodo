import { useCallback } from 'react';
import TaskResult, { type EditTaskFromResults, useTaskOpener } from '../tasks/TaskResult';
import { historyPageSize } from '../../shared/contracts';
import { api } from '../../shared/api';
import type { Preferences, Workspace } from '../../shared/contracts';
import { activityClock, formatDate } from '../../shared/dates';
import Modal from '../../shared/ui/Modal';
import { useDialogPage } from '../../shared/ui/Pagination';

interface Props {
  query: string;
  day: string;
  hourStart?: string;
  preferences: Preferences;
  workspaces: Workspace[];
  onClose: () => void;
  onEdit: EditTaskFromResults;
}

export default function DailyCompletions({
  query,
  day,
  hourStart,
  preferences,
  workspaces,
  onClose,
  onEdit,
}: Props) {
  const opener = useTaskOpener((task) => onEdit(task, onClose));
  const load = useCallback(
    (page: number, signal: AbortSignal) => api.completions(query, day, page, signal),
    [query, day, preferences.timezone],
  );
  const { data, error, list, pagination } = useDialogPage(
    load,
    historyPageSize,
    "We couldn't load your completed tasks.",
    hourStart ? 'Hourly completion pages' : 'Daily completion pages',
  );

  const time = activityClock(preferences.timezone, preferences.time_format, 'short');
  return (
    <Modal
      closeFooter
      title={hourStart ? 'Hourly completions' : 'Daily completions'}
      description={
        <span className="modal-summary">
          <span>
            {formatDate(day, preferences.date_format)} ·{' '}
            {hourStart ? time.format(new Date(hourStart)) : preferences.timezone}
          </span>
          {data && data.total > 0 && (
            <span>
              {data.total} {data.total === 1 ? 'completion' : 'completions'}
            </span>
          )}
        </span>
      }
      busy={opener.busy}
      error={error || opener.error}
      onDismissError={data ? opener.dismiss : undefined}
      onClose={onClose}
    >
      <div className="editor-fields modal-results" ref={list}>
        {!data && !error && <p role="status">Loading completions…</p>}
        {data?.total === 0 && (
          <p className="field-label">
            No completions {hourStart ? 'during this hour' : 'on this day'}.
          </p>
        )}
        {data?.items.map((row, i) => {
          const workspace = workspaces.find((w) => w.id === row.workspace_id);
          return (
            <TaskResult key={i} id={row.id} opener={opener}>
              <strong>{row.title ?? 'Deleted task'}</strong>
              <small>
                {time.format(new Date(row.occurred_at))}
                {workspace && ' · ' + workspace.name}
              </small>
            </TaskResult>
          );
        })}
        {pagination}
      </div>
    </Modal>
  );
}
