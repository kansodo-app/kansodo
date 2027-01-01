import {
  personalWorkspace,
  workWorkspace,
  task,
  done,
  taskPage,
  renderTaskList,
  openAccount,
  mockPreferenceSave,
  serveTasks,
  freezeDate,
} from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { api } from '../../../src/shared/api';
import { defaultPreferences } from '../../../src/shared/contracts';
import type { TaskPage } from '../../../src/shared/contracts';
import { deferred } from '../setup';

it('preserves controls and focus while revalidating after window focus returns', async () => {
  render(<App />);
  const newTask = screen.getByRole('button', { name: /^New task$/ });
  await waitFor(() => expect(newTask).toBeEnabled());
  vi.mocked(api.workspaces).mockReturnValueOnce(new Promise(() => {}));
  vi.mocked(api.preferences).mockReturnValueOnce(new Promise(() => {}));
  vi.mocked(api.list).mockReturnValueOnce(new Promise(() => {}));
  newTask.focus();
  fireEvent.focus(window);
  await waitFor(() => expect(api.workspaces).toHaveBeenCalledTimes(2));
  expect(api.preferences).toHaveBeenCalledTimes(2);
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(newTask).toBeEnabled();
  expect(newTask).toHaveFocus();
  expect(screen.getByRole('button', { name: task.title })).toBeInTheDocument();
});

it('keeps sidebar counts visible until the next task view loads', async () => {
  const user = userEvent.setup();
  freezeDate('2026-11-01T12:00:00Z');
  await renderTaskList();
  const navigation = within(screen.getByRole('navigation', { name: 'Task views' }));
  const next = deferred<TaskPage>();
  vi.mocked(api.list).mockReturnValueOnce(next.promise);

  await user.click(navigation.getByRole('button', { name: 'Today 0' }));
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(navigation.getByRole('button', { name: 'Today 0' })).toBeVisible();
  expect(navigation.getByRole('button', { name: 'Upcoming 1' })).toBeVisible();

  await act(async () => next.resolve(taskPage([{ ...task, due_date: '2026-11-01' }, done])));
  expect(navigation.getByRole('button', { name: 'Today 1' })).toBeVisible();
  expect(navigation.getByRole('button', { name: 'Upcoming 0' })).toBeVisible();
});

it('keeps the task badges visible while visiting account settings', async () => {
  const user = userEvent.setup();
  freezeDate('2026-11-01T12:00:00Z');
  await renderTaskList();
  const navigation = within(screen.getByRole('navigation', { name: 'Task views' }));
  function expectBadges() {
    const counts = { 'My tasks': 1, Today: 0, Upcoming: 1, Overdue: 0, Completed: 1 };
    for (const [label, count] of Object.entries(counts)) {
      const button = navigation.getByRole('button', { name: `${label} ${count}` });
      expect(within(button).getByText(String(count))).toBeVisible();
    }
  }

  expectBadges();
  await openAccount(user);
  expectBadges();
  expect(api.list).toHaveBeenCalledOnce();
  await user.click(navigation.getByRole('button', { name: 'My tasks 1' }));
  expectBadges();
  expect(api.list).toHaveBeenCalledTimes(2);
});

it('refreshes task badges when the workspace total changes in account settings', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  await openAccount(user);
  vi.mocked(api.workspaces).mockResolvedValue([{ ...personalWorkspace, open_count: 0 }]);
  serveTasks([done]);
  await act(async () => fireEvent.focus(window));
  expect(screen.getByRole('button', { name: 'My tasks 0' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Upcoming 0' })).toBeVisible();
  expect(api.list).toHaveBeenCalledOnce();
});

it('previews sidebar choices immediately and remembers counts for hidden views', async () => {
  const user = userEvent.setup();
  mockPreferenceSave();
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const nav = within(screen.getByRole('navigation', { name: 'Task views' }));
  const completed = screen.getByLabelText('Show Completed in sidebar');
  const count = screen.getByLabelText('Show task count for Completed');
  expect(count).toBeChecked();
  await user.click(completed);
  expect(count).toBeDisabled();
  expect(count).not.toBeChecked();
  await user.click(screen.getByLabelText('Show Analytics in sidebar'));
  await user.click(screen.getByLabelText('Show task count for My tasks'));
  expect(nav.getByRole('button', { name: 'My tasks' })).toBeVisible();
  expect(nav.queryByRole('button', { name: /Completed|Analytics/ })).toBeNull();
  expect(api.savePreferences).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  await screen.findByText('Preferences saved.');
  expect(api.savePreferences).toHaveBeenCalledWith({
    hidden_sidebar_views: ['completed', 'analytics'],
    hidden_task_counts: ['all'],
  });
  expect(nav.queryByRole('button', { name: /Completed|Analytics/ })).toBeNull();
  expect(nav.getByRole('button', { name: 'My tasks' })).toHaveTextContent(/^My tasks$/);
  await user.click(completed);
  expect(count).toBeChecked();
  expect(nav.getByRole('button', { name: 'Completed 1' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(nav.queryByRole('button', { name: /Completed/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.click(screen.getByLabelText('Show Completed in sidebar'));
  for (const label of ['Completed', 'Upcoming', 'Today', 'Overdue']) {
    await user.click(screen.getByLabelText(`Show ${label} in sidebar`));
  }
  expect(screen.getByLabelText('Show My tasks in sidebar')).toBeDisabled();
});

it('pauses tasks on the account page, reuses preferences, and fetches fresh tasks on return', async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, '', '/account');
  mockPreferenceSave();
  render(<App />);
  await screen.findByLabelText('Email');
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await screen.findByLabelText('Default priority');
  expect(api.list).not.toHaveBeenCalled();
  expect(api.preferences).toHaveBeenCalledTimes(1);
  await user.selectOptions(screen.getByLabelText('Default priority'), 'high');
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  await screen.findByText('Preferences saved.');
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  expect(screen.getByLabelText('Default priority')).toHaveValue('high');
  expect(api.preferences).toHaveBeenCalledTimes(1);
  expect(api.list).not.toHaveBeenCalled();
  const updated = { ...task, title: 'Changed in another tab' };
  serveTasks([updated]);
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  await screen.findByRole('button', { name: updated.title });
  expect(api.list).toHaveBeenCalledTimes(1);
});

it('refreshes preferences and workspaces after another tab saves while account tasks stay paused', async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, '', '/account');
  render(<App />);
  await screen.findByLabelText('Email');
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await screen.findByLabelText('Default priority');
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    default_priority: 'high',
  });
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  fireEvent(
    window,
    new StorageEvent('storage', {
      key: 'kansodo.workspace.current.preferences',
      newValue: 'changed',
    }),
  );
  await waitFor(() => expect(screen.getByLabelText('Default priority')).toHaveValue('high'));
  expect(api.preferences).toHaveBeenCalledTimes(2);
  expect(api.workspaces).toHaveBeenCalledTimes(2);
  expect(api.list).not.toHaveBeenCalled();
  expect(screen.getByRole('option', { name: 'Work' })).toBeInTheDocument();
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    default_priority: 'low',
  });
  fireEvent.focus(window);
  await waitFor(() => expect(screen.getByLabelText('Default priority')).toHaveValue('low'));
  expect(api.list).not.toHaveBeenCalled();
});

it('aborts in-flight tasks when account settings opens and ignores their late response', async () => {
  const user = userEvent.setup();
  const { promise, resolve: finish } = deferred<TaskPage>();
  vi.mocked(api.list).mockReturnValueOnce(promise);
  render(<App />);
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  const signal = vi.mocked(api.list).mock.calls[0][0];
  await openAccount(user);
  expect(signal?.aborted).toBe(true);
  const stale = { ...task, title: 'Before opening settings' };
  await act(async () => finish(taskPage([stale])));
  expect(screen.getByRole('heading', { name: 'Your account' })).toBeInTheDocument();
  const reload = deferred<TaskPage>();
  vi.mocked(api.list).mockReturnValueOnce(reload.promise);
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(screen.queryByText(stale.title)).toBeNull();
  await act(async () => reload.resolve(taskPage([task])));
  expect(screen.getByRole('button', { name: task.title })).toBeVisible();
  expect(api.list).toHaveBeenCalledTimes(2);
});

it('refreshes once when visibility and focus return together', async () => {
  await renderTaskList();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
  fireEvent(document, new Event('visibilitychange'));
  fireEvent.focus(window);
  await act(async () => {});
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.preferences).toHaveBeenCalledTimes(2);
  expect(api.workspaces).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(2000);
  await act(async () => fireEvent.focus(window));
  expect(api.list).toHaveBeenCalledTimes(3);
});

it('keeps tasks accessible when the browser cannot use the saved timezone', async () => {
  vi.mocked(api.preferences).mockResolvedValue({ ...defaultPreferences, timezone: 'Factory' });
  await renderTaskList();
  expect(screen.getByRole('alert').textContent).toBe(
    "We couldn't use your saved timezone, so we're showing times in UTC. Choose another timezone in Preferences.",
  );
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss warning' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.savePreferences).not.toHaveBeenCalled();
});

it('loads badges without task rows on a direct account visit', async () => {
  window.history.replaceState(null, '', '/account');
  render(<App />);
  await screen.findByRole('button', { name: /Switch workspace, current: Personal/ });
  expect(api.list).not.toHaveBeenCalled();
  const myTasks = screen.getByRole('button', { name: /^My tasks/ });
  expect(myTasks).toHaveAccessibleName('My tasks 1');
  expect(await screen.findByRole('button', { name: 'Today 0' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Completed 1' })).toBeVisible();
  expect(api.taskCounts).toHaveBeenCalledOnce();
  fireEvent.click(myTasks);
  expect(await screen.findByRole('button', { name: 'Today 0' })).toBeVisible();
});

it('uses the new local day immediately when a suspended tab regains focus', async () => {
  freezeDate('2026-11-02T04:59:59Z');
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    timezone: 'America/New_York',
  });
  await renderTaskList();
  expect(vi.mocked(api.list).mock.lastCall?.[1]?.today).toBe('2026-11-01');
  vi.setSystemTime(new Date('2026-11-02T05:00:01Z'));
  await act(async () => fireEvent.focus(window));
  expect(vi.mocked(api.list).mock.lastCall?.[1]?.today).toBe('2026-11-02');
});

it('refreshes due counts after editing a tagged task in settings', async () => {
  const user = userEvent.setup();
  vi.mocked(api.tags).mockResolvedValue([{ id: 't', name: 'Book', color: 'sage', task_count: 1 }]);
  vi.mocked(api.taggedTasks).mockResolvedValue({
    page: 1,
    page_size: 10,
    total: 1,
    items: [{ ...task, workspace: 'Personal', paused: false }],
  });
  vi.mocked(api.task).mockResolvedValue(task);
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Tags' }));
  await user.click(screen.getByRole('button', { name: 'View 1 task tagged Book' }));
  await user.click(await screen.findByText(task.title));
  await user.clear(await screen.findByLabelText('Due date'));
  serveTasks([{ ...task, due_date: null }, done]);
  await user.click(screen.getByText('Save changes'));
  await screen.findByText('Task updated.');
  expect(await screen.findByRole('button', { name: 'Upcoming 0' })).toBeVisible();
  expect(api.list).toHaveBeenCalledOnce();
});

it('keeps the preferences draft and leave guard when a background refresh fails', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('Default priority'), 'high');
  vi.mocked(api.preferences).mockRejectedValueOnce(new Error('Offline'));
  await act(async () => fireEvent.focus(window));
  expect(screen.getByLabelText('Default priority')).toHaveValue('high');
  const warning = screen.getByRole('alert');
  expect(warning).toHaveTextContent("We couldn't refresh your preferences.");
  await user.click(within(warning).getByRole('button', { name: 'Dismiss warning' }));
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByLabelText('Default priority')).toHaveValue('high');
});

it('uses the refreshed workspace total when the sidebar counts request fails', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  await openAccount(user);
  expect(screen.getByRole('button', { name: 'My tasks 1' })).toBeVisible();
  vi.mocked(api.workspaces).mockResolvedValue([{ ...personalWorkspace, open_count: 0 }]);
  vi.mocked(api.taskCounts).mockRejectedValueOnce(new Error('Offline'));
  await act(async () => fireEvent.focus(window));
  expect(screen.getByRole('button', { name: 'My tasks 0' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Upcoming' })).toBeVisible();
  const next = deferred<TaskPage>();
  vi.mocked(api.list).mockReturnValueOnce(next.promise);
  await user.click(screen.getByRole('button', { name: 'My tasks 0' }));
  expect(screen.getByText('Gathering your tasks…')).toBeVisible();
  await act(async () => next.resolve(taskPage([done])));
  expect(screen.getByRole('button', { name: 'Upcoming 0' })).toBeVisible();
});

it('defers hidden deadline and storage refreshes until the tab becomes visible', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-01T23:59:50Z'));
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.mocked(api.list).mockResolvedValueOnce({ ...taskPage([task]), refresh_after: 5 });
  await renderTaskList();
  hidden.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  fireEvent(window, new StorageEvent('storage', { key: 'kansodo.workspace.current.preferences' }));
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(api.list).toHaveBeenCalledOnce();
  expect(api.preferences).toHaveBeenCalledOnce();
  hidden.mockReturnValue(false);
  await act(async () => fireEvent(document, new Event('visibilitychange')));
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.list).mock.lastCall?.[1]?.today).toBe('2026-11-02');
  expect(api.preferences).toHaveBeenCalledTimes(2);
});
