import type { Todo, TodoListOptions, TodoPage } from '../../src/shared/contracts';

export const todo: Todo = {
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
  ...todo,
  scheduled_date: todo.due_date,
  anchor_day: 2,
  recurrence: {
    frequency: 'day',
    interval: 1,
    mode: 'fixed',
    weekdays: [],
    last_day: false,
    remaining: 3,
    until: null,
  },
} satisfies Todo;

export const emptyPage: TodoPage = {
  items: [],
  total: 0,
  page: 1,
  page_size: 25,
  counts: {
    all: 0,
    active: 0,
    completed: 0,
    upcoming: 0,
    overdue: 0,
    due_today: 0,
  },
};

type TaskSelection = Required<
  Pick<TodoListOptions, 'view' | 'filter' | 'priority' | 'query' | 'today'>
>;

// Fixtures supply the server's display order. The API tests check sort parameters.
export function selectTodos(todos: readonly Todo[], selection: TaskSelection): Todo[] {
  const { view, filter, priority, today } = selection;
  const query = selection.query.toLowerCase().trim();

  return todos.filter((todo) => {
    if (view === 'upcoming' && (todo.completed || !todo.due_date || todo.due_date <= today))
      return false;
    if (view === 'today' && (todo.completed || todo.due_date !== today)) return false;
    if (view === 'overdue' && (todo.completed || !todo.due_date || todo.due_date >= today))
      return false;
    if (view === 'completed' && !todo.completed) return false;
    if (view === 'all' && filter !== 'all' && todo.completed !== (filter === 'completed'))
      return false;
    return (
      (!priority.length || priority.includes(todo.priority)) &&
      `${todo.title} ${todo.description}`.toLowerCase().includes(query)
    );
  });
}
