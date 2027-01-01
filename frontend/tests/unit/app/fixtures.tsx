import { beforeEach, expect, onTestFinished, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { api } from '../../../src/shared/api';
import { defaultPreferences } from '../../../src/shared/contracts';
import type { Task, TaskListQuery, TaskPage, Workspace } from '../../../src/shared/contracts';
import { selectTasks } from '../tasks';
import { keycloak, register, signIn } from '../../../src/shared/auth';

vi.mock('../../../src/shared/auth', () => ({
  keycloak: {
    authenticated: true,
    clearToken: vi.fn(),
    updateToken: vi.fn(),
    tokenParsed: {
      given_name: 'Alex',
      name: 'Alex Green',
      email: 'alex@example.com',
    },
  },
  signIn: vi.fn(),
  register: vi.fn(),
  signOut: vi.fn().mockResolvedValue(undefined),
}));
vi.mock(import('../../../src/shared/api'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, api: vi.mockObject(original.api) };
});

export const profile = { first_name: 'Alex', last_name: 'Green', email: 'alex@example.com' };

export const personalWorkspace: Workspace = {
  id: 'personal',
  name: 'Personal',
  color: 'terracotta',
  icon: 'home',
  is_primary: true,
  open_count: 1,
};
export const workWorkspace: Workspace = {
  id: 'work',
  name: 'Work',
  color: 'sage',
  icon: 'briefcase',
  is_primary: false,
  open_count: 1,
};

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
  id: 'one',
  workspace_id: 'personal',
  title: 'Plan a quiet morning',
  description: 'Tea and a little reading',
  completed: false,
  priority: 'high',
  due_date: '2099-01-01',
  created_at: '2026-10-31T12:00:00Z',
  updated_at: '2026-10-31T12:00:00Z',
};
export const done: Task = {
  ...task,
  id: 'two',
  title: 'Read a chapter',
  description: '',
  completed: true,
  priority: 'low',
  due_date: null,
};

export function taskCheckboxes() {
  return screen.getAllByRole('checkbox', { name: /^Mark .* as (active|completed)$/ });
}

export function taskPage(tasks: Task[], options: TaskListQuery = {}): TaskPage {
  const today = options.today || '2026-11-01';
  const rows = tasks.map((task) =>
    !task.completed && !task.paused && task.due_date && task.due_date < today
      ? { ...task, overdue: true }
      : task,
  );
  const items = selectTasks(rows, {
    view: 'all',
    status: 'all',
    priority: [],
    query: '',
    ...options,
    today,
  });
  const open = rows.filter((task) => !task.completed);
  const active = open.filter((task) => !task.paused);
  const page = options.page || 1;
  const pageSize = options.page_size || 25;
  return {
    items: items.slice((page - 1) * pageSize, page * pageSize),
    total: items.length,
    page,
    page_size: pageSize,
    counts: {
      all: tasks.length,
      open: open.length,
      active: active.length,
      paused: open.length - active.length,
      completed: tasks.length - open.length,
      upcoming: active.filter((task) => task.due_date && task.due_date > today).length,
      overdue: active.filter((task) => task.overdue).length,
      due_today: active.filter((task) => task.due_date === today).length,
    },
  };
}

export function taskPages() {
  return within(screen.getByRole('navigation', { name: 'Task pages' }));
}

export function workspaceOption(name: RegExp) {
  return within(screen.getByRole('group', { name: 'Your workspaces' })).getByRole('button', {
    name,
  });
}

export function pageButton(name: string) {
  return taskPages().getByRole('button', { name });
}

export function pagedTasks(count: number, completed = false) {
  return Array.from({ length: count }, (_, index) => ({
    ...task,
    id: String(index),
    title: `Paged task ${index}`,
    due_date: null,
    description: '',
    completed,
  }));
}

export async function renderLoadedApp() {
  await act(async () => {
    render(<App />);
  });
}

export async function renderTaskList(title = task.title) {
  await renderLoadedApp();
  expect(screen.getByRole('button', { name: title })).toBeVisible();
}

export async function renderDailyCompletions() {
  await renderLoadedApp();
  expect(screen.getByRole('heading', { name: 'Daily completions' })).toBeVisible();
}

export async function openAccount(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText(/^Your account(?:,|$)/));
  await user.click(screen.getByRole('link', { name: 'Manage account' }));
}

export function mockSessionRevocation() {
  vi.mocked(keycloak.clearToken).mockImplementationOnce(async () => {
    keycloak.authenticated = false;
    keycloak.onAuthLogout?.();
  });
}

export function mockPreferenceSave() {
  vi.mocked(api.savePreferences).mockImplementation(async (data) => ({
    ...defaultPreferences,
    ...data,
  }));
}

export function serveTasks(tasks: Task[]) {
  vi.mocked(api.taskCounts).mockImplementation(async (_signal, workspace, today) => ({
    counts: taskPage(
      tasks.filter((task) => task.workspace_id === workspace),
      { today },
    ).counts,
  }));
  vi.mocked(api.list).mockImplementation(async (_signal, options) =>
    taskPage(
      tasks.filter((task) => !options?.workspace_id || task.workspace_id === options.workspace_id),
      options,
    ),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(keycloak.updateToken).mockResolvedValue(true);
  vi.mocked(register).mockResolvedValue(undefined);
  vi.mocked(signIn).mockResolvedValue(undefined);
  vi.mocked(api.tags).mockResolvedValue([]);
  vi.mocked(api.account).mockResolvedValue(profile);
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace]);
  keycloak.authenticated = true;
  window.history.replaceState(null, '', '/');
  serveTasks([task, done]);
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    week_starts_on: 'monday',
  });
});

export function freezeDate(instant: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date(instant));
}
