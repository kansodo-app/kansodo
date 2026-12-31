import { CalendarDays, CheckCheck, ListTodo as TaskListIcon } from 'lucide-react';
import { useRef } from 'react';
import type { ComponentProps } from 'react';
import type { Workspace } from '../../shared/contracts';
import { formatDate } from '../../shared/dates';
import { countFilters } from './TaskFilters';
import TaskList from './TaskList';
import TaskToolbar, { type TaskToolbarProps } from './TaskToolbar';

const overviewStats = [
  {
    label: 'Open tasks',
    count: 'open',
    caption: (total: number) => (total === 1 ? 'task to make your own' : 'tasks to make your own'),
    color: 'green',
    Icon: TaskListIcon,
  },
  {
    label: 'Due today',
    count: 'due_today',
    caption: () => 'a little focus for today',
    color: 'sand',
    Icon: CalendarDays,
  },
  {
    label: 'Completed',
    count: 'completed',
    caption: (total: number) =>
      total === 1 ? 'small win, well earned' : 'small wins, well earned',
    color: 'lavender',
    Icon: CheckCheck,
  },
] as const;

interface Props extends Omit<ComponentProps<typeof TaskList>, 'filtered'> {
  firstName: string;
  workspace?: Workspace;
  toolbar: TaskToolbarProps;
}

export default function TaskPage({ firstName, workspace, toolbar, ...list }: Props) {
  const { view, preferences, today, loading, loadFailed, counts } = list;
  const filterCount = countFilters(toolbar.taskFilters);
  const taskSection = useRef<HTMLElement>(null);
  function returnToList() {
    taskSection.current?.focus({ preventScroll: true });
    taskSection.current?.scrollIntoView?.({ block: 'start' });
  }

  const taskHeading = {
    all: {
      title: 'Your tasks. Your pace.',
      description: `Hello, ${firstName}. Let's make room for what matters.`,
    },
    today: { title: 'Today', description: 'Your active tasks due today.' },
    upcoming: {
      title: 'Good things take a little planning.',
      description: 'Your active tasks due after today.',
    },
    overdue: { title: 'Overdue', description: 'Active tasks past their due date or time.' },
    completed: {
      title: "Look how far you've come.",
      description: 'Every checked box is a step forward.',
    },
  }[view];

  return (
    <>
      <div className="page-heading">
        <div>
          {workspace && <p className="workspace-eyebrow">{workspace.name}</p>}
          <h1>{taskHeading.title}</h1>
          <p>{taskHeading.description}</p>
        </div>
        <div className="today-label">
          <CalendarDays size={15} />
          {formatDate(today, preferences.date_format)}
        </div>
      </div>
      <section className="overview" aria-label="Your task overview">
        {overviewStats.map(({ label, count, caption, color, Icon }) => (
          <div key={count} className="overview-item">
            <span className={`stat-icon ${color}`}>
              <Icon size={19} />
            </span>
            <div>
              <span className="stat-label">{label}</span>
              <strong>
                {loading || loadFailed ? '—' : counts[count]}
                <span>{caption(counts[count])}</span>
              </strong>
            </div>
          </div>
        ))}
      </section>

      <section className="tasks-section" aria-label="Your tasks" ref={taskSection} tabIndex={-1}>
        <TaskToolbar
          {...toolbar}
          preferences={preferences}
          today={today}
          loading={loading}
          loadFailed={loadFailed}
          filterCount={filterCount}
        />
        <TaskList
          {...list}
          filtered={!!toolbar.query || filterCount > 0}
          onPageChange={(next) => {
            list.onPageChange(next);
            returnToList();
          }}
        />
      </section>
    </>
  );
}
