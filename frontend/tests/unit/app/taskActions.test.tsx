import {
  personalWorkspace,
  workWorkspace,
  task,
  done,
  taskPage,
  workspaceOption,
  renderTaskList,
  serveTasks,
} from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { api } from '../../../src/shared/api';
import type { Task, TaskPage } from '../../../src/shared/contracts';
import { occurrence } from '../tasks';
import { deferred } from '../setup';

it.each(['restored', 'conflict'] as const)(
  'uses the toast action ID and refreshes the task after undo (%s)',
  async (outcome) => {
    const user = userEvent.setup();
    const completed = { ...task, completed: true };
    vi.mocked(api.update).mockImplementationOnce(async () => {
      serveTasks([completed, done]);
      return completed;
    });
    const conflict = 'This task has changed and can no longer be restored.';
    vi.mocked(api.undo).mockImplementationOnce(async () => {
      if (outcome === 'conflict') {
        serveTasks([{ ...task, title: 'Edited in another tab' }, done]);
        throw new Error(conflict);
      }
      serveTasks([task, done]);
    });
    render(<App />);
    await user.click(
      await screen.findByRole('checkbox', { name: `Mark ${task.title} as completed` }),
    );
    const toast = await screen.findByRole('status');
    expect(toast).toHaveTextContent('Task completed.');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument(),
    );
    const undoId = vi.mocked(api.update).mock.calls[0][2];
    expect(undoId).toBeTruthy();
    await user.click(within(toast).getByRole('button', { name: 'Undo' }));
    expect(api.undo).toHaveBeenCalledExactlyOnceWith(undoId);
    expect(toast).not.toBeInTheDocument();
    if (outcome === 'conflict') {
      expect(await screen.findByRole('button', { name: 'Edited in another tab' })).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent(conflict);
      expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
    } else {
      expect(await screen.findByRole('button', { name: task.title })).toBeVisible();
    }
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  },
);

it('completes and reopens a task after the API confirms the change', async () => {
  const user = userEvent.setup();
  const completedTask = { ...task, completed: true };
  const finish = deferred<Task>();
  const reopen = deferred<Task>();
  vi.mocked(api.update).mockReturnValueOnce(finish.promise).mockReturnValueOnce(reopen.promise);
  await renderTaskList();
  const checkbox = screen.getByRole('checkbox', { name: `Mark ${task.title} as completed` });
  vi.mocked(api.list).mockClear();
  await user.click(checkbox);
  expect(api.update).toHaveBeenCalledExactlyOnceWith(task, { completed: true }, expect.any(String));
  expect(checkbox).toBeDisabled();
  expect(checkbox).toHaveAttribute('aria-checked', 'false');
  expect(api.list).not.toHaveBeenCalled();
  expect(screen.queryByText('Task completed.')).not.toBeInTheDocument();
  serveTasks([completedTask, done]);
  await act(async () => finish.resolve(completedTask));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument(),
  );
  const navigation = within(screen.getByRole('navigation', { name: 'Task views' }));
  expect(navigation.getByRole('button', { name: /^My tasks/ })).toHaveTextContent('0');
  await user.click(navigation.getByRole('button', { name: /^Completed/ }));
  const completed = await screen.findByRole('checkbox', {
    name: `Mark ${task.title} as active`,
  });
  vi.mocked(api.list).mockClear();
  await user.click(completed);
  expect(api.update).toHaveBeenNthCalledWith(
    2,
    completedTask,
    { completed: false },
    expect.any(String),
  );
  expect(completed).toBeDisabled();
  expect(completed).toHaveAttribute('aria-checked', 'true');
  expect(api.list).not.toHaveBeenCalled();
  serveTasks([task, done]);
  await act(async () => reopen.resolve(task));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument(),
  );
  await user.click(navigation.getByRole('button', { name: /^My tasks/ }));
  expect(
    await screen.findByRole('checkbox', {
      name: `Mark ${task.title} as completed`,
    }),
  ).toHaveAttribute('aria-checked', 'false');
});

it.each([false, true])(
  'duplicates a task as active in its workspace when completed is %s',
  async (completed) => {
    const user = userEvent.setup();
    const source = {
      ...task,
      workspace_id: 'work',
      completed,
      due_date: completed ? null : task.due_date,
    };
    const copy = { ...source, id: 'copy', completed: false, created_at: '2026-11-01T12:00:00Z' };
    localStorage.setItem('kansodo.workspace.current', 'work');
    vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
    serveTasks([source]);
    vi.mocked(api.create).mockImplementation(async () => {
      serveTasks([source, copy]);
      return copy;
    });
    render(<App />);
    if (completed) {
      await waitFor(() => expect(screen.getByRole('button', { name: 'New task' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: /^Completed/ }));
    }
    const duplicate = await screen.findByRole('button', { name: `Duplicate ${source.title}` });
    const actions = duplicate.parentElement!;
    expect(
      within(actions)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([`Edit ${source.title}`, `Duplicate ${source.title}`, `Delete ${source.title}`]);
    await user.click(duplicate);
    expect(api.create).toHaveBeenCalledExactlyOnceWith(
      {
        workspace_id: 'work',
        title: source.title,
        description: source.description,
        priority: source.priority,
        due_date: source.due_date,
        reminder: null,
      },
      expect.any(String),
    );
    expect(api.update).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
    expect(await screen.findByRole('status')).toHaveTextContent('Task duplicated.');
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: source.title })).toHaveLength(completed ? 1 : 2),
    );
    expect(screen.getByRole('button', { name: /^My tasks/ })).toHaveTextContent(
      completed ? '1' : '2',
    );
    expect(screen.getByRole('button', { name: /^My tasks/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
    expect(workspaceOption(/^Work/)).toHaveTextContent(completed ? '1' : '2');
    await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
    if (completed) {
      await user.click(screen.getByRole('button', { name: /^Completed/ }));
      expect(
        await screen.findByRole('checkbox', { name: `Mark ${source.title} as active` }),
      ).toHaveAttribute('aria-checked', 'true');
    }
  },
);

it('disables task actions while duplicating and allows retry after failure', async () => {
  const user = userEvent.setup();
  const { promise, reject } = deferred<never>();
  vi.mocked(api.create).mockReturnValueOnce(promise);
  await renderTaskList();
  const duplicate = screen.getByRole('button', { name: `Duplicate ${task.title}` });
  await user.click(duplicate);
  for (const name of [
    `Edit ${task.title}`,
    `Duplicate ${task.title}`,
    `Delete ${task.title}`,
    task.title,
  ]) {
    expect(screen.getByRole('button', { name })).toBeDisabled();
  }
  expect(screen.getByRole('checkbox', { name: `Mark ${task.title} as completed` })).toBeDisabled();
  await user.click(duplicate);
  expect(api.create).toHaveBeenCalledOnce();
  await act(async () => reject(new Error("We couldn't duplicate your task.")));
  const banner = await screen.findByRole('alert');
  expect(banner).toHaveTextContent("We couldn't duplicate your task.");
  expect(banner).toAppearBefore(screen.getByRole('heading', { level: 1 }));
  expect(duplicate).toBeEnabled();
  expect(screen.getAllByRole('button', { name: task.title })).toHaveLength(1);
  expect(screen.queryByText('Task duplicated.')).not.toBeInTheDocument();
  vi.mocked(api.create).mockImplementationOnce(async () => {
    const copy = { ...task, id: 'copy' };
    serveTasks([task, done, copy]);
    return copy;
  });
  await user.click(duplicate);
  expect(api.create).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole('status')).toHaveTextContent('Task duplicated.');
  await waitFor(() => expect(screen.getAllByRole('button', { name: task.title })).toHaveLength(2));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('keeps the current workspace and filters when an earlier duplication finishes', async () => {
  const user = userEvent.setup();
  const { promise, resolve: finish } = deferred<Task>();
  vi.mocked(api.create).mockReturnValueOnce(promise);
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  const workTask = { ...done, id: 'work-done', workspace_id: 'work', title: 'Finished work' };
  serveTasks([task, workTask]);
  render(<App />);
  await user.click(await screen.findByRole('button', { name: `Duplicate ${task.title}` }));
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  await user.click(workspaceOption(/^Work/));
  await user.click(screen.getByRole('button', { name: /^Completed/ }));
  await user.type(screen.getByRole('textbox', { name: 'Search tasks' }), 'Finished');
  await screen.findByRole('button', { name: workTask.title });
  const copy = { ...task, id: 'copy' };
  serveTasks([task, copy, workTask]);
  await act(async () => finish(copy));
  expect(screen.getByRole('button', { name: 'Switch workspace, current: Work' })).toBeVisible();
  expect(screen.getByRole('button', { name: /^Completed/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(screen.getByRole('textbox', { name: 'Search tasks' })).toHaveValue('Finished');
  expect(await screen.findByRole('button', { name: workTask.title })).toBeVisible();
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  expect(workspaceOption(/^Personal/)).toHaveTextContent('2');
});

it('names the task and explains what deleting its series affects', async () => {
  serveTasks([occurrence]);
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: `Delete ${occurrence.title}` }));
  const dialog = screen.getByRole('dialog', { name: 'Delete this series?' });
  expect(within(dialog).getByText(occurrence.title, { selector: 'strong' })).toBeVisible();
  expect(dialog).toHaveTextContent(
    `Task ${occurrence.title} will be permanently deleted. No future occurrences will be created. Completed tasks will stay in your history.`,
  );
});

it('requires confirmation and keeps a task until deletion succeeds on retry', async () => {
  const user = userEvent.setup();
  vi.mocked(api.remove)
    .mockRejectedValueOnce(new Error('Deletion failed.'))
    .mockResolvedValueOnce(undefined);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: `Delete ${task.title}` }));
  expect(api.remove).not.toHaveBeenCalled();
  const dialog = screen.getByRole('dialog', { name: 'Delete this task?' });
  await user.click(within(dialog).getByRole('button', { name: 'Delete task' }));
  const banner = await within(dialog).findByRole('alert');
  expect(banner).toHaveTextContent('Deletion failed.');
  const description = within(dialog).getByText(/will be permanently deleted/);
  expect(description).toHaveTextContent(`Task ${task.title} will be permanently deleted.`);
  expect(within(description).getByText(task.title, { selector: 'strong' })).toBeVisible();
  expect(description).toAppearBefore(banner);
  expect(banner).toAppearBefore(within(dialog).getByRole('button', { name: 'Keep task' }));
  expect(screen.getByRole('button', { name: task.title })).toBeVisible();
  expect(screen.queryByText('Task deleted.')).not.toBeInTheDocument();
  serveTasks([done]);
  await user.click(within(dialog).getByRole('button', { name: 'Delete task' }));
  expect(api.remove).toHaveBeenCalledTimes(2);
  expect(api.remove).toHaveBeenCalledWith(task);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument(),
  );
  expect(await screen.findByRole('status')).toHaveTextContent('Task deleted.');
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

it('keeps a deleted task unavailable until the list has reloaded', async () => {
  const reload = deferred<TaskPage>();
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete ' + task.title }));
  vi.mocked(api.list).mockReturnValueOnce(reload.promise);
  vi.mocked(api.remove).mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
  await screen.findByText('Task deleted.');
  expect(screen.getByRole('button', { name: 'Duplicate ' + task.title })).toBeDisabled();
  await act(async () => reload.resolve(taskPage([])));
  expect(screen.queryByText(task.title)).toBeNull();
});

it('keeps 200 Unicode characters when pasting and editing a task title', async () => {
  const title = '📝'.repeat(199) + 'x';
  serveTasks([{ ...task, title }]);
  await renderTaskList(title);
  fireEvent.click(screen.getByRole('button', { name: title }));
  const input = screen.getByLabelText('Task name') as HTMLInputElement;
  expect(input).toHaveValue(title);
  fireEvent.change(input, { target: { value: title + 'z' } });
  expect(input).toHaveValue(title);
  fireEvent.change(input, { target: { value: 'a📝' + title.slice(2), selectionStart: 3 } });
  expect(input).toHaveValue('a' + title.slice(2));
  const notes = screen.getByLabelText('Description');
  fireEvent.change(notes, { target: { value: '📝'.repeat(5001) } });
  expect(notes).toHaveValue('📝'.repeat(5000));
});
