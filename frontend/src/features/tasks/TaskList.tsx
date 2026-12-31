import { CheckCheck, Inbox, Leaf } from 'lucide-react';
import type { Preferences, Task, TaskCounts } from '../../shared/contracts';
import TaskRow, { type TaskRowControls } from './TaskRow';
import Pagination from '../../shared/ui/Pagination';
import type { PaginationProps } from '../../shared/ui/Pagination';

interface TaskListProps extends PaginationProps, TaskRowControls {
  tasks: Task[];
  counts: TaskCounts;
  loading: boolean;
  loadFailed: boolean;
  onRetry: () => void;
  view: Preferences['default_view'];
  filtered: boolean;
  pending: string[];
  completing: string[];
}

const emptyStates = {
  failed: {
    title: "We couldn't load your tasks.",
    message: 'Check your connection and try again.',
  },
  filtered: {
    title: 'Nothing here just yet.',
    message: 'Try a different search or change your filters.',
  },
  today: {
    title: 'Nothing due today',
    message: 'Tasks due today will appear here.',
  },
  overdue: {
    title: 'Nothing overdue',
    message: 'Tasks overdue will appear here.',
  },
  completed: {
    title: 'Your small wins will live here.',
    message: 'Tasks completed will appear here.',
  },
  upcoming: {
    title: 'The horizon is clear.',
    message: 'Tasks due after today will appear here.',
  },
  all: {
    title: 'A little breathing room.',
    message: "You're all caught up. Make room for what's next.",
  },
  first: {
    title: 'Good things start with a small step.',
    message: 'Add your first task to get started.',
  },
};

export default function TaskList({
  tasks,
  counts,
  loading,
  loadFailed,
  onRetry,
  view,
  filtered,
  pending,
  completing,
  page,
  pageCount,
  onPageChange,
  ...rowControls
}: TaskListProps) {
  function emptyState() {
    if (loadFailed) return emptyStates.failed;
    if (filtered) return emptyStates.filtered;
    if (view === 'all' && !counts.all) return emptyStates.first;
    return emptyStates[view];
  }

  const { title, message } = emptyState();
  const EmptyIcon = loadFailed ? Inbox : view === 'completed' ? CheckCheck : Leaf;

  return (
    <>
      {loading ? (
        <div className="loading-state" role="status">
          <span>Gathering your tasks…</span>
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="skeleton-row" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      ) : loadFailed || tasks.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon">
            <EmptyIcon size={30} strokeWidth={1.3} />
          </span>
          <h2>{title}</h2>
          <p role={loadFailed ? 'status' : undefined}>{message}</p>
          {loadFailed && (
            <button className="button secondary" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      ) : (
        <ul className={`task-list task-list-${rowControls.preferences.list_density}`}>
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              {...rowControls}
              pending={pending.includes(task.id)}
              completing={completing.includes(task.id)}
            />
          ))}
        </ul>
      )}

      {!loading && !loadFailed && (
        <Pagination page={page} pageCount={pageCount} onPageChange={onPageChange} />
      )}
    </>
  );
}
