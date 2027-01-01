import { task, renderLoadedApp, renderTaskList, serveTasks, freezeDate } from './fixtures';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { api } from '../../../src/shared/api';
import { defaultPreferences } from '../../../src/shared/contracts';
import { occurrence } from '../tasks';

it('keeps Monday as 0 and Sunday as 6 when the calendar starts on Sunday', async () => {
  freezeDate('2026-11-01T12:00:00Z');
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    date_format: 'YYYY-MM-DD',
    week_starts_on: 'sunday',
  });
  vi.mocked(api.create).mockResolvedValue(occurrence);
  await renderLoadedApp();
  const user = userEvent.setup();
  await user.click(screen.getByText('New task'));
  await user.type(screen.getByLabelText('Task name'), 'Review');
  await user.selectOptions(screen.getByLabelText('Repeat'), 'custom');
  const days = within(screen.getByRole('group', { name: 'Repeat on' })).getAllByRole('button');
  expect(days[0]).toHaveAccessibleName('sunday');
  expect(days[1]).toHaveAccessibleName('monday');
  await user.click(days[1]);
  expect(screen.getByLabelText('Due date')).toHaveValue('2026-11-02');
  await user.click(days[0]);
  expect(screen.getByLabelText('Due date')).toHaveValue('2026-11-01');
  await user.click(screen.getByRole('button', { name: 'Add task' }));
  expect(vi.mocked(api.create).mock.calls[0][0].recurrence?.weekdays).toEqual([0, 6]);
});

it('requires a task change beyond scope and recognizes a restored repeat preset', async () => {
  serveTasks([
    {
      ...occurrence,
      recurrence: {
        ...occurrence.recurrence,
        remaining: null,
        months: [],
        month_days: [],
        monthly_weekday: null,
        days_before_end: null,
        overdue: 'skip',
        use_working_days: false,
      },
    },
  ]);
  await renderTaskList(occurrence.title);
  fireEvent.click(screen.getByRole('button', { name: `Edit ${occurrence.title}` }));
  const save = screen.getByRole('button', { name: 'Save changes' });
  fireEvent.change(screen.getByLabelText('Apply changes to'), { target: { value: 'future' } });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: 'week' } });
  expect(save).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: 'day' } });
  expect(save).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Pause series' })).toBeEnabled();
});

it('does not queue a schedule preview while an occurrence has no due date', async () => {
  serveTasks([occurrence]);
  await renderTaskList(occurrence.title);
  fireEvent.click(screen.getByRole('button', { name: `Edit ${occurrence.title}` }));
  const due = screen.getByLabelText('Due date');
  fireEvent.change(due, { target: { value: '' } });
  expect(screen.getByText('View schedule')).toBeDisabled();
  fireEvent.change(due, { target: { value: '2026-11-03' } });
  expect(screen.getByText('View schedule')).toBeEnabled();
  expect(api.schedule).not.toHaveBeenCalled();
});

it('keeps an unsaved task when Escape cancels its schedule preview', async () => {
  vi.mocked(api.schedule).mockResolvedValue({
    dates: ['2026-11-02'],
    final: '2026-11-02',
    remaining: 1,
  });
  await renderLoadedApp();
  fireEvent.click(screen.getByText('New task'));
  fireEvent.change(screen.getByLabelText('Task name'), { target: { value: 'Unsaved draft' } });
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: 'day' } });
  fireEvent.click(screen.getByText('View schedule'));
  const preview = await screen.findByRole('dialog', { name: 'Unsaved draft' });
  fireEvent(preview, new Event('cancel', { cancelable: true }));
  expect(preview).not.toBeInTheDocument();
  expect(screen.getByLabelText('Task name')).toHaveValue('Unsaved draft');
});

it('requires a valid end date before previewing a date-limited series', async () => {
  serveTasks([occurrence]);
  await renderTaskList(occurrence.title);
  fireEvent.click(screen.getByRole('button', { name: `Edit ${occurrence.title}` }));
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: 'custom' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Ends' }), {
    target: { value: 'until' },
  });
  const preview = screen.getByText('View schedule');
  expect(preview).toBeDisabled();
  const end = screen.getByLabelText('End date');
  fireEvent.change(end, { target: { value: '2026-11-01' } });
  expect(preview).toBeDisabled();
  fireEvent.change(end, { target: { value: '2026-11-02' } });
  expect(preview).toBeEnabled();
});

it('keeps the editor open for invalid schedule numbers or a partially typed time', async () => {
  serveTasks([{ ...occurrence, due_time: '09:00' }]);
  vi.mocked(api.schedule).mockResolvedValue({
    dates: ['2026-11-02'],
    final: '2026-11-02',
    remaining: 1,
  });
  await renderTaskList(occurrence.title);
  fireEvent.click(screen.getByRole('button', { name: `Edit ${occurrence.title}` }));
  const preview = screen.getByText('View schedule');
  const interval = screen.getByLabelText('Repeat every');
  fireEvent.change(interval, { target: { value: '1.5' } });
  fireEvent.click(preview);
  expect(api.schedule).not.toHaveBeenCalled();
  fireEvent.change(interval, { target: { value: '1' } });
  const time = screen.getByLabelText('Due time');
  fireEvent.change(time, { target: { value: '11:' } });
  fireEvent.click(preview);
  expect(api.schedule).not.toHaveBeenCalled();
  fireEvent.change(time, { target: { value: '11:10' } });
  fireEvent.click(preview);
  expect(await screen.findByText('11:10')).toBeVisible();
  expect(api.schedule).toHaveBeenCalledOnce();
});

it('previews a time change for one occurrence separately from the series', async () => {
  serveTasks([{ ...occurrence, due_time: '11:45', series_time: '09:00' }]);
  vi.mocked(api.schedule).mockResolvedValue({
    dates: ['2026-11-02', '2026-11-03', '2026-11-04'],
    final: '2026-11-04',
    remaining: 3,
  });
  await renderTaskList(occurrence.title);
  fireEvent.click(screen.getByRole('button', { name: `Edit ${occurrence.title}` }));
  const time = screen.getByLabelText('Due time');
  expect(time).toHaveValue('11:45');
  fireEvent.change(time, { target: { value: '15:30' } });
  fireEvent.click(screen.getByText('View schedule'));
  expect(await screen.findByText(/Next occurrence · 15:30 .*Later dates · 09:00/)).toBeVisible();
});

it('keeps the edit scope and series actions inside the repeat settings panel', async () => {
  serveTasks([occurrence]);
  await renderTaskList(occurrence.title);
  fireEvent.click(screen.getByRole('button', { name: `Edit ${occurrence.title}` }));
  const panel = screen.getByText('View schedule').closest('.repeat-settings');
  expect(panel).toContainElement(screen.getByLabelText('Apply changes to'));
  expect(panel).toContainElement(screen.getByRole('button', { name: 'Pause series' }));
  expect(panel).toContainElement(screen.getByRole('button', { name: 'Skip occurrence' }));
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: 'week' } });
  expect(panel).toContainElement(screen.getByText('Changes apply to this and future occurrences.'));
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: '' } });
  expect(screen.getByText(/This task will stay active/)).toBeVisible();
});

const lastByCount = {
  ...occurrence,
  id: 'last-by-count',
  title: 'Last by count',
  recurrence: { ...occurrence.recurrence, remaining: 1 },
  final_occurrence: true,
};

it('shows final occurrence instead of the remaining count or end date only on final rows', async () => {
  freezeDate('2026-11-01T12:00:00Z');
  const lastByDate = {
    ...occurrence,
    id: 'last-by-date',
    title: 'Last by date',
    recurrence: { ...occurrence.recurrence, remaining: null, until: occurrence.due_date },
    final_occurrence: true,
  };
  serveTasks([occurrence, lastByCount, lastByDate]);
  await renderTaskList(occurrence.title);
  const row = (name: string) => within(screen.getByRole('button', { name }).closest('li')!);
  for (const final of [lastByCount, lastByDate]) {
    const item = row(final.title);
    expect(item.getByText('Final occurrence')).toBeVisible();
    expect(item.queryByText(/1 left|^Ends /)).toBeNull();
  }
  expect(row(occurrence.title).getByText('3 left')).toBeVisible();
  expect(row(occurrence.title).queryByText('Final occurrence')).toBeNull();
});

it('keeps the series editor open after a failed skip and links undo to the successful retry', async () => {
  const user = userEvent.setup();
  freezeDate('2026-11-01T12:00:00Z');
  serveTasks([lastByCount]);
  vi.mocked(api.skip)
    .mockRejectedValueOnce(new Error('Could not skip this occurrence.'))
    .mockImplementationOnce(async () => {
      serveTasks([]);
    });
  vi.mocked(api.undo).mockImplementationOnce(async () => {
    serveTasks([lastByCount]);
  });
  await renderTaskList(lastByCount.title);
  await user.click(screen.getByRole('button', { name: 'Edit ' + lastByCount.title }));
  const skip = screen.getByRole('button', { name: 'Skip occurrence' });
  await user.click(skip);
  expect(screen.getByRole('alert')).toHaveTextContent('Could not skip this occurrence.');
  expect(skip).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();

  await user.click(skip);
  expect(api.skip).toHaveBeenCalledTimes(2);
  expect(api.skip).toHaveBeenLastCalledWith(lastByCount, expect.any(String));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('Occurrence skipped.')).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('button', { name: lastByCount.title })).toBeNull());
  const undoId = vi.mocked(api.skip).mock.lastCall![1];
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(api.undo).toHaveBeenCalledExactlyOnceWith(undoId);
  expect(await screen.findByRole('button', { name: lastByCount.title })).toBeVisible();
});

it('shows the count after automatic skips in a draft preview', async () => {
  freezeDate('2026-11-04T12:00:00Z');
  vi.mocked(api.schedule).mockResolvedValue({
    dates: ['2026-11-04'],
    final: '2026-11-04',
    remaining: 1,
  });
  render(<App />);
  await screen.findByText(task.title);
  fireEvent.click(screen.getByText('New task'));
  fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-11-02' } });
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: 'custom' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Unit' }), { target: { value: 'day' } });
  fireEvent.change(screen.getByLabelText('Overdue behavior'), { target: { value: 'auto_skip' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Ends' }), {
    target: { value: 'count' },
  });
  const count = screen.getByLabelText('Occurrences including this one');
  fireEvent.change(count, { target: { value: '3' } });
  fireEvent.click(screen.getByText('View schedule'));
  expect(await screen.findByText('1 occurrence left')).toBeVisible();
  expect(count).toHaveValue(3);
});

it('clears the saved timed reminder when converting a muted occurrence and its series to all-day', async () => {
  freezeDate('2026-11-01T12:00:00Z');
  const timed = { ...occurrence, due_time: '10:00', series_time: '10:00' };
  serveTasks([timed]);
  vi.mocked(api.update).mockResolvedValue(occurrence);
  await renderTaskList(timed.title);
  fireEvent.click(screen.getByRole('button', { name: timed.title }));
  fireEvent.change(screen.getByLabelText('Due time'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Apply changes to'), { target: { value: 'future' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Task updated.');
  expect(api.update).toHaveBeenCalledWith(
    timed,
    { due_time: null, reminder: null, scope: 'future' },
    expect.any(String),
  );
});

it('keeps quick deadline changes local to the current occurrence', async () => {
  freezeDate('2026-11-01T12:00:00Z');
  const user = userEvent.setup();
  serveTasks([occurrence]);
  await renderTaskList(occurrence.title);
  await user.click(screen.getByRole('button', { name: 'Edit due date for ' + occurrence.title }));
  const save = screen.getByRole('button', { name: 'Save changes' });
  const date = screen.getByLabelText('Due date');
  await user.clear(date);
  expect(date).toHaveAccessibleDescription('Choose a due date for this repeat schedule.');
  expect(save).toBeDisabled();
  await user.type(date, '2099-01-12');
  await user.click(save);
  expect(api.update).toHaveBeenCalledExactlyOnceWith(
    occurrence,
    { due_date: '2099-01-12', scope: 'one' },
    expect.any(String),
  );
});

it('quick edits only the current priority without rescheduling its reminder', async () => {
  freezeDate('2026-11-01T12:00:00Z');
  const user = userEvent.setup();
  const timed = { ...occurrence, due_time: '14:00', reminder: 30 };
  serveTasks([timed]);
  await renderTaskList(timed.title);
  await user.click(screen.getByRole('button', { name: 'Edit priority for ' + timed.title }));
  expect(screen.getByText('This occurrence only')).toBeVisible();
  expect(screen.queryByLabelText('Email reminder')).toBeNull();
  const priority = screen.getByRole('combobox', { name: 'Priority' });
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(priority).toHaveValue('high');
  expect(save).toBeDisabled();
  await user.selectOptions(priority, 'medium');
  await user.click(save);
  expect(api.update).toHaveBeenCalledExactlyOnceWith(
    timed,
    { priority: 'medium', scope: 'one' },
    expect.any(String),
  );
});

it('shows paused priority as read-only until the series is resumed', async () => {
  serveTasks([{ ...occurrence, paused: true }]);
  await renderTaskList(occurrence.title);
  expect(screen.getByText(occurrence.priority)).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Edit priority for ' + occurrence.title }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Manage paused task ' + occurrence.title }));
  expect(screen.getByRole('button', { name: 'Resume now' })).toBeEnabled();
});

it('shows a skipped clock time only on the affected occurrence and preserves the entered time', async () => {
  const day = '2027-03-14';
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    timezone: 'America/New_York',
  });
  serveTasks([
    {
      ...occurrence,
      due_date: day,
      scheduled_date: day,
      due_time: '02:30',
      series_time: '02:30',
      reminder: 0,
      reminder_at: '2027-03-14T07:00:00Z',
    },
  ]);
  vi.mocked(api.schedule).mockResolvedValue({
    dates: [day, '2027-03-15'],
    final: '2027-03-15',
    remaining: 2,
  });
  await renderTaskList(occurrence.title);
  const deadline = screen.getByRole('button', { name: 'Edit due date for ' + occurrence.title });
  expect(deadline).toHaveTextContent('03:00');
  expect(deadline).toHaveAccessibleDescription(/clock skips 02:30/);
  expect(
    screen.getByRole('button', { name: 'Edit reminder for ' + occurrence.title }),
  ).toHaveTextContent('03:00');
  fireEvent.click(screen.getByRole('button', { name: 'Edit ' + occurrence.title }));
  expect(screen.getByLabelText('Due time')).toHaveValue('02:30');
  expect(screen.getByText(/clock skips 02:30/)).toHaveTextContent('03:00');
  fireEvent.click(screen.getByText('View schedule'));
  expect(await screen.findByText(/Next occurrence · 03:00 .*Later dates · 02:30/)).toBeVisible();
});
