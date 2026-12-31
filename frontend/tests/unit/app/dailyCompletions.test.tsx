import { done, renderTaskList } from './fixtures';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { connectionError } from '../../../src/shared/errors';
import { api } from '../../../src/shared/api';

it('opens filtered, paginated daily completions for exactly the selected dates', async () => {
  window.history.replaceState(null, '', '/analytics');
  vi.mocked(api.analytics).mockResolvedValue({ days: [], tasks: [], timezone: 'UTC' });
  vi.mocked(api.completions)
    .mockRejectedValueOnce(new Error(connectionError))
    .mockResolvedValueOnce({
      page: 1,
      page_size: 25,
      total: 26,
      items: [{ id: null, title: null, workspace_id: null, occurred_at: '2024-02-29T07:00:00Z' }],
    })
    .mockResolvedValue({
      page: 2,
      page_size: 25,
      total: 26,
      items: [
        {
          id: done.id,
          title: done.title,
          workspace_id: done.workspace_id,
          occurred_at: '2024-02-29T08:00:00Z',
        },
      ],
    });
  vi.mocked(api.task)
    .mockRejectedValueOnce(new Error("We couldn't find your task."))
    .mockResolvedValue(done);
  render(<App />);
  const range = screen.getByLabelText('Date range');
  const dates = () =>
    Array.from(document.querySelectorAll('button[data-day]'), (day) =>
      day.getAttribute('data-day'),
    );
  await screen.findByRole('heading', { name: 'Daily completions' });
  for (const [preset, size] of [
    ['today', 1],
    ['week', 7],
    ['quarter', 90],
  ] as const) {
    fireEvent.change(range, { target: { value: preset } });
    await waitFor(() => expect(dates()).toHaveLength(size));
  }
  fireEvent.change(range, { target: { value: 'custom' } });
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2024-03-01' } });
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2024-02-28' } });
  fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'personal' } });
  await userEvent.selectOptions(screen.getByLabelText('Priority'), 'High or low');
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } });
  await screen.findByRole('heading', { name: 'Daily completions' });
  const [query, signal] = vi.mocked(api.analytics).mock.lastCall!;
  expect(signal).toBeInstanceOf(AbortSignal);
  const reportParams = new URLSearchParams(query);
  expect(reportParams.getAll('priority')).toEqual(['high', 'low']);
  reportParams.delete('priority');
  expect(Object.fromEntries(reportParams)).toEqual({
    status: 'completed',
    workspace_id: 'personal',
    start: '2024-02-25',
    series_start: '2024-02-28',
    end: '2024-03-01',
  });
  expect(
    screen.getByText('Choose a status that includes open tasks to see workload.'),
  ).toBeVisible();
  expect(screen.queryByText('Change your status filter to view it.')).toBeNull();
  expect(dates()).toEqual(['2024-02-28', '2024-02-29', '2024-03-01']);
  fireEvent.click(screen.getByRole('button', { name: /Feb 29, 2024/ }));
  const failedDialog = within(screen.getByRole('dialog'));
  const loadError = await failedDialog.findByRole('alert');
  expect(loadError).toHaveTextContent("We couldn't load your completed tasks");
  expect(failedDialog.getByText('Feb 29, 2024 · UTC')).toAppearBefore(loadError);
  expect(failedDialog.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  fireEvent.click(failedDialog.getByRole('button', { name: 'Dismiss error' }));
  expect(failedDialog.queryByRole('alert')).toBeNull();
  expect(failedDialog.queryByRole('status')).toBeNull();
  fireEvent.click(failedDialog.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: /Feb 29, 2024/ }));
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByText('Deleted task')).toBeVisible();
  fireEvent.click(dialog.getByLabelText('Next'));
  fireEvent.click(await dialog.findByText(done.title));
  const taskError = await dialog.findByRole('alert');
  expect(taskError.textContent).toBe("We couldn't find your task.");
  expect(dialog.getByText('26 completions')).toAppearBefore(taskError);
  expect(taskError).toAppearBefore(dialog.getByText(done.title));
  expect(dialog.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  fireEvent.click(dialog.getByText(done.title));
  const [filters, day, page, detailSignal] = vi.mocked(api.completions).mock.lastCall!;
  const historyParams = new URLSearchParams(filters);
  expect(historyParams.getAll('priority')).toEqual(['high', 'low']);
  historyParams.delete('priority');
  expect(Object.fromEntries(historyParams)).toEqual({
    status: 'completed',
    workspace_id: 'personal',
  });
  expect([day, page]).toEqual(['2024-02-29', 2]);
  expect(detailSignal).toBeInstanceOf(AbortSignal);
  expect(await screen.findByLabelText('Task name')).toHaveValue(done.title);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'Edit task' })).toBeNull();
  expect(dialog.getByText('Page 2 of 2')).toBeVisible();
  expect(dialog.getByRole('button', { name: /Read a chapter/ })).toHaveFocus();
  expect(api.completions).toHaveBeenCalledTimes(3);
});

it('loads analytics only after opening the report and validates its filters', async () => {
  vi.mocked(api.analytics).mockResolvedValue({ days: [], tasks: [], timezone: 'UTC' });
  await renderTaskList();
  expect(api.analytics).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Analytics' }));
  await screen.findByRole('heading', { name: 'Task activity' });
  expect(window.location.pathname).toBe('/analytics');
  const report = screen.getByRole('region', { name: 'Task analytics' });
  expect(
    report.querySelector('button:not([data-day], .report-info button, .chart-legend button), a'),
  ).toBeNull();
  expect(report.querySelectorAll('button[data-day]')).toHaveLength(30);
  expect(report).not.toHaveTextContent(
    /Insights|Task history|365 days ending|Activity uses|Export CSV|Print/,
  );
  expect(report.querySelector('.report-empty strong')).toBeNull();
  expect(screen.getByText('Create or complete a task to see your activity here.')).toBeVisible();
  expect(screen.getByText('Complete a task to start tracking your productivity.')).toBeVisible();
  expect(screen.getByText('No completions')).toBeVisible();
  expect(screen.getByText('As of today')).toBeVisible();
  const info = screen.getByRole('button', { name: 'About Completed' });
  const user = userEvent.setup();
  await user.click(info);
  expect(screen.getByRole('tooltip')).toHaveTextContent(/reopened.*Compared with/);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'About Overdue' }));
  expect(screen.getByRole('tooltip')).toHaveTextContent('regardless of date range');
  await user.click(document.body);
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'high' } });
  await waitFor(() =>
    expect(api.analytics).toHaveBeenCalledWith(
      expect.stringMatching(/^priority=high&status=all&start=.+&end=/),
      expect.any(AbortSignal),
    ),
  );
  expect(
    await screen.findByText('Try a different workspace, priority, status or task type.'),
  ).toBeVisible();
  expect(
    screen.getByText('Try different filters or a longer date range to see completion patterns.'),
  ).toBeVisible();
  expect(screen.getByText('Try another date range or adjust your filters.')).toBeVisible();
  expect(screen.getByText('No current tasks match these filters.')).toBeVisible();
  expect(report.querySelector('.report-empty strong')).toBeNull();
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'custom' } });
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '' } });
  const dateError = screen.getByRole('alert');
  expect(dateError).toHaveTextContent('Enter an end date.');
  const end = screen.getByLabelText('End date');
  expect(end).toHaveAccessibleDescription('Enter an end date.');
  expect(end).toAppearBefore(dateError);
  for (const value of ['Feb 31, 2027', 'Feb 30, 2027']) {
    fireEvent.change(end, { target: { value } });
    expect(end).toHaveAttribute('aria-invalid', 'true');
    expect(end).toHaveAccessibleDescription(/Enter an end date like/);
    expect(screen.queryByRole('button', { name: 'Dismiss error' })).not.toBeInTheDocument();
  }
  expect(screen.queryByRole('heading', { name: 'Task activity' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(window.location.pathname).toBe('/');
});

it('refreshes all-time workload when the account date changes', async () => {
  window.history.replaceState(null, '', '/analytics');
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date('2026-12-31T23:59:50Z'));
  vi.mocked(api.analytics).mockResolvedValue({ days: [], tasks: [], timezone: 'UTC' });
  await act(async () => {
    render(<App />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'all' } });
  });
  vi.mocked(api.analytics).mockClear();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(api.analytics).toHaveBeenCalledOnce();
});
