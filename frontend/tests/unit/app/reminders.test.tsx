import { ConflictError, connectionError, NotFoundError } from '../../../src/shared/errors';
import { reminderTime } from '../../../src/features/tasks/ReminderFields';
import { openAccount, renderTaskList, serveTasks, task } from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api } from '../../../src/shared/api';
import { deferred } from '../setup';
import { defaultPreferences } from '../../../src/shared/contracts';

async function openReminders(user: ReturnType<typeof userEvent.setup>) {
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Reminders' }));
}

it('saves email delivery and both defaults independently of task edits', async () => {
  const user = userEvent.setup();
  await openReminders(user);
  await user.selectOptions(screen.getByLabelText('Email reminders'), 'disable');
  const privacy = within(screen.getByRole('group', { name: 'Email privacy' }));
  const tags = privacy.getByRole('combobox', { name: 'Tags' });
  const workspace = privacy.getByRole('combobox', { name: 'Workspace' });
  expect(tags).toHaveDisplayValue('Hide');
  expect(workspace).toHaveDisplayValue('Show');
  await user.selectOptions(tags, 'Show');
  await user.selectOptions(workspace, 'Hide');
  await user.selectOptions(screen.getByLabelText('Tasks with a due time'), '15');
  await user.selectOptions(screen.getByLabelText('All-day tasks'), '1');
  expect(screen.getByLabelText('Reminder time')).toHaveValue('09:00');
  const changes = {
    email_reminders: false,
    email_tags: true,
    email_workspace: false,
    default_timed_reminder: 15,
    default_all_day_reminder: { days_before: 1, time: '09:00' },
  };
  vi.mocked(api.savePreferences).mockResolvedValue({ ...defaultPreferences, ...changes });
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(api.savePreferences).toHaveBeenCalledExactlyOnceWith(changes);
  expect(api.update).not.toHaveBeenCalled();
});

it('shows reminder time above the deadline and clears only the reminder', async () => {
  const user = userEvent.setup();
  const timed = { ...task, reminder: 15, due_time: '10:00', reminder_at: '2099-01-01T09:45:00Z' };
  serveTasks([timed]);
  await renderTaskList();
  expect(screen.getByText('09:45')).toAppearBefore(screen.getByText('10:00'));
  await user.click(screen.getByRole('button', { name: task.title }));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Email reminder' }), 'none');
  vi.mocked(api.update).mockResolvedValue(task);
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(api.update).toHaveBeenCalledWith(timed, { reminder: null }, expect.any(String));
});

it('blocks a new reminder when emails are off but lets the user choose None', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockResolvedValue({ ...defaultPreferences, email_reminders: false });
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  await user.type(screen.getByLabelText('Task name'), 'Post letter');
  await user.type(screen.getByLabelText('Due date'), '2099-01-02');
  const reminder = screen.getByLabelText('Email reminder');
  const add = screen.getByRole('button', { name: 'Add task' });
  await user.selectOptions(reminder, '0');
  expect(reminder).toHaveAccessibleDescription(/Email reminders are off/);
  expect(add).toBeDisabled();
  await user.selectOptions(reminder, 'none');
  expect(add).toBeEnabled();
});

it('keeps an existing muted reminder when editing unrelated fields', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockResolvedValue({ ...defaultPreferences, email_reminders: false });
  const saved = { ...task, due_date: '2099-01-02', due_time: '10:00', reminder: 0 };
  serveTasks([saved]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  await user.type(screen.getByLabelText('Task name'), ' tomorrow');
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(save).toBeEnabled();
  await user.selectOptions(screen.getByLabelText('Email reminder'), '30');
  expect(save).toBeDisabled();
});

it('quick edits an all-day reminder without changing the deadline and allows retry', async () => {
  const user = userEvent.setup();
  const saved = {
    ...task,
    due_date: '2099-01-02',
    reminder: { days_before: 0, time: '10:00' },
    reminder_at: '2099-01-02T10:00:00Z',
  };
  serveTasks([saved]);
  vi.mocked(api.update).mockRejectedValueOnce(new Error(connectionError)).mockResolvedValue(saved);
  await renderTaskList();
  const badge = screen.getByRole('button', { name: 'Edit reminder for ' + task.title });
  expect(badge).toHaveAccessibleDescription('Email reminder 10:00');
  await user.click(badge);
  const dialog = within(screen.getByRole('dialog', { name: 'Edit reminder' }));
  const save = dialog.getByRole('button', { name: 'Save changes' });
  expect(save).toBeDisabled();
  await user.selectOptions(dialog.getByLabelText('Email reminder'), '1');
  expect(dialog.getByText(/Email will be sent Jan 1, 2099/)).toBeVisible();
  await user.click(save);
  expect(await dialog.findByRole('alert')).toHaveTextContent(connectionError);
  await user.click(save);
  expect(api.update).toHaveBeenLastCalledWith(
    saved,
    { reminder: { days_before: 1, time: '10:00' } },
    expect.any(String),
  );
  expect(await screen.findByText('Reminder updated.')).toBeVisible();
});

it('keeps a new task draft separate from a slow email link', async () => {
  const user = userEvent.setup();
  history.replaceState(null, '', '/?task=one');
  const link = deferred<typeof task>();
  vi.mocked(api.task).mockReturnValueOnce(link.promise).mockResolvedValue(task);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  await user.type(screen.getByLabelText('Task name'), 'Write minutes');
  await act(async () => link.resolve(task));
  expect(screen.getByRole('dialog', { name: 'Create task' })).toBeVisible();
  expect(screen.getByLabelText('Task name')).toHaveValue('Write minutes');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByLabelText('Task name')).toHaveValue(task.title);
  expect(api.update).not.toHaveBeenCalled();
});

it('opens the task from an expired snooze link without submitting another snooze', async () => {
  const user = userEvent.setup();
  history.replaceState(null, '', '/?task=one&snooze=receipt');
  vi.mocked(api.task).mockResolvedValue({ ...task, snooze_available: false });
  await renderTaskList();
  const dialog = within(await screen.findByRole('dialog', { name: 'Snooze link expired' }));
  expect(location.search).toBe('');
  await user.click(dialog.getByRole('button', { name: 'Open task' }));
  expect(await screen.findByLabelText('Task name')).toHaveValue(task.title);
  expect(api.snooze).not.toHaveBeenCalled();
});

it('shows the current snooze if another tab uses the link before confirmation', async () => {
  const user = userEvent.setup();
  history.replaceState(null, '', '/?task=one&snooze=receipt');
  vi.mocked(api.task)
    .mockResolvedValueOnce(task)
    .mockResolvedValueOnce({
      ...task,
      snooze_available: false,
      snoozed_until: '2099-01-02T10:30:00Z',
    });
  vi.mocked(api.snooze).mockRejectedValueOnce(new NotFoundError());
  await renderTaskList();
  await user.click(await screen.findByRole('button', { name: 'Snooze 10 min' }));
  const dialog = await screen.findByRole('dialog', { name: 'Reminder already snoozed' });
  expect(dialog).toHaveTextContent('10:30 UTC');
  expect(screen.queryByRole('button', { name: 'Snooze 10 min' })).toBeNull();
  expect(api.snooze).toHaveBeenCalledTimes(1);
});

it('requires confirmation to snooze and leaves a failed request open for retry', async () => {
  const user = userEvent.setup();
  history.replaceState(null, '', '/?task=one&snooze=receipt');
  vi.mocked(api.task).mockResolvedValue(task);
  vi.mocked(api.snooze)
    .mockRejectedValueOnce(new Error(connectionError))
    .mockResolvedValueOnce(undefined);
  await renderTaskList();
  const modal = within(await screen.findByRole('dialog', { name: 'Snooze reminder' }));
  expect(modal.queryByText(task.title)).toBeNull();
  expect(location.search).toBe('');
  expect(api.snooze).not.toHaveBeenCalled();
  const confirm = modal.getByRole('button', { name: 'Snooze 10 min' });
  await user.click(confirm);
  expect(api.snooze).toHaveBeenCalledExactlyOnceWith('one', 'receipt', 10);
  expect(await modal.findByRole('alert')).toHaveTextContent(connectionError);
  expect(screen.queryByText('Reminder snoozed for 10 minutes.')).toBeNull();

  await user.click(confirm);
  expect(api.snooze).toHaveBeenCalledTimes(2);
  expect(api.snooze).toHaveBeenLastCalledWith('one', 'receipt', 10);
  expect(await screen.findByText('Reminder snoozed for 10 minutes.')).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('confirms a one-hour snooze without changing the task deadline', async () => {
  const user = userEvent.setup();
  history.replaceState(null, '', '/?task=one&snooze=receipt');
  vi.mocked(api.task).mockResolvedValue(task);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: '1 hour' }));
  expect(api.snooze).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Snooze 1 hour' }));
  expect(api.snooze).toHaveBeenCalledExactlyOnceWith('one', 'receipt', 60);
  expect(api.update).not.toHaveBeenCalled();
  expect(await screen.findByText('Reminder snoozed for 1 hour.')).toBeVisible();
});

it('does not offer to complete a task that is already done', async () => {
  history.replaceState(null, '', '/?task=one&complete=delivery');
  vi.mocked(api.task).mockResolvedValue({ ...task, completed: true });
  await renderTaskList();
  expect(await screen.findByText('This task is already complete.')).toBeVisible();
  expect(location.search).toBe('');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.completeReminder).not.toHaveBeenCalled();
});

it('consumes a completion link without changing the task on open or cancel', async () => {
  const user = userEvent.setup();
  history.replaceState(null, '', '/?task=one&complete=delivery');
  vi.mocked(api.task).mockResolvedValue(task);
  await renderTaskList();
  const modal = await screen.findByRole('dialog', { name: 'Complete task' });
  expect(location.search).toBe('');
  expect(modal).not.toHaveTextContent(task.title);
  await user.click(within(modal).getByRole('button', { name: 'Cancel' }));
  expect(api.completeReminder).not.toHaveBeenCalled();
  expect(api.update).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps a stale completion link open with the conflict and offers no undo', async () => {
  const user = userEvent.setup();
  history.replaceState(null, '', '/?task=one&complete=delivery');
  vi.mocked(api.task).mockResolvedValue(task);
  vi.mocked(api.completeReminder).mockRejectedValueOnce(
    new ConflictError('The occurrence changed.'),
  );
  await renderTaskList();
  const modal = within(screen.getByRole('dialog', { name: 'Complete task' }));
  await user.click(modal.getByRole('button', { name: 'Complete task' }));
  expect(api.completeReminder).toHaveBeenCalledExactlyOnceWith(
    task,
    'delivery',
    expect.any(String),
  );
  expect(modal.getByRole('alert')).toHaveTextContent('The occurrence changed.');
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(screen.queryByText('Task completed.')).toBeNull();
  expect(api.update).not.toHaveBeenCalled();
});

it.each([
  ['America/New_York', '2027-03-14', '03:30', 60, '2027-03-14T06:30Z'],
  ['America/New_York', '2027-03-14', '02:30', 0, '2027-03-14T07:00Z'],
  ['America/New_York', '2027-11-07', '01:30', 0, '2027-11-07T05:30Z'],
  ['America/New_York', '2027-11-07', '02:30', 60, '2027-11-07T06:30Z'],
  ['Australia/Lord_Howe', '2027-10-03', '02:10', 0, '2027-10-02T15:30Z'],
])('resolves %s %s %s with %i minutes lead across clock changes', (zone, day, clock, lead, utc) => {
  expect(reminderTime(day, clock, lead, zone)).toBe(Date.parse(utc));
});

it('skips the preview for out-of-range custom offsets', () => {
  expect(reminderTime('2027-03-14', '03:30', 1e20, 'America/New_York')).toBeNull();
});

it('previews a snooze until the schedule changes, using account time and date formats', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    timezone: 'America/Los_Angeles',
    date_format: 'DD/MM/YYYY',
    time_format: '12h',
  });
  serveTasks([
    {
      ...task,
      due_date: '2099-01-02',
      due_time: '00:15',
      reminder: 60,
      reminder_at: '2099-01-02T07:15:00Z',
      snoozed_until: '2099-01-02T08:10:00Z',
    },
  ]);
  await renderTaskList();
  expect(
    screen.getByRole('button', { name: 'Edit reminder for ' + task.title }),
  ).toHaveAccessibleDescription('Snoozed to 12:10 AM');
  await user.click(screen.getByRole('button', { name: task.title }));
  const reminder = screen.getByLabelText('Email reminder');
  expect(screen.getByText('Email will be sent 02/01/2099 at 12:10 AM PST.')).toBeVisible();
  await user.selectOptions(reminder, '30');
  expect(screen.getByText('Email will be sent 01/01/2099 at 11:45 PM PST.')).toBeVisible();
  await user.selectOptions(reminder, 'none');
  expect(screen.queryByText(/Email will be sent/)).toBeNull();
});

it('keeps invalid custom defaults out of the leave dialog and resets the picker on cancel', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    default_timed_reminder: 15,
  });
  await openReminders(user);
  const timed = () => screen.getByLabelText('Tasks with a due time');
  await user.selectOptions(timed(), 'custom');
  await user.clear(screen.getByLabelText('Minutes before'));
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Unsaved changes' }));
  expect(dialog.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(timed()).toHaveValue('15');
  expect(screen.queryByLabelText('Minutes before')).toBeNull();
  expect(api.savePreferences).not.toHaveBeenCalled();
});

it('retains the existing reminder while retyping a due date', async () => {
  const user = userEvent.setup();
  const timed = { ...task, reminder: 15, due_time: '10:00' };
  serveTasks([timed]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  const date = screen.getByLabelText('Due date');
  await user.clear(date);
  await user.type(date, '2099-01-02');
  expect(screen.getByRole('combobox', { name: 'Email reminder' })).toHaveValue('15');
  vi.mocked(api.update).mockResolvedValue({ ...timed, due_date: '2099-01-02' });
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(api.update).toHaveBeenCalledWith(timed, { due_date: '2099-01-02' }, expect.any(String));
});

it.each(['?task=one', '?task=one&snooze=receipt', '?task=one&complete=delivery'])(
  'reports a missing task once and clears the reminder link %s',
  async (query) => {
    history.replaceState(null, '', '/' + query);
    const message = "We couldn't find your task.";
    vi.mocked(api.task).mockRejectedValueOnce(new NotFoundError(message));
    await renderTaskList();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(location.search).toBe('');

    cleanup();
    await renderTaskList();
    expect(api.task).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('opens the task on reload after a connection failure and consumes the link', async () => {
  history.replaceState(null, '', '/?task=one');
  vi.mocked(api.task).mockRejectedValueOnce(new Error(connectionError)).mockResolvedValueOnce(task);
  await renderTaskList();
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection');
  expect(location.search).toBe('?task=one');

  cleanup();
  await renderTaskList();
  expect(await screen.findByLabelText('Task name')).toHaveValue(task.title);
  expect(location.search).toBe('');
});

it('keeps a cleared all-day reminder time empty until the user supplies a valid time', async () => {
  const user = userEvent.setup();
  await openReminders(user);
  await user.selectOptions(screen.getByLabelText('All-day tasks'), '1');
  const time = screen.getByLabelText('Reminder time');
  const save = screen.getByRole('button', { name: 'Save changes' });
  await user.clear(time);
  await user.tab();
  expect(time).toHaveValue('');
  expect(save).toBeDisabled();
  await user.type(time, '08:30');
  expect(save).toBeEnabled();
});

it('creates the dated task with the displayed None when preferences failed to load', async () => {
  const user = userEvent.setup();
  vi.mocked(api.preferences).mockRejectedValueOnce(new Error(connectionError));
  vi.mocked(api.create).mockResolvedValue(task);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  await user.type(screen.getByLabelText('Task name'), 'Collect parcel');
  await user.type(screen.getByLabelText('Due date'), '2099-01-02');
  expect(screen.getByLabelText('Email reminder')).toHaveValue('none');
  await user.click(screen.getByRole('button', { name: 'Add task' }));
  expect(api.create).toHaveBeenCalledWith(
    expect.objectContaining({ due_date: '2099-01-02', reminder: null }),
    expect.any(String),
  );
});

it('allows unrelated edits after a reminder passes but validates schedule changes', async () => {
  const user = userEvent.setup();
  const saved = {
    ...task,
    description: '',
    due_date: '2020-01-02',
    due_time: '13:45',
    overdue: true,
    reminder: 15,
  };
  serveTasks([saved]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  const reminder = () => screen.getByLabelText('Email reminder');
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(reminder()).toHaveValue('15');
  expect(screen.queryByText(/Email will be sent/)).toBeNull();
  expect(reminder()).toBeValid();
  await user.type(screen.getByLabelText('Description'), 'Follow up');
  expect(save).toBeEnabled();

  await user.selectOptions(reminder(), '30');
  expect(reminder()).toHaveAccessibleDescription(/This reminder time has passed/);
  expect(save).toBeDisabled();
  await user.selectOptions(reminder(), '15');
  expect(save).toBeEnabled();

  for (const [label, changed, original] of [
    ['Due time', '13:30', '13:45'],
    ['Due date', '2020-01-01', '2020-01-02'],
  ]) {
    const field = screen.getByLabelText(label);
    await user.clear(field);
    await user.type(field, changed);
    expect(reminder()).toHaveAccessibleDescription(/This reminder time has passed/);
    expect(save).toBeDisabled();
    await user.clear(field);
    await user.type(field, original);
    expect(reminder()).toBeValid();
    expect(save).toBeEnabled();
  }

  vi.mocked(api.update).mockResolvedValue({ ...saved, description: 'Follow up' });
  await user.click(save);
  expect(api.update).toHaveBeenCalledWith(saved, { description: 'Follow up' }, expect.any(String));
});

it('blocks past and incompatible reminders until the user corrects or clears them', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  await user.type(screen.getByLabelText('Task name'), 'Review invoices');
  await user.type(screen.getByLabelText('Due date'), '2020-01-01');
  const reminder = screen.getByRole('combobox', { name: 'Email reminder' });
  const add = screen.getByRole('button', { name: 'Add task' });
  await user.selectOptions(reminder, '0');
  const time = screen.getByLabelText('Reminder time');
  expect(reminder).toBeValid();
  expect(time).toHaveAccessibleDescription(/This reminder time has passed/);
  expect(time).toBeInvalid();
  expect(add).toBeDisabled();
  await user.click(add);
  expect(api.create).not.toHaveBeenCalled();

  const date = screen.getByLabelText('Due date');
  await user.clear(date);
  await user.type(date, '2099-01-01');
  expect(screen.getByLabelText('Email reminder')).toBeValid();
  expect(screen.getByText('Email will be sent Jan 1, 2099 at 09:00 UTC.')).toBeVisible();
  await user.selectOptions(screen.getByLabelText('Email reminder'), '1');
  expect(screen.getByText('Email will be sent Dec 31, 2098 at 09:00 UTC.')).toBeVisible();
  expect(add).toBeEnabled();

  await user.type(screen.getByLabelText('Due time'), '10:00');
  await user.tab();
  const incompatible = screen.getByLabelText('Email reminder');
  expect(incompatible).toHaveAccessibleDescription('Choose a compatible reminder or None.');
  expect(incompatible).toBeInvalid();
  expect(add).toBeDisabled();
  await user.selectOptions(incompatible, 'none');
  expect(incompatible).not.toHaveAttribute('aria-describedby');
  expect(incompatible).toBeValid();
  expect(add).toBeEnabled();
});

it('targets the all-day time for both day choices and prioritizes missing and malformed times', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T13:25Z'));
  await user.type(screen.getByLabelText('Task name'), 'Review invoices');
  await user.type(screen.getByLabelText('Due date'), '2026-12-29');
  const reminder = screen.getByLabelText('Email reminder');
  const add = screen.getByRole('button', { name: 'Add task' });
  await user.selectOptions(reminder, '0');
  const time = screen.getByLabelText('Reminder time');
  expect(time).toHaveValue('09:00');
  expect(time).toHaveAccessibleDescription(/This reminder time has passed/);
  expect(reminder).toBeValid();
  await user.clear(time);
  expect(time).toHaveAccessibleDescription('Choose a reminder time.');
  await user.type(time, '25:30');
  await user.tab();
  expect(time).toHaveAccessibleDescription('Enter a time like 15:30.');
  expect(add).toBeDisabled();
  await user.clear(time);
  await user.type(time, '13:26');
  expect(time).toBeValid();
  expect(add).toBeEnabled();
  await user.selectOptions(reminder, '1');
  expect(time).toHaveAccessibleDescription(/This reminder time has passed/);
  expect(reminder).toBeValid();
  expect(add).toBeDisabled();
  await user.selectOptions(reminder, 'none');
  expect(screen.queryByLabelText('Reminder time')).toBeNull();
  expect(add).toBeEnabled();
});

it('moves validation between a timed preset and custom minutes without stale errors', async () => {
  const user = userEvent.setup();
  serveTasks([{ ...task, due_time: '10:00' }]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-01-01T09:45Z'));
  const reminder = screen.getByLabelText('Email reminder');
  const save = screen.getByRole('button', { name: 'Save changes' });
  await user.selectOptions(reminder, '15');
  expect(reminder).toHaveAccessibleDescription(/This reminder time has passed/);
  await user.selectOptions(reminder, 'custom');
  const minutes = screen.getByLabelText('Minutes before');
  expect(reminder).toBeValid();
  expect(minutes).toHaveAccessibleDescription(/This reminder time has passed/);
  for (const value of ['0', '-1', '1.5', '40321']) {
    fireEvent.change(minutes, { target: { value } });
    expect(minutes).toHaveAccessibleDescription('Enter 1 to 40,320 minutes.');
    expect(save).toBeDisabled();
  }
  await user.clear(minutes);
  expect(minutes).toHaveAccessibleDescription('Enter a lead time.');
  await user.type(minutes, '14');
  expect(minutes).toBeValid();
  expect(save).toBeEnabled();
  await user.selectOptions(reminder, '0');
  expect(reminder).toBeValid();
  expect(save).toBeEnabled();
  await user.clear(screen.getByLabelText('Due time'));
  expect(reminder).toHaveAccessibleDescription('Choose a compatible reminder or None.');
  expect(save).toBeDisabled();
});

it('rechecks a reminder that passes while the editor stays open', async () => {
  const user = userEvent.setup();
  const timed = { ...task, due_date: '2099-01-01', due_time: '10:00', reminder: 15 };
  serveTasks([timed]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  const reminder = screen.getByLabelText('Email reminder');
  await user.selectOptions(reminder, '30');
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(save).toBeEnabled();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-01-01T09:30Z'));
  try {
    await user.click(save);
    expect(api.update).not.toHaveBeenCalled();
    expect(reminder).toHaveAccessibleDescription(/This reminder time has passed/);
    expect(save).toBeDisabled();
    await user.selectOptions(reminder, 'none');
    expect(save).toBeEnabled();
  } finally {
    clock.mockRestore();
  }
});

it('keeps saved custom minutes editable through a preset until explicitly selected', async () => {
  const user = userEvent.setup();
  serveTasks([{ ...task, due_date: '2099-01-02', due_time: '16:15', reminder: 6 }]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  const reminder = screen.getByLabelText('Email reminder');
  const minutes = screen.getByLabelText('Minutes before');
  expect(minutes).toHaveValue(6);
  await user.clear(minutes);
  await user.type(minutes, '15');
  expect(reminder).toHaveValue('custom');
  expect(minutes).toHaveFocus();
  await user.keyboard('0');
  expect(minutes).toHaveValue(150);
  await user.selectOptions(reminder, '15');
  expect(screen.queryByLabelText('Minutes before')).toBeNull();
});

it('keeps an empty custom lead invalid when retyping a timed task date', async () => {
  const user = userEvent.setup();
  serveTasks([{ ...task, due_time: '10:00', reminder: 45 }]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  await user.clear(screen.getByLabelText('Minutes before'));
  const date = screen.getByLabelText('Due date');
  await user.clear(date);
  await user.type(date, '2099-01-02');
  expect(screen.getByLabelText('Email reminder')).toHaveValue('custom');
  expect(screen.getByLabelText('Minutes before')).toHaveValue(null);
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(save).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Email reminder'), '0');
  expect(save).toBeEnabled();
});

it('requires reopening a completed task before adding a reminder', async () => {
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    default_view: 'completed',
  });
  serveTasks([{ ...task, completed: true, due_date: '2099-01-01', due_time: '10:00' }]);
  await renderTaskList();
  fireEvent.click(screen.getByRole('button', { name: task.title }));
  const select = screen.getByLabelText('Email reminder');
  fireEvent.change(select, { target: { value: '0' } });
  expect(select).toHaveAccessibleDescription(/Reopen this task/);
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
});
