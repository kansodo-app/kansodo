import type { Task, TaskListQuery, TaskPage } from '../../src/shared/contracts';

export const task: Task = {
  completed_at: null,
  series_id: null,
  tag_ids: [],
  due_time: null,
  paused: false,
  resume_on: null,
  recurrence: null,
  scheduled_date: null,
  anchor_day: null,
  id: 'task',
  workspace_id: 'personal',
  title: 'Read a book',
  description: 'Chapter one',
  priority: 'high',
  due_date: '2026-11-02',
  completed: false,
  created_at: '2026-11-01T12:00:00Z',
  updated_at: '2026-11-01T12:00:00Z',
};

export const occurrence = {
  ...task,
  scheduled_date: task.due_date,
  anchor_day: 2,
  recurrence: {
    overdue: 'skip',
    use_working_days: false,
    months: [],
    days_before_end: null,
    monthly_weekday: null,
    month_days: [],
    frequency: 'day',
    interval: 1,
    mode: 'fixed',
    weekdays: [],
    last_day: false,
    remaining: 3,
    until: null,
  },
} satisfies Task;

export const emptyPage: TaskPage = {
  items: [],
  total: 0,
  page: 1,
  page_size: 25,
  counts: {
    all: 0,
    open: 0,
    active: 0,
    paused: 0,
    completed: 0,
    upcoming: 0,
    overdue: 0,
    due_today: 0,
  },
};

type TaskSelection = Required<
  Pick<TaskListQuery, 'view' | 'status' | 'priority' | 'query' | 'today'>
>;

// Fixtures supply the server's display order. The API tests check sort parameters.
export function selectTasks(tasks: readonly Task[], selection: TaskSelection): Task[] {
  const { view, status, priority, today } = selection;
  const query = selection.query.toLowerCase().trim();

  return tasks.filter((task) => {
    if (view === 'upcoming' && (task.completed || !task.due_date || task.due_date <= today))
      return false;
    if (view === 'today' && (task.completed || task.due_date !== today)) return false;
    if (view === 'overdue' && !task.overdue) return false;
    if (view === 'completed' && !task.completed) return false;
    if (view === 'all') {
      const state = task.completed ? 'completed' : task.paused ? 'paused' : 'active';
      if (status === 'open' ? task.completed : status !== 'all' && status !== state) return false;
    } else if (view !== 'completed' && task.paused) return false;
    return (
      (!priority.length || priority.includes(task.priority)) &&
      `${task.title} ${task.description}`.toLowerCase().includes(query)
    );
  });
}
