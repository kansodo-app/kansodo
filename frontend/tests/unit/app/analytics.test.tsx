import { task, done, renderLoadedApp, renderDailyCompletions, freezeDate } from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { connectionError } from '../../../src/shared/errors';
import { api } from '../../../src/shared/api';
import { defaultPreferences } from '../../../src/shared/contracts';
import type { Preferences } from '../../../src/shared/contracts';
import { deferred } from '../setup';

it('waits for preferences on first load and refresh before requesting local dates', async () => {
  window.history.replaceState(null, '', '/analytics');
  freezeDate('2026-03-01T02:00:00Z');
  const initial = deferred<Preferences>();
  const refresh = deferred<Preferences>();
  vi.mocked(api.preferences)
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(refresh.promise);
  vi.mocked(api.analytics).mockResolvedValue({
    days: [],
    tasks: [],
    timezone: 'America/New_York',
  });
  render(<App />);
  expect(api.analytics).not.toHaveBeenCalled();
  expect(screen.getByRole('status', { name: 'Preparing analytics' })).toBeVisible();
  await act(async () => initial.resolve({ ...defaultPreferences, timezone: 'America/New_York' }));
  expect(api.analytics).toHaveBeenCalledTimes(1);
  expect(api.analytics).toHaveBeenLastCalledWith(
    expect.stringContaining('&end=2026-02-28'),
    expect.any(AbortSignal),
  );

  fireEvent.focus(window);
  expect(screen.getByRole('heading', { name: 'Task activity' })).toBeVisible();
  expect(api.analytics).toHaveBeenCalledTimes(1);
  await act(async () => refresh.resolve({ ...defaultPreferences, timezone: 'Asia/Tokyo' }));
  expect(api.analytics).toHaveBeenCalledTimes(2);
  expect(api.analytics).toHaveBeenLastCalledWith(
    expect.stringContaining('&end=2026-03-01'),
    expect.any(AbortSignal),
  );
});

it('shows projected work even when no current task matches the filter', async () => {
  freezeDate('2026-03-01T12:00:00Z');
  window.history.replaceState(null, '', '/analytics');
  vi.mocked(api.analytics).mockResolvedValue({
    days: [],
    tasks: [],
    timezone: 'UTC',
    recurring: {
      series: [],
      forecast: [{ due_date: '2026-03-02', priority: 'high', workspace_id: 'personal' }],
    },
  });
  render(<App />);
  expect(await screen.findByText('Includes 1 projected repeat.')).toBeVisible();
  expect(screen.getByRole('img', { name: /Mar 2, 1 tasks, 1 high/ })).toBeVisible();
});

it('loads only badges on a direct analytics visit and fetches rows on demand', async () => {
  window.history.replaceState(null, '', '/analytics');
  vi.mocked(api.analytics).mockResolvedValue({ days: [], tasks: [], timezone: 'UTC' });
  render(<App />);
  await screen.findByRole('heading', { name: 'Task activity' });
  const tasks = await screen.findByRole('button', { name: 'My tasks 1' });
  expect(api.taskCounts).toHaveBeenCalledOnce();
  expect(api.list).not.toHaveBeenCalled();
  fireEvent.click(tasks);
  await screen.findByRole('button', { name: 'Delete ' + task.title });
  expect(api.list).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Analytics' }));
  await screen.findByRole('heading', { name: 'Task activity' });
  expect(api.taskCounts).toHaveBeenCalledOnce();
  expect(api.list).toHaveBeenCalledOnce();
});

it('still loads analytics if the preferences request fails', async () => {
  window.history.replaceState(null, '', '/analytics');
  vi.mocked(api.preferences).mockRejectedValueOnce(new Error('Offline'));
  vi.mocked(api.analytics).mockResolvedValue({ days: [], tasks: [], timezone: 'UTC' });
  render(<App />);
  await screen.findByRole('heading', { name: 'Task activity' });
  expect(api.analytics).toHaveBeenCalledTimes(1);
});

it('recovers on filter changes and keeps only matching data when a refresh fails', async () => {
  window.history.replaceState(null, '', '/analytics');
  const report = { days: [], tasks: [], timezone: 'UTC' };
  vi.mocked(api.analytics)
    .mockRejectedValueOnce(new Error(connectionError))
    .mockResolvedValue(report);
  await renderLoadedApp();
  const loadError = screen.getByRole('alert');
  const heading = screen.getByRole('heading', { name: 'Analytics' });
  expect(loadError.textContent).toBe(
    "We couldn't load your analytics. Check your connection and try again.",
  );
  expect(loadError).toHaveClass('error-banner');
  expect(loadError).toAppearBefore(heading);
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('status', { name: 'Preparing analytics' })).toBeNull();
  expect(api.analytics).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'low' } });
  await screen.findByRole('heading', { name: 'Task activity' });
  vi.mocked(api.analytics).mockRejectedValueOnce(new Error(connectionError));
  await act(async () => fireEvent.focus(window));
  const refreshError = screen.getByRole('alert');
  expect(refreshError).toHaveTextContent("You're seeing the last successful report");
  expect(refreshError).toHaveClass('warning-banner');
  expect(refreshError).toAppearBefore(heading);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss warning' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Task activity' })).toBeVisible();
  vi.mocked(api.analytics).mockRejectedValueOnce(new Error(connectionError));
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'high' } });
  });
  expect(screen.getByRole('alert').textContent).toBe(
    "We couldn't load your analytics. Check your connection and try again.",
  );
  expect(screen.queryByRole('heading', { name: 'Task activity' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } });
  await screen.findByRole('heading', { name: 'Task activity' });
  expect(screen.getByLabelText('Priority')).toHaveValue('high');
});

it('keeps a century of dates reachable without rendering every day', async () => {
  // Set the end within the initial 30-day range before extending the start.
  freezeDate('2021-01-10T12:00:00Z');
  window.history.replaceState(null, '', '/analytics');
  vi.mocked(api.analytics).mockResolvedValue({ days: [], tasks: [], timezone: 'UTC' });
  await renderDailyCompletions();
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'custom' } });
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2020-12-31' } });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '1900-01-01' } });
  });
  expect(screen.getByRole('heading', { name: 'Daily completions' })).toBeVisible();
  expect(
    screen.getByRole('region', { name: 'Daily completions from 1900-01-01 through 2020-12-31' }),
  ).toBeVisible();
  expect(document.querySelectorAll('[data-day]').length).toBeLessThanOrEqual(560);
  const last = document.querySelector('[data-day="2020-12-31"]')!;
  fireEvent.keyDown(last, { key: 'Home' });
  expect(document.activeElement).toHaveAttribute('data-day', '1900-01-01');
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  expect(document.activeElement).toHaveAttribute('data-day', '2020-12-31');
});

it('distinguishes both occurrences of a repeated hour in daily completions', async () => {
  freezeDate('2024-11-03T12:00:00Z');
  window.history.replaceState(null, '', '/analytics');
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    timezone: 'America/New_York',
  });
  vi.mocked(api.analytics).mockResolvedValue({
    days: [
      { day: '2024-11-02', created: 4, completed: 4, dated: 4, on_time: 1, seconds: 60 },
      { day: '2024-11-03', created: 5, completed: 2, dated: 2, on_time: 1, seconds: 60 },
    ],
    hours: ['05', '06'].map((hour, i) => ({
      start: '2024-11-03T' + hour + ':00:00Z',
      created: 2 + i,
      completed: 1,
    })),
    tasks: [],
    timezone: 'America/New_York',
  });
  vi.mocked(api.completions).mockResolvedValue({
    page: 1,
    page_size: 25,
    total: 2,
    items: ['05', '06'].map((hour) => ({
      id: null,
      title: null,
      workspace_id: null,
      occurred_at: `2024-11-03T${hour}:30:00Z`,
    })),
  });
  await renderDailyCompletions();
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'custom' } });
  for (const label of ['Start date', 'End date'])
    fireEvent.change(screen.getByLabelText(label), { target: { value: '2024-11-03' } });
  const chart = await screen.findByRole('group', { name: /Task activity grouped hourly/ });
  expect(api.analytics).toHaveBeenLastCalledWith(
    expect.stringContaining('&hourly=true'),
    expect.any(AbortSignal),
  );
  fireEvent.keyDown(chart, { key: 'Home' });
  expect(screen.getByRole('tooltip')).toHaveTextContent('01:00 EDT');
  fireEvent.keyDown(chart, { key: 'ArrowRight' });
  expect(screen.getByRole('tooltip')).toHaveTextContent('01:00 EST');
  expect(screen.getByText('↑ 25% from the previous day')).toBeVisible();
  expect(screen.getByText('↓ 50% from the previous day')).toBeVisible();
  expect(screen.getByText('↑ 100% from the previous day')).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: /Nov 3, 2024.*completed/ }));
  expect(await screen.findByText(/01:30 EDT/)).toBeVisible();
  expect(screen.getByText(/01:30 EST/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'today' } });
  const hours = within(await screen.findByRole('group', { name: 'Completions by hour' }));
  const first = hours.getByRole('button', { name: /01:00 EDT/ });
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  const second = hours.getByRole('button', { name: /01:00 EST/ });
  expect(second).toHaveFocus();
  vi.mocked(api.task).mockResolvedValue(done);
  vi.mocked(api.completions).mockResolvedValueOnce({
    page: 1,
    page_size: 25,
    total: 1,
    items: [
      {
        id: done.id,
        title: done.title,
        workspace_id: done.workspace_id,
        occurred_at: '2024-11-03T06:30:00Z',
      },
    ],
  });
  fireEvent.click(second);
  expect(api.completions).toHaveBeenLastCalledWith(
    expect.stringContaining('&hour_index=1'),
    '2024-11-03',
    1,
    expect.any(AbortSignal),
  );
  const hourly = await screen.findByRole('dialog', { name: 'Hourly completions' });
  const result = await within(hourly).findByRole('button', { name: /Read a chapter/ });
  fireEvent.click(result);
  const editor = await screen.findByRole('dialog', { name: 'Edit task' });
  fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
  expect(result).toHaveFocus();
  expect(hourly).toHaveTextContent('01:30 EST');
});

it('does not report perfect punctuality or zero priority share after rounding', async () => {
  freezeDate('2026-03-15T12:00:00Z');
  window.history.replaceState(null, '', '/analytics');
  const item = { ...task, created: '2026-03-15', completed: true };
  vi.mocked(api.analytics).mockResolvedValue({
    days: [
      { day: '2026-02-01', created: 249, completed: 0, dated: 0, on_time: 0, seconds: 0 },
      { day: item.created, created: 1, completed: 250, dated: 250, on_time: 249, seconds: 60 },
    ],
    tasks: [...Array(249).fill(item), { ...item, priority: 'low' }],
    timezone: 'UTC',
  });
  await renderDailyCompletions();
  expect(screen.getByText('249 of 250 on time')).toBeVisible();
  expect(screen.getByText('↓ >99% from the previous 30 days')).toBeVisible();
  expect(screen.getAllByText('>99%')).toHaveLength(2);
  expect(screen.getByText('<1%')).toBeVisible();
});

it('resets filters and interactive legends while keeping the daily shading key', async () => {
  window.history.replaceState(null, '', '/analytics');
  const day = '2026-03-15';
  freezeDate(day + 'T12:00:00Z');
  const user = userEvent.setup();
  vi.mocked(api.analytics).mockResolvedValue({
    timezone: 'UTC',
    days: [{ day, created: 3, completed: 9, on_time: 0, dated: 0, seconds: 10 }],
    tasks: (['high', 'medium', 'low'] as const).map((priority) => ({
      created: day,
      due_date: day,
      completed: false,
      paused: false,
      workspace_id: 'personal',
      priority,
    })),
  });
  render(<App />);
  expect(screen.getByRole('status', { name: 'Preparing analytics' })).toBeVisible();
  const activity = within(await screen.findByRole('group', { name: 'Visible activity' }));
  for (const name of ['Task priorities', 'Completion statistics', 'Open task age'])
    expect(screen.getByRole('heading', { name })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'About Average time to finish' })).toBeNull();
  const schedule = within(screen.getByRole('group', { name: 'Visible priorities' }));
  const reset = () => screen.queryByRole('button', { name: 'Reset filters' });
  expect(reset()).toBeNull();
  expect(document.querySelector('.heat-key')).toHaveTextContent(/Less.*More/);
  expect(document.querySelectorAll('.heat-key i[data-level]')).toHaveLength(5);
  await user.click(activity.getByRole('button', { name: 'Created' }));
  expect(activity.getByRole('button', { name: 'Completed' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  expect(document.querySelectorAll('.trend-frame polyline')).toHaveLength(1);
  const chart = screen.getByRole('group', { name: /Task activity/ });
  fireEvent.keyDown(chart, { key: 'End' });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Completed 9');
  expect(screen.getByRole('tooltip')).not.toHaveTextContent('Created');
  await user.click(schedule.getByRole('button', { name: 'Medium' }));
  expect(document.querySelector('.bar-row')).toHaveAccessibleName(/2 tasks, 1 high, 1 low/);
  for (const [label, value] of [
    ['Date range', 'custom'],
    ['Workspace', 'personal'],
    ['Priority', 'high'],
    ['Status', 'active'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  await screen.findByRole('group', { name: 'Visible activity' });
  expect(document.querySelectorAll('.chart-legend [aria-pressed=false]')).toHaveLength(2);
  await user.click(reset()!);
  await screen.findByRole('group', { name: 'Visible activity' });
  expect(document.querySelectorAll('.chart-legend [aria-pressed=true]')).toHaveLength(5);
  expect(screen.getByLabelText('Date range')).toHaveValue('month');
  expect(screen.getByLabelText('Workspace')).toHaveValue('');
  expect(screen.getByLabelText('Priority')).toHaveValue('all');
  expect(screen.getByLabelText('Status')).toHaveValue('all');
  expect(screen.queryByLabelText('End date')).toBeNull();
  expect(reset()).toBeNull();
});

it('uses the task calendar and account preferences for both custom dates', async () => {
  const user = userEvent.setup();
  freezeDate('2026-03-16T01:00:00Z');
  window.history.replaceState(null, '', '/analytics');
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    timezone: 'America/Los_Angeles',
    date_format: 'DD/MM/YYYY',
    week_starts_on: 'monday',
  });
  vi.mocked(api.analytics).mockResolvedValue({
    days: [],
    tasks: [],
    timezone: 'America/Los_Angeles',
  });
  await renderDailyCompletions();
  await user.selectOptions(screen.getByLabelText('Date range'), 'custom');
  const from = screen.getByLabelText('Start date');
  const through = screen.getByLabelText('End date');
  expect(through).toHaveValue('15/03/2026');
  await user.click(screen.getByRole('button', { name: 'Choose start date' }));
  const start = within(screen.getByRole('group', { name: 'Start date calendar' }));
  expect(start.getAllByRole('columnheader')[0]).toHaveAccessibleName('Monday');
  await user.click(start.getByRole('button', { name: 'Today' }));
  expect(from).toHaveValue('15/03/2026');
  await user.click(screen.getByRole('button', { name: 'Choose end date' }));
  const end = within(screen.getByRole('group', { name: 'End date calendar' }));
  expect(end.getByRole('button', { name: '14/03/2026' })).toBeDisabled();
  expect(end.getByRole('button', { name: '16/03/2026' })).toBeDisabled();
  await user.keyboard('{ArrowLeft}{ArrowRight}{Enter}');
  expect(through).toHaveValue('15/03/2026');
  expect(document.querySelectorAll('[data-day]')).toHaveLength(1);
  const calls = vi.mocked(api.analytics).mock.calls.length;
  for (const [value, message] of [
    ['16/03/2026', 'Choose today or an earlier date.'],
    ['14/03/2026', 'Choose an end date on or after the start date.'],
    ['bad date', 'Enter an end date like 31/01/2026.'],
    ['', 'Enter an end date.'],
    ['01/01/1899', 'Choose a date on or after 01/01/1900.'],
  ]) {
    fireEvent.change(through, { target: { value } });
    expect(through).toBeInvalid();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(api.analytics).toHaveBeenCalledTimes(calls);
    expect(document.querySelector('[data-day]')).toBeNull();
  }
});

it('shows the breakdown of open tasks and sends the selected status', async () => {
  window.history.replaceState(null, '', '/analytics');
  const day = '2026-03-15';
  freezeDate(day + 'T12:00:00Z');
  const current = { ...task, created: day, due_date: day, paused: false };
  vi.mocked(api.analytics).mockResolvedValue({
    timezone: 'UTC',
    days: [],
    tasks: [current, { ...current, paused: true }],
  });
  render(<App />);
  expect(await screen.findByText(/Open \(1 active, 1 paused\)/)).toHaveTextContent('2 Open');
  const user = userEvent.setup();
  for (const status of ['open', 'paused']) {
    await user.selectOptions(screen.getByLabelText('Status'), status);
    expect(api.analytics).toHaveBeenLastCalledWith(
      expect.stringContaining('status=' + status),
      expect.any(AbortSignal),
    );
  }
});
