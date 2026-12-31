import {
  personalWorkspace,
  workWorkspace,
  task,
  done,
  taskPage,
  workspaceOption,
  renderTaskList,
  openAccount,
  mockPreferenceSave,
  serveTasks,
} from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { api } from '../../../src/shared/api';
import { defaultPreferences } from '../../../src/shared/contracts';
import type { Preferences, TaskPage, Workspace } from '../../../src/shared/contracts';
import { deferred } from '../setup';

it('recognizes the primary workspace even after a rename or a change in list order', async () => {
  const user = userEvent.setup();
  vi.mocked(api.workspaces).mockResolvedValue([
    { ...workWorkspace, name: 'Personal' },
    { ...personalWorkspace, name: 'Home' },
  ]);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: 'Switch workspace, current: Home' }));
  expect(screen.queryByRole('button', { name: 'Delete workspace' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Edit workspace' }));
  expect(screen.getByText(/This is your primary workspace/)).toBeVisible();
});

it('switches workspaces, resets filters, and remembers the selection', async () => {
  const user = userEvent.setup();
  const workTask = {
    ...task,
    id: 'work-task',
    workspace_id: 'work',
    title: 'Review the launch checklist',
  };
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  serveTasks([task, done, workTask]);
  await renderTaskList();
  expect(screen.getByText('task to make your own')).toBeVisible();
  expect(screen.getByText('small win, well earned')).toBeVisible();
  expect(screen.getByText("Hello, Alex. Let's make room for what matters.")).toBeInTheDocument();
  await user.type(screen.getByRole('textbox', { name: 'Search tasks' }), 'reading');
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  expect(workspaceOption(/^Personal/)).toHaveAccessibleName(/1 open task$/);
  expect(screen.getByRole('button', { name: 'Edit workspace' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Delete workspace' })).not.toBeInTheDocument();
  await user.click(workspaceOption(/^Work/));
  await screen.findByRole('button', { name: workTask.title });
  expect(screen.getByText("Hello, Alex. Let's make room for what matters.")).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Search tasks' })).toHaveValue('');
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ workspace_id: 'work', page: 1, query: '' }),
  );
  expect(localStorage.getItem('kansodo.workspace.current')).toBe('work');
  expect(document.querySelector('.workspace-eyebrow')).toHaveTextContent('Work');
  await user.click(screen.getByRole('button', { name: 'New task' }));
  expect(
    within(screen.getByRole('dialog', { name: 'Create task' })).getByRole('combobox', {
      name: 'Workspace',
    }),
  ).toHaveValue('work');
});

it('restores a remembered workspace and ignores unavailable saved selections', async () => {
  localStorage.setItem('kansodo.workspace.current', 'work');
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  const workTask = { ...task, workspace_id: 'work', title: 'A work task' };
  serveTasks([task, workTask]);
  const mounted = render(<App />);
  await screen.findByRole('button', { name: workTask.title });
  expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
  mounted.unmount();
  localStorage.setItem('kansodo.workspace.current', 'someone-elses-workspace');
  await renderTaskList();
  expect(screen.queryByRole('button', { name: workTask.title })).not.toBeInTheDocument();
});

it.each(['preferences-first', 'workspaces-first'])(
  'opens the preferred workspace when %s resolves first',
  async (order) => {
    const preferences = deferred<Preferences>();
    const workspaces = deferred<Workspace[]>();
    vi.mocked(api.preferences).mockReturnValueOnce(preferences.promise);
    vi.mocked(api.workspaces).mockReturnValueOnce(workspaces.promise);
    localStorage.setItem('kansodo.workspace.current', 'personal');
    const workTask = { ...task, workspace_id: 'work', title: 'My preferred workspace' };
    serveTasks([task, workTask]);
    render(<App />);
    const saved = { ...defaultPreferences, preferred_workspace_id: 'work' };
    const loadPreferences = () => preferences.resolve(saved);
    const loadWorkspaces = () => workspaces.resolve([personalWorkspace, workWorkspace]);
    const [first, second] =
      order === 'preferences-first'
        ? [loadPreferences, loadWorkspaces]
        : [loadWorkspaces, loadPreferences];
    await act(async () => first());
    expect(api.list).not.toHaveBeenCalled();
    await act(async () => second());
    expect(await screen.findByRole('button', { name: workTask.title })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Switch workspace, current: Work' }),
    ).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith(
      expect.any(AbortSignal),
      expect.objectContaining({ workspace_id: 'work' }),
    );
    expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
    expect(localStorage.getItem('kansodo.workspace.current')).toBe('work');
  },
);

it('applies a preferred workspace while keeping account preferences open and allows manual switching', async () => {
  const user = userEvent.setup();
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  const workTask = { ...task, workspace_id: 'work', title: 'A work task' };
  serveTasks([task, workTask]);
  mockPreferenceSave();
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await screen.findByLabelText('Preferred workspace');
  await user.selectOptions(screen.getByLabelText('Preferred workspace'), 'work');
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  await screen.findByText('Preferences saved.');
  expect(screen.getByRole('heading', { name: 'Your account' })).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Switch workspace, current: Work' }),
  ).toBeInTheDocument();
  expect(api.savePreferences).toHaveBeenCalledWith(
    expect.objectContaining({ preferred_workspace_id: 'work' }),
  );
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(await screen.findByRole('button', { name: workTask.title })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  await user.click(workspaceOption(/^Personal/));
  expect(await screen.findByRole('button', { name: task.title })).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Switch workspace, current: Personal' }),
  ).toBeInTheDocument();
});

it('preserves a rejected workspace draft, then creates a workspace and its first task', async () => {
  const user = userEvent.setup();
  const created: Workspace = {
    id: 'side-projects',
    name: 'Side projects',
    color: 'mint',
    icon: 'nature',
    is_primary: false,
    open_count: 0,
  };
  vi.mocked(api.createWorkspace)
    .mockRejectedValueOnce(new Error('You already have a workspace with that name.'))
    .mockResolvedValueOnce(created);
  const firstTask = {
    ...task,
    id: 'new',
    workspace_id: created.id,
    title: 'Build a reading tracker',
  };
  vi.mocked(api.create).mockImplementationOnce(async () => {
    serveTasks([task, firstTask]);
    return firstTask;
  });
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  await user.click(screen.getByRole('button', { name: 'Create workspace' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Create workspace' }));
  const name = dialog.getByLabelText('Name', { exact: true });
  expect(name).toHaveFocus();
  for (const color of ['Marigold', 'Teal', 'Indigo']) {
    const swatch = dialog.getByRole('radio', { name: color });
    await user.click(swatch);
    expect(swatch).toBeChecked();
    expect(document.querySelector('.workspace-preview .workspace-icon')).toHaveClass(
      `workspace-${color.toLowerCase()}`,
    );
  }
  expect(dialog.getByLabelText('Name')).toHaveProperty(
    'validationMessage',
    'Enter a workspace name.',
  );
  fireEvent.change(name, { target: { value: 'Personal' } });
  await user.click(dialog.getByRole('radio', { name: 'Mint' }));
  await user.click(dialog.getByRole('radio', { name: 'Nature' }));
  await user.click(dialog.getByRole('button', { name: 'Create workspace' }));
  const banner = await dialog.findByRole('alert');
  expect(banner).toHaveTextContent('already have a workspace');
  expect(dialog.getByText('Tasks stay separate in each workspace.')).toAppearBefore(banner);
  expect(banner).toAppearBefore(dialog.getByLabelText('Name'));
  expect(dialog.getByLabelText('Name', { exact: true })).toHaveValue('Personal');
  expect(dialog.getByRole('radio', { name: 'Mint' })).toBeChecked();
  expect(dialog.getByRole('radio', { name: 'Nature' })).toBeChecked();
  fireEvent.change(name, { target: { value: created.name } });
  await user.click(dialog.getByRole('button', { name: 'Create workspace' }));
  await screen.findByRole('button', { name: 'Switch workspace, current: Side projects' });
  expect(screen.getByRole('button', { name: /^Switch workspace/ })).toHaveFocus();
  expect(api.createWorkspace).toHaveBeenCalledWith({
    name: 'Side projects',
    color: 'mint',
    icon: 'nature',
  });
  expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'New task' }));
  fireEvent.change(screen.getByLabelText('Task name'), { target: { value: firstTask.title } });
  await user.click(screen.getByRole('button', { name: 'Add task' }));
  expect(await screen.findByRole('button', { name: firstTask.title })).toBeVisible();
  expect(api.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspace_id: created.id, title: firstTask.title }),
    expect.any(String),
  );
  expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
});

it('preserves a new workspace when an earlier focus refresh finishes late', async () => {
  await renderTaskList();
  fireEvent.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Work' } });
  const { promise, resolve: finish } = deferred<Workspace[]>();
  vi.mocked(api.workspaces).mockReturnValueOnce(promise);
  fireEvent.focus(window);
  vi.mocked(api.createWorkspace).mockResolvedValue(workWorkspace);
  fireEvent.click(dialog.getByRole('button', { name: 'Create workspace' }));
  await screen.findByLabelText('Switch workspace, current: Work');
  await act(async () => finish([personalWorkspace]));
  expect(screen.getByLabelText('Switch workspace, current: Work')).toBeEnabled();
});

it('requires a new destination when another tab deletes the selected workspace', async () => {
  vi.mocked(api.workspaces).mockResolvedValueOnce([personalWorkspace, workWorkspace]);
  await renderTaskList();
  fireEvent.click(screen.getByRole('button', { name: 'New task' }));
  const workspace = screen.getByRole('combobox', { name: 'Workspace' });
  expect(screen.getByLabelText('Task name')).toHaveProperty(
    'validationMessage',
    'Enter a task name.',
  );
  fireEvent.change(workspace, { target: { value: 'work' } });
  fireEvent.change(screen.getByLabelText('Task name'), { target: { value: task.title } });
  await act(async () => fireEvent.focus(window));
  expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
  expect(workspace).toBeInvalid();
  expect(workspace).toHaveProperty('validationMessage', 'Choose a workspace for this task.');
  fireEvent.change(workspace, { target: { value: 'personal' } });
  expect(workspace).toBeValid();
  expect(screen.queryByRole('alert')).toBeNull();
  vi.mocked(api.create).mockResolvedValue(task);
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  expect(api.create).toHaveBeenCalledWith(
    expect.objectContaining({ title: task.title, workspace_id: 'personal' }),
    expect.any(String),
  );
});

it('edits workspace details and keeps the draft when saving fails', async () => {
  const user = userEvent.setup();
  localStorage.setItem('kansodo.workspace.current', 'work');
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  serveTasks([{ ...task, workspace_id: 'work' }]);
  const saved = {
    ...workWorkspace,
    name: 'Projects',
    color: 'ocean' as const,
    icon: 'goals' as const,
  };
  vi.mocked(api.updateWorkspace)
    .mockRejectedValueOnce(new Error('That name is already in use.'))
    .mockResolvedValueOnce(saved);
  await renderTaskList();
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  await user.click(screen.getByRole('button', { name: 'Edit workspace' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Edit workspace' }));
  expect(dialog.getByLabelText('Name', { exact: true })).toHaveValue('Work');
  await user.clear(dialog.getByLabelText('Name', { exact: true }));
  await user.type(dialog.getByLabelText('Name', { exact: true }), 'Projects');
  await user.click(dialog.getByRole('radio', { name: 'Ocean' }));
  await user.click(dialog.getByRole('radio', { name: 'Goals' }));
  await user.click(dialog.getByRole('button', { name: 'Save changes' }));
  const banner = await dialog.findByRole('alert');
  expect(banner).toHaveTextContent('That name is already in use.');
  expect(dialog.getByText('Tasks stay separate in each workspace.')).toAppearBefore(banner);
  expect(banner).toAppearBefore(dialog.getByLabelText('Name'));
  expect(dialog.getByLabelText('Name', { exact: true })).toHaveValue('Projects');
  expect(dialog.getByRole('radio', { name: 'Ocean' })).toBeChecked();
  expect(dialog.getByRole('radio', { name: 'Goals' })).toBeChecked();
  await user.click(dialog.getByRole('button', { name: 'Save changes' }));
  await screen.findByRole('button', { name: 'Switch workspace, current: Projects' });
  expect(api.updateWorkspace).toHaveBeenLastCalledWith('work', {
    name: 'Projects',
    color: 'ocean',
    icon: 'goals',
  });
  expect(document.querySelector('.workspace-eyebrow')).toHaveTextContent('Projects');
  expect(screen.getByRole('button', { name: task.title })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('moves tasks and updates the preference when a workspace is deleted, and preserves failed deletion choices', async () => {
  const user = userEvent.setup();
  const planning: Workspace = {
    ...workWorkspace,
    id: 'planning',
    name: 'Planning',
    open_count: 0,
  };
  vi.mocked(api.workspaces).mockResolvedValue([
    { ...personalWorkspace, open_count: 0 },
    workWorkspace,
    planning,
  ]);
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    preferred_workspace_id: 'work',
  });
  const workTask = { ...task, workspace_id: 'work' };
  serveTasks([workTask]);
  vi.mocked(api.removeWorkspace)
    .mockRejectedValueOnce(new Error("We couldn't move your tasks."))
    .mockResolvedValueOnce(undefined);
  await renderTaskList();
  async function openDeletion() {
    await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
    await user.click(screen.getByRole('button', { name: 'Delete workspace' }));
    return within(screen.getByRole('dialog', { name: 'Delete workspace?' }));
  }
  let dialog = await openDeletion();
  expect(dialog.getByRole('combobox', { name: 'Move tasks to' })).toHaveValue('personal');
  expect(dialog.queryByRole('option', { name: 'Work' })).not.toBeInTheDocument();
  expect(dialog.getByText('Work', { selector: 'strong' })).toBeInTheDocument();
  expect(screen.getByRole('dialog', { name: 'Delete workspace?' })).toHaveTextContent(
    'Workspace Work will be permanently deleted. All its tasks, including completed tasks, will move to the workspace you choose below',
  );
  await user.click(dialog.getByRole('button', { name: 'Keep workspace' }));
  expect(api.removeWorkspace).not.toHaveBeenCalled();
  dialog = await openDeletion();
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Move tasks to' }), 'planning');
  await user.click(dialog.getByRole('button', { name: 'Delete workspace' }));
  const banner = await dialog.findByRole('alert');
  expect(banner).toHaveTextContent("We couldn't move your tasks.");
  expect(dialog.getByText(/including completed tasks/)).toAppearBefore(banner);
  expect(banner).toAppearBefore(dialog.getByLabelText('Move tasks to'));
  expect(dialog.getByRole('combobox', { name: 'Move tasks to' })).toHaveValue('planning');
  expect(
    screen.getByRole('button', { name: 'Switch workspace, current: Work' }),
  ).toBeInTheDocument();
  serveTasks([{ ...workTask, workspace_id: 'planning' }]);
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    preferred_workspace_id: 'planning',
  });
  await user.click(dialog.getByRole('button', { name: 'Delete workspace' }));
  await screen.findByRole('button', { name: 'Switch workspace, current: Planning' });
  expect(api.removeWorkspace).toHaveBeenLastCalledWith('work', 'planning');
  expect(await screen.findByRole('button', { name: task.title })).toBeInTheDocument();
  expect(localStorage.getItem('kansodo.workspace.current')).toBe('planning');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  expect(
    within(screen.getByRole('group', { name: 'Your workspaces' })).queryByRole('button', {
      name: /^Work/,
    }),
  ).not.toBeInTheDocument();
  await user.keyboard('{Escape}');
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  expect(await screen.findByLabelText('Preferred workspace')).toHaveValue('planning');
});

it('blocks private tasks until retrying a failed workspace load succeeds', async () => {
  vi.mocked(api.workspaces).mockRejectedValueOnce(new Error('Workspaces unavailable.'));
  render(<App />);
  await screen.findByText('Workspaces unavailable', { exact: true });
  expect(screen.getByRole('button', { name: /^Switch workspace$/ })).toBeDisabled();
  expect(screen.queryByText('Workspaces unavailable.', { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(api.list).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'New task' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('button', { name: task.title })).toBeVisible();
  expect(api.workspaces).toHaveBeenCalledTimes(2);
  expect(api.create).not.toHaveBeenCalled();
});

it('ignores task responses from a workspace that is no longer selected', async () => {
  const user = userEvent.setup();
  vi.mocked(api.workspaces).mockResolvedValue([personalWorkspace, workWorkspace]);
  const { promise, resolve } = deferred<TaskPage>();
  vi.mocked(api.list).mockReturnValueOnce(promise);
  serveTasks([{ ...task, workspace_id: 'work', title: 'Work only' }]);
  render(<App />);
  await waitFor(() => expect(api.list).toHaveBeenCalled());
  await user.click(screen.getByRole('button', { name: /^Switch workspace/ }));
  await user.click(workspaceOption(/^Work/));
  await screen.findByRole('button', { name: 'Work only' });
  await act(async () => resolve(taskPage([task])));
  expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Work only' })).toBeInTheDocument();
});
