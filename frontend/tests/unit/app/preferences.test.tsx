import {
  personalWorkspace,
  workWorkspace,
  task,
  done,
  workspaceOption,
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
import type { Preferences } from '../../../src/shared/contracts';
import { keycloak } from '../../../src/shared/auth';
import { deferred } from '../setup';

it('keeps the startup theme until preferences arrive and clears it on logout', async () => {
  const request = deferred<Preferences>();
  vi.mocked(api.preferences).mockReturnValueOnce(request.promise);
  const root = document.documentElement;
  root.dataset.theme = 'dark';
  render(<App />);
  expect(root.dataset.theme).toBe('dark');
  await act(async () => request.resolve({ ...defaultPreferences, theme: 'system' }));
  expect(root.dataset.theme).toBe('system');
  expect(sessionStorage.getItem('kansodo.theme')).toBe('system');
  act(() => keycloak.onAuthLogout?.());
  expect(root.dataset.theme).toBe('light');
  expect(sessionStorage.getItem('kansodo.theme')).toBeNull();
});

it('immediately applies all calendar preferences saved from the account page', async () => {
  const user = userEvent.setup();
  freezeDate('2026-11-01T00:30:00Z');
  serveTasks([{ ...task, due_date: '2026-10-31' }]);
  mockPreferenceSave();
  await renderTaskList();
  expect(document.querySelector('.due-date')).toHaveClass('overdue');
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const timezone = await screen.findByRole('combobox', { name: 'Timezone' });
  await user.click(timezone);
  await user.paste('los angeles');
  await user.keyboard('{Enter}');
  await user.selectOptions(screen.getByLabelText('Appearance'), 'dark');
  await user.selectOptions(screen.getByLabelText('Date format'), 'DD/MM/YYYY');
  await user.selectOptions(screen.getByLabelText('Week starts on'), 'sunday');
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  await screen.findByText('Preferences saved.');
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(sessionStorage.getItem('kansodo.theme')).toBe('dark');
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(document.querySelector('.today-label')).toHaveTextContent('31/10/2026');
  expect(document.querySelector('.due-date')).not.toHaveClass('overdue');
  expect(document.querySelector('.due-date')).toHaveTextContent('Today');
  await user.click(screen.getByRole('button', { name: `Edit ${task.title}` }));
  expect(screen.getByLabelText(/Due date/)).toHaveValue('31/10/2026');
  await user.click(screen.getByRole('button', { name: 'Choose due date' }));
  expect(screen.getAllByRole('columnheader')[0]).toHaveAccessibleName('Sunday');
});

it('loads compact tasks with hidden previews while preserving descriptions in the editor', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    list_density: 'compact',
    show_description_preview: false,
  });
  await renderTaskList();
  expect(document.querySelector('.task-list')).toHaveClass('task-list-compact');
  expect(screen.queryByText(task.description)).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: `Edit ${task.title}` }));
  expect(screen.getByLabelText('Description')).toHaveValue(task.description);
});

it('immediately applies saved list appearance across workspaces', async () => {
  const user = userEvent.setup();
  const workTask = { ...task, id: 'work-task', workspace_id: 'work', title: 'Work task' };
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  serveTasks([task, workTask]);
  vi.mocked(api.account).mockResolvedValue({
    first_name: 'Alex',
    last_name: '',
    email: 'alex@example.com',
  });
  mockPreferenceSave();
  await renderTaskList();
  expect(document.querySelector('.task-list')).toHaveClass('task-list-comfortable');
  expect(screen.getByText(task.description)).toBeInTheDocument();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await screen.findByLabelText('List density');
  await user.selectOptions(screen.getByLabelText('List density'), 'compact');
  await user.selectOptions(screen.getByLabelText('Description preview'), 'hide');
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  await screen.findByText('Preferences saved.');
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(document.querySelector('.task-list')).toHaveClass('task-list-compact');
  expect(screen.queryByText(task.description)).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  await user.click(workspaceOption(/^Work/));
  await screen.findByRole('button', { name: workTask.title });
  expect(document.querySelector('.task-list')).toHaveClass('task-list-compact');
  expect(screen.queryByText(workTask.description)).not.toBeInTheDocument();
});

it('applies saved view, sort order, and priority for new tasks', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockResolvedValueOnce({
    ...defaultPreferences,
    default_view: 'completed',
    default_sort: 'priority',
    default_priority: 'high',
    timezone: 'UTC',
    week_starts_on: 'monday',
    date_format: 'MMM D, YYYY',
  });
  render(<App />);
  await screen.findByRole('button', { name: done.title });
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument(),
  );
  expect(screen.getByLabelText('Sort tasks')).toHaveValue('priority');
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ view: 'completed', sort: 'priority' }),
  );
  await user.click(screen.getByRole('button', { name: 'New task' }));
  expect(within(screen.getByRole('dialog')).getByLabelText('Priority')).toHaveValue('high');
});

it('keeps My tasks on focus after duplicating from the default Completed view', async () => {
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    default_view: 'completed',
  });
  const copy = { ...done, id: 'copy', completed: false };
  vi.mocked(api.create).mockResolvedValue(copy);
  render(<App />);
  const duplicate = await screen.findByLabelText(`Duplicate ${done.title}`);
  serveTasks([done, copy]);
  fireEvent.click(duplicate);
  await screen.findByText('Task duplicated.');
  const active = screen.getByRole('button', { name: /^My tasks/ });
  expect(active).toHaveAttribute('aria-current', 'page');
  await act(async () => fireEvent.focus(window));
  expect(active).toHaveAttribute('aria-current', 'page');
});

it('keeps loaded tasks usable when only the workspace refresh fails', async () => {
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  await renderTaskList();
  vi.mocked(api.workspaces).mockRejectedValueOnce(new Error('Offline'));
  await act(async () => fireEvent.focus(window));
  expect(screen.getByRole('button', { name: task.title })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'New task' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Switch workspace, current: Personal' }));
  fireEvent.click(screen.getByRole('button', { name: /^Work/ }));
  expect(await screen.findByLabelText('Switch workspace, current: Work')).toBeEnabled();
});

it('does not overwrite a chosen view when preferences arrive later', async () => {
  const user = userEvent.setup();
  const { promise, resolve } = deferred<Preferences>();
  vi.mocked(api.preferences).mockReturnValueOnce(promise);
  render(<App />);
  expect(api.list).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: /^Upcoming/ }));
  await user.selectOptions(screen.getByLabelText('Sort tasks'), 'due');
  await act(async () =>
    resolve({
      ...defaultPreferences,
      default_view: 'completed',
      default_sort: 'priority',
      default_priority: 'high',
      timezone: 'UTC',
      week_starts_on: 'monday',
      date_format: 'MMM D, YYYY',
    }),
  );
  expect(screen.getByRole('button', { name: /^Upcoming/ })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByLabelText('Sort tasks')).toHaveValue('due');
  await user.click(screen.getByRole('button', { name: 'New task' }));
  expect(within(screen.getByRole('dialog')).getByLabelText('Priority')).toHaveValue('high');
});

it('previews appearance without persisting it and restores the saved theme on discard', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockResolvedValue({ ...defaultPreferences, theme: 'system' });
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const appearance = screen.getByLabelText('Appearance');
  const root = document.documentElement;
  await user.selectOptions(appearance, 'dark');
  expect(root.dataset.theme).toBe('dark');
  expect(sessionStorage.getItem('kansodo.theme')).toBe('system');
  await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
  expect(root.dataset.theme).toBe('light');
  await user.click(screen.getByRole('button', { name: 'Undo reset' }));
  expect(root.dataset.theme).toBe('dark');
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(root.dataset.theme).toBe('dark');
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(root.dataset.theme).toBe('system');
  expect(api.savePreferences).not.toHaveBeenCalled();
});

it('keeps the preview on a failed save and commits it only after a successful retry', async () => {
  const user = userEvent.setup();
  vi.mocked(api.savePreferences)
    .mockRejectedValueOnce(new Error('Please try again.'))
    .mockResolvedValueOnce({ ...defaultPreferences, theme: 'system' });
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('Appearance'), 'system');
  const save = screen.getByRole('button', { name: 'Save preferences' });
  await user.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent('Please try again.');
  expect(document.documentElement.dataset.theme).toBe('system');
  expect(sessionStorage.getItem('kansodo.theme')).toBeNull();
  await user.click(save);
  await screen.findByText('Preferences saved.');
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(document.documentElement.dataset.theme).toBe('system');
  expect(sessionStorage.getItem('kansodo.theme')).toBe('system');
});

it('previews sidebar moves, preserves keyboard focus, and saves order separately from visibility', async () => {
  const user = userEvent.setup();
  mockPreferenceSave();
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const nav = within(screen.getByRole('navigation', { name: 'Task views' }));
  const titles = () => nav.getAllByRole('button').map((item) => item.title);
  const initial = ['My tasks', 'Today', 'Upcoming', 'Overdue', 'Completed', 'Analytics'];
  expect(titles()).toEqual(initial);
  const handle = screen.getByRole('button', { name: 'Reorder Today' });
  const save = screen.getByRole('button', { name: 'Save preferences' });
  handle.focus();
  await user.keyboard('{ArrowUp}');
  expect(handle).toHaveFocus();
  expect(titles().slice(0, 2)).toEqual(['Today', 'My tasks']);
  expect(save).toBeEnabled();
  await user.keyboard('{ArrowDown}');
  expect(save).toBeDisabled();
  await user.keyboard('{ArrowUp}');
  await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
  expect(titles()).toEqual(initial);
  await user.click(screen.getByRole('button', { name: 'Undo reset' }));
  expect(titles()[0]).toBe('Today');
  expect(api.savePreferences).not.toHaveBeenCalled();
  await user.click(save);
  await screen.findByText('Preferences saved.');
  expect(api.savePreferences).toHaveBeenCalledExactlyOnceWith({
    sidebar_order: ['today', 'all', 'upcoming', 'overdue', 'completed', 'analytics'],
  });
  handle.focus();
  await user.keyboard('{ArrowDown}');
  expect(titles()).toEqual(initial);
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(titles()[0]).toBe('Today');
});

it('preserves the current search and sort when saving email delivery settings', async () => {
  const user = userEvent.setup();
  mockPreferenceSave();
  await renderTaskList();
  await user.selectOptions(screen.getByLabelText('Sort tasks'), 'due');
  await user.type(screen.getByLabelText('Search tasks'), 'quiet');
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Reminders' }));
  await user.selectOptions(screen.getByLabelText('Email reminders'), 'disable');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Reminders saved.');
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(screen.getByLabelText('Sort tasks')).toHaveValue('due');
  expect(screen.getByLabelText('Search tasks')).toHaveValue('quiet');
});
