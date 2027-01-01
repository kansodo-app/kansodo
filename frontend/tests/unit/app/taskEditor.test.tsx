import {
  personalWorkspace,
  workWorkspace,
  task,
  done,
  taskPage,
  renderLoadedApp,
  renderTaskList,
  serveTasks,
} from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { api } from '../../../src/shared/api';
import type { Task, TaskPage } from '../../../src/shared/contracts';
import { deferred } from '../setup';

it('gates task submission on valid fields, including local date and time drafts', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  const dialog = within(screen.getByRole('dialog'));
  const title = dialog.getByLabelText('Task name');
  const date = dialog.getByLabelText('Due date');
  const time = dialog.getByLabelText('Due time');
  const add = dialog.getByRole('button', { name: 'Add task' });
  expect(add).toBeDisabled();
  await user.type(title, '   ');
  await user.tab();
  expect(title).toHaveAccessibleDescription('Enter a task name.');
  expect(add).toBeDisabled();
  await user.type(title, 'Return the books');
  expect(title).not.toHaveAttribute('aria-describedby');
  expect(add).toBeEnabled();
  await user.type(date, 'Feb 31, 2026');
  expect(add).toBeDisabled();
  await user.keyboard('{Enter}');
  expect(api.create).not.toHaveBeenCalled();
  await user.tab();
  expect(date).toHaveAccessibleDescription('Enter a date like Jan 31, 2026.');
  await user.click(dialog.getByRole('button', { name: 'Choose due date' }));
  await user.click(dialog.getByRole('button', { name: 'Today' }));
  expect(dialog.queryByRole('alert')).toBeNull();
  expect(add).toBeEnabled();
  await user.type(time, 'bad');
  expect(add).toBeDisabled();
  await user.clear(time);
  expect(add).toBeEnabled();
});

it('preserves a rejected task draft and displays it after a successful retry', async () => {
  const user = userEvent.setup();
  const created: Task = {
    ...task,
    id: 'three',
    title: 'Water the plants',
    description: '',
    priority: 'medium',
    due_date: null,
  };
  vi.mocked(api.create)
    .mockRejectedValueOnce(new Error('Server unavailable. Please try again.'))
    .mockImplementationOnce(async () => {
      serveTasks([task, done, created]);
      return created;
    });
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  await user.type(screen.getByRole('textbox', { name: 'Task name' }), 'Water the plants');
  await user.click(screen.getByRole('button', { name: 'Add task' }));
  const dialog = within(screen.getByRole('dialog'));
  const banner = await dialog.findByRole('alert');
  expect(banner).toHaveTextContent('Server unavailable');
  expect(dialog.getByRole('heading')).toAppearBefore(banner);
  expect(banner).toAppearBefore(dialog.getByLabelText('Workspace'));
  await user.click(within(banner).getByRole('button', { name: 'Dismiss error' }));
  expect(banner).not.toBeInTheDocument();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('textbox', { name: 'Task name' })).toHaveValue('Water the plants');
  expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Add task' }));
  expect(api.create).toHaveBeenCalledTimes(2);
  expect(api.create).toHaveBeenLastCalledWith(
    {
      workspace_id: 'personal',
      title: 'Water the plants',
      description: '',
      priority: 'medium',
      due_date: null,
    },
    expect.any(String),
  );
  expect(await screen.findByRole('button', { name: 'Water the plants' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it.each(['create', 'edit', 'edit-completed'] as const)(
  'saves the selected workspace when users %s a task',
  async (mode) => {
    const user = userEvent.setup();
    vi.mocked(api.workspaces).mockResolvedValue([
      personalWorkspace,
      { ...workWorkspace, open_count: 0 },
    ]);
    const source = { ...task, completed: mode === 'edit-completed' };
    const saved =
      mode === 'create'
        ? { ...task, id: 'new', title: 'Submit report', workspace_id: 'work' }
        : { ...source, workspace_id: 'work' };
    serveTasks([source]);
    if (mode === 'create') vi.mocked(api.create).mockResolvedValueOnce(saved);
    else vi.mocked(api.update).mockResolvedValueOnce(saved);
    await renderLoadedApp();
    if (mode === 'edit-completed') {
      expect(screen.getByRole('button', { name: 'New task' })).toBeEnabled();
      await user.click(
        within(screen.getByRole('navigation', { name: 'Task views' })).getByRole('button', {
          name: /^Completed/,
        }),
      );
    }
    await screen.findByRole('button', { name: task.title });
    await user.click(
      screen.getByRole('button', { name: mode === 'create' ? 'New task' : `Edit ${task.title}` }),
    );
    const dialog = within(
      screen.getByRole('dialog', { name: mode === 'create' ? 'Create task' : 'Edit task' }),
    );
    const workspace = dialog.getByRole('combobox', { name: 'Workspace' });
    expect(workspace).toHaveValue('personal');
    await user.selectOptions(workspace, 'work');
    if (mode === 'create') await user.type(dialog.getByLabelText('Task name'), saved.title);
    serveTasks(mode === 'create' ? [task, saved] : [saved]);
    await user.click(
      dialog.getByRole('button', { name: mode === 'create' ? 'Add task' : 'Save changes' }),
    );
    if (mode === 'create') {
      expect(api.create).toHaveBeenCalledWith(
        expect.objectContaining({ workspace_id: 'work', title: saved.title }),
        expect.any(String),
      );
    } else {
      expect(api.update).toHaveBeenCalledWith(
        source,
        expect.objectContaining({ workspace_id: 'work' }),
        expect.any(String),
      );
    }
    await screen.findByRole('button', { name: 'Switch workspace, current: Work' });
    expect(await screen.findByRole('button', { name: saved.title })).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('kansodo.workspace.current')).toBe('work');
    await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
    const options = within(screen.getByRole('group', { name: 'Your workspaces' }));
    expect(options.getByRole('button', { name: /^Personal/ })).toHaveTextContent(
      mode === 'create' ? '1' : '0',
    );
    expect(options.getByRole('button', { name: /^Work/ })).toHaveTextContent(
      mode === 'edit-completed' ? '0' : '1',
    );
  },
);

it('keeps the chosen workspace and task draft when saving fails', async () => {
  const user = userEvent.setup();
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  vi.mocked(api.update).mockRejectedValueOnce(new Error("We couldn't save your task."));
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: `Edit ${task.title}` }));
  const title = screen.getByLabelText('Task name');
  await user.clear(title);
  await user.type(title, 'Draft report');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Workspace' }), 'work');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't save your task.");
  expect(screen.getByRole('combobox', { name: 'Workspace' })).toHaveValue('work');
  expect(screen.getByLabelText('Task name')).toHaveValue('Draft report');
  expect(api.update).toHaveBeenCalledExactlyOnceWith(
    task,
    { title: 'Draft report', workspace_id: 'work' },
    expect.any(String),
  );
  expect(
    screen.getByRole('button', { name: 'Switch workspace, current: Personal' }),
  ).toBeInTheDocument();
});

it('edits a task and can clear its due date', async () => {
  const user = userEvent.setup();
  const edited = { ...task, title: 'A different plan', due_date: null };
  vi.mocked(api.update).mockResolvedValue(edited);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: `Edit ${task.title}` }));
  const title = screen.getByRole('textbox', { name: 'Task name' });
  await user.clear(title);
  await user.type(title, 'A different plan');
  await user.clear(screen.getByLabelText(/Due date/));
  serveTasks([edited, done]);
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(api.update).toHaveBeenCalledWith(
    task,
    { title: 'A different plan', due_date: null },
    expect.any(String),
  );
  expect(await screen.findByRole('button', { name: 'A different plan' })).toBeInTheDocument();
});

it.each(['create', 'duplicate', 'edit'] as const)(
  'undoes a task %s from the toast',
  async (action) => {
    const saved = {
      ...task,
      id: action === 'edit' ? task.id : 'copy',
      title: action === 'duplicate' ? task.title : 'Saved task',
    };
    const save = action === 'edit' ? api.update : api.create;
    vi.mocked(save).mockImplementationOnce(async () => {
      serveTasks(action === 'edit' ? [saved] : [task, saved]);
      return saved;
    });
    const reload = deferred<TaskPage>();
    vi.mocked(api.undo).mockImplementationOnce(async () => {
      vi.mocked(api.list).mockReturnValueOnce(reload.promise);
    });
    render(<App />);
    await screen.findByText(task.title);
    if (action === 'duplicate') {
      fireEvent.click(screen.getByLabelText(`Duplicate ${task.title}`));
    } else {
      fireEvent.click(
        action === 'edit'
          ? screen.getByLabelText(`Edit ${task.title}`)
          : screen.getByText('New task'),
      );
      fireEvent.change(screen.getByLabelText('Task name'), {
        target: { value: saved.title },
      });
      fireEvent.click(screen.getByText(action === 'edit' ? 'Save changes' : 'Add task'));
    }
    await waitFor(() =>
      expect(screen.getAllByText(saved.title)).toHaveLength(action === 'duplicate' ? 2 : 1),
    );
    const id =
      action === 'edit'
        ? vi.mocked(api.update).mock.calls[0][2]
        : vi.mocked(api.create).mock.calls[0][1];
    expect(id).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    });
    expect(api.undo).toHaveBeenCalledExactlyOnceWith(id);
    // Undo can remove the row or restore an older version of it.
    expect(screen.queryByText(saved.title)).toBeNull();
    await act(async () => reload.resolve(taskPage([task])));
    expect(screen.getByText(task.title)).toBeVisible();
  },
);

it('prevents saving an unchanged task, including after reverting edits', async () => {
  serveTasks([{ ...task, due_date: null }]);
  await renderTaskList();
  fireEvent.click(screen.getByRole('button', { name: `Edit ${task.title}` }));
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(save).toBeDisabled();
  const name = screen.getByLabelText('Task name');
  fireEvent.change(name, { target: { value: 'Read a book' } });
  expect(save).toBeEnabled();
  fireEvent.change(name, { target: { value: ` ${task.title} ` } });
  expect(save).toBeDisabled();
  const due = screen.getByLabelText('Due date');
  fireEvent.change(due, { target: { value: '2026-11-02' } });
  expect(save).toBeEnabled();
  fireEvent.change(due, { target: { value: '' } });
  expect(save).toBeDisabled();
  fireEvent.submit(save.closest('form')!);
  expect(api.update).not.toHaveBeenCalled();
});

it('preserves an untouched API description when editing priority', async () => {
  const imported = { ...task, description: '    first line\n    second line\n' };
  serveTasks([imported]);
  vi.mocked(api.update).mockResolvedValueOnce({ ...imported, priority: 'low' });
  await renderTaskList();
  fireEvent.click(screen.getByRole('button', { name: task.title }));
  fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'low' } });
  fireEvent.click(screen.getByText('Save changes'));
  await screen.findByText('Task updated.');
  expect(api.update).toHaveBeenCalledExactlyOnceWith(
    imported,
    { priority: 'low' },
    expect.any(String),
  );
});

it('enforces the ten-tag limit for keyboard selection and saves a replacement', async () => {
  const user = userEvent.setup();
  const ids = Array.from({ length: 10 }, (_, i) => 'Tag ' + i);
  const tagged = { ...task, tag_ids: ids };
  const replacement = [...ids.slice(1), 'Travel'];
  vi.mocked(api.tags).mockResolvedValue(
    [...ids, 'Travel'].map((id) => ({
      id,
      name: id,
      color: 'sage',
      task_count: ids.includes(id) ? 1 : 0,
    })),
  );
  vi.mocked(api.update).mockResolvedValue({ ...tagged, tag_ids: replacement });
  serveTasks([tagged]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: task.title }));
  const dialog = within(screen.getByRole('dialog'));
  const input = dialog.getByRole('textbox', { name: 'Tags' });
  const save = dialog.getByRole('button', { name: 'Save changes' });
  await user.type(input, 'trav{Enter}');
  expect(dialog.getByRole('button', { name: 'Travel' })).toBeDisabled();
  expect(dialog.queryByRole('button', { name: 'Create new tag' })).toBeNull();
  expect(save).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Remove tag Tag 0' }));
  await user.type(input, 'trav{Enter}{Escape}');
  expect(dialog.getByRole('button', { name: 'Remove tag Travel' })).toBeVisible();
  expect(input).toHaveValue('');
  expect(api.update).not.toHaveBeenCalled();
  await user.click(save);
  expect(api.update).toHaveBeenCalledExactlyOnceWith(
    tagged,
    { tag_ids: replacement },
    expect.any(String),
  );
});

it('assigns a deadline from No date and requires a date before saving a time', async () => {
  const user = userEvent.setup();
  const undated = { ...task, due_date: null };
  serveTasks([undated]);
  await renderTaskList();
  await user.click(screen.getByText('No date'));
  const editor = within(screen.getByRole('dialog', { name: 'Edit due date' }));
  const save = editor.getByRole('button', { name: 'Save changes' });
  const date = editor.getByLabelText('Due date');
  await user.type(editor.getByLabelText('Due time'), '13:30');
  expect(date).toHaveAccessibleDescription('Choose a due date for this time.');
  expect(save).toBeDisabled();
  await user.type(date, '2099-01-02');
  await user.click(save);
  expect(api.update).toHaveBeenCalledExactlyOnceWith(
    undated,
    { due_date: '2099-01-02', due_time: '13:30' },
    expect.any(String),
  );
});

it('requires a compatible reminder when quick editing a timed task into an all-day task', async () => {
  const user = userEvent.setup();
  const timed = { ...task, due_time: '14:00', reminder: 30 };
  serveTasks([timed]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'Edit due date for ' + task.title }));
  const editor = within(screen.getByRole('dialog', { name: 'Edit due date' }));
  const save = editor.getByRole('button', { name: 'Save changes' });
  await user.clear(editor.getByLabelText('Due time'));
  const reminder = editor.getByLabelText('Email reminder');
  expect(reminder).toHaveAccessibleDescription('Choose a compatible reminder or None.');
  expect(save).toBeDisabled();
  await user.selectOptions(reminder, '1');
  await user.click(save);
  expect(api.update).toHaveBeenCalledExactlyOnceWith(
    timed,
    { due_time: null, reminder: { days_before: 1, time: '09:00' } },
    expect.any(String),
  );
});
