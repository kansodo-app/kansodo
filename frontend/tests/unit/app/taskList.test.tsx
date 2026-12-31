import {
  task,
  done,
  taskCheckboxes,
  taskPage,
  taskPages,
  pageButton,
  pagedTasks,
  renderLoadedApp,
  renderTaskList,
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

it('requests each deadline view for the displayed day and renders its results', async () => {
  const user = userEvent.setup();
  freezeDate('2026-11-01T12:00:00Z');
  serveTasks([
    { ...task, id: '1', title: 'Past', due_date: '2026-10-31' },
    { ...task, id: '2', title: 'Now', due_date: '2026-11-01' },
    { ...task, id: '3', title: 'Later', due_date: '2026-11-02' },
    { ...task, id: '4', title: 'No deadline', due_date: null },
    { ...done, due_date: '2026-11-01' },
  ]);
  render(<App />);
  for (const [view, title] of [
    ['Today', 'Now'],
    ['Overdue', 'Past'],
    ['Upcoming', 'Later'],
  ]) {
    await user.click(await screen.findByRole('button', { name: view + ' 1' }));
    await screen.findByRole('button', { name: title });
    expect(api.list).toHaveBeenLastCalledWith(
      expect.any(AbortSignal),
      expect.objectContaining({ view: view.toLowerCase(), today: '2026-11-01' }),
    );
    expect(taskCheckboxes()).toHaveLength(1);
    if (view === 'Overdue') {
      expect(
        screen.getByRole('button', { name: 'Edit due date for Past' }),
      ).toHaveAccessibleDescription('Overdue, Oct 31, 2026');
    }
  }
});

it('limits tags to two per task and expands only the selected row', async () => {
  const tags = ['Home', 'Repairs', 'Shopping', 'Weekend'];
  vi.mocked(api.tags).mockResolvedValue(
    tags.map((id, index) => ({ id, name: id, color: 'sage', task_count: [3, 3, 2, 1][index] })),
  );
  const tasks = [2, 3, 4].map((count) => ({
    ...task,
    id: String(count),
    title: `Task with ${count} tags`,
    tag_ids: tags.slice(0, count),
  }));
  serveTasks(tasks);
  await renderLoadedApp();
  for (const { title, tag_ids } of tasks) {
    const row = within(screen.getByRole('button', { name: title }).closest('li')!);
    expect(row.getByLabelText('Filter by Home')).toBeVisible();
    expect(row.getByLabelText('Filter by Repairs')).toBeVisible();
    expect(row.getAllByLabelText(/^Filter by /)).toHaveLength(2);
    if (tag_ids.length === 2) {
      expect(row.queryByText(/^\+\d+$/)).toBeNull();
      continue;
    }
    fireEvent.click(row.getByRole('button', { name: '+' + (tag_ids.length - 2) }));
    for (const tag of tag_ids) expect(row.getByLabelText(`Filter by ${tag}`)).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Show less' })).toHaveLength(1);
    fireEvent.click(row.getByRole('button', { name: 'Show less' }));
    expect(row.getAllByLabelText(/^Filter by /)).toHaveLength(2);
    expect(row.queryByLabelText('Filter by Shopping')).toBeNull();
  }
});

it('jumps between the first and last task pages with 25 tasks per full page', async () => {
  const user = userEvent.setup();
  serveTasks(pagedTasks(153));
  await renderLoadedApp();
  expect(taskPages().getByText('Page 1 of 7')).toBeVisible();
  expect(pageButton('First page')).toBeDisabled();
  await user.click(pageButton('Last page'));
  expect(taskPages().getByText('Page 7 of 7')).toBeVisible();
  expect(pageButton('Last page')).toBeDisabled();
  expect(taskCheckboxes()).toHaveLength(3);
  await user.click(pageButton('First page'));
  expect(taskPages().getByText('Page 1 of 7')).toBeVisible();
  expect(pageButton('First page')).toBeDisabled();
  expect(taskPages().queryByRole('combobox')).toBeNull();
  expect(taskCheckboxes()).toHaveLength(25);
  expect(screen.queryByLabelText('Rows per page')).not.toBeInTheDocument();
  expect(screen.queryByText(/^Showing /)).not.toBeInTheDocument();
});

it('moves the numbered page buttons as the selected task page changes', async () => {
  const user = userEvent.setup();
  serveTasks(pagedTasks(153));
  await renderLoadedApp();
  for (const [page, firstTask] of [
    [4, 75],
    [6, 125],
    [7, 150],
  ]) {
    await user.click(pageButton(`Page ${page}`));
    expect(api.list).toHaveBeenLastCalledWith(
      expect.any(AbortSignal),
      expect.objectContaining({ page, page_size: 25 }),
    );
    expect(taskPages().getByText(`Page ${page} of 7`)).toBeVisible();
    expect(pageButton(`Page ${page}`)).toHaveAttribute('aria-current', 'page');
    const title = screen.getByText(`Paged task ${firstTask}`);
    expect(title).toHaveRole('button');
    expect(title).toHaveAccessibleName(`Paged task ${firstTask}`);
    expect(title).toBeVisible();
  }
  expect(taskCheckboxes()).toHaveLength(3);
});

it('expands descriptions and collapses navigation without changing views', async () => {
  const user = userEvent.setup();
  serveTasks([{ ...task, description: 'First line\nSecond line' }]);
  render(<App />);
  const expand = await screen.findByRole('button', {
    name: `Show more of the description for ${task.title}`,
  });
  await user.click(expand);
  expect(expand).toHaveAttribute('aria-expanded', 'true');
  expect(expand).toHaveAccessibleName(`Show less of the description for ${task.title}`);
  await user.click(expand);
  expect(expand).toHaveAttribute('aria-expanded', 'false');
  await user.click(screen.getByLabelText('Collapse sidebar'));
  expect(screen.getByLabelText('Expand sidebar')).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: /^My tasks/ })).toHaveAttribute('aria-current', 'page');
});

it('paginates completed tasks, remembers pages across views, and keeps counts', async () => {
  const user = userEvent.setup();
  const tasks = pagedTasks(26, true);
  serveTasks(tasks);
  vi.mocked(api.preferences).mockResolvedValue({
    ...defaultPreferences,
    default_view: 'completed',
  });
  await renderLoadedApp();
  const navigation = within(screen.getByRole('navigation', { name: 'Task views' }));
  expect(navigation.getByRole('button', { name: /^Completed/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(screen.getByRole('navigation', { name: 'Task pages' })).toHaveTextContent('Page 1 of 2');
  expect(taskCheckboxes()).toHaveLength(25);
  expect(navigation.getByRole('button', { name: /^My tasks/ })).toHaveTextContent('0');
  expect(navigation.getByRole('button', { name: /^Completed/ })).toHaveTextContent('26');
  expect(pageButton('Previous')).toBeDisabled();
  await user.click(pageButton('Next'));
  await screen.findByText('Page 2 of 2');
  expect(taskCheckboxes()).toHaveLength(1);
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({
      page: 2,
      page_size: 25,
      view: 'completed',
    }),
  );
  expect(pageButton('Next')).toBeDisabled();
  await user.click(pageButton('Previous'));
  await screen.findByText('Page 1 of 2');
  await user.click(pageButton('Next'));
  await screen.findByText('Page 2 of 2');
  await user.click(navigation.getByRole('button', { name: /^My tasks/ }));
  await user.click(navigation.getByRole('button', { name: /^Completed/ }));
  await screen.findByText('Page 2 of 2');
  await user.click(screen.getByRole('textbox', { name: 'Search tasks' }));
  await user.paste('Paged task 25');
  await waitFor(() =>
    expect(screen.queryByRole('navigation', { name: 'Task pages' })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('button', { name: 'Paged task 25' })).toBeVisible();
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ page: 1, query: 'Paged task 25', view: 'completed' }),
  );
  expect(navigation.getByRole('button', { name: /^Completed/ })).toHaveTextContent('26');
});

it('returns to the previous page after deleting the last task on a page', async () => {
  const user = userEvent.setup();
  const tasks = pagedTasks(26);
  serveTasks(tasks);
  vi.mocked(api.remove).mockImplementationOnce(async () => serveTasks(tasks.slice(0, 25)));
  await renderLoadedApp();
  expect(taskPages().getByText('Page 1 of 2')).toBeVisible();
  await user.click(pageButton('Next'));
  await user.click(await screen.findByRole('button', { name: 'Delete Paged task 25' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete task' }));
  expect(api.remove).toHaveBeenCalledExactlyOnceWith(tasks[25]);
  await waitFor(() => expect(taskCheckboxes()).toHaveLength(25));
  expect(screen.queryByRole('navigation', { name: 'Task pages' })).not.toBeInTheDocument();
  expect(document.querySelector('.list-footer')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Paged task 25' })).not.toBeInTheDocument();
});

it('ignores a page response that arrives after the view changes', async () => {
  const user = userEvent.setup();
  const { promise, resolve } = deferred<TaskPage>();
  vi.mocked(api.list).mockReturnValueOnce(promise);
  render(<App />);
  await waitFor(() => expect(api.list).toHaveBeenCalled());
  await user.click(
    within(screen.getByRole('navigation', { name: 'Task views' })).getByRole('button', {
      name: /^Completed/,
    }),
  );
  await screen.findByRole('button', { name: done.title });
  await act(async () => resolve(taskPage([task])));
  expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: done.title })).toBeInTheDocument();
});

it('shows open tasks by default, searches descriptions, and filters by priority', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  expect(screen.queryByLabelText('Task status')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'All tasks' })).not.toBeInTheDocument();
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ view: 'all', status: 'open' }),
  );
  expect(screen.getByRole('button', { name: /^My tasks/ })).toHaveTextContent('1');
  expect(screen.queryByRole('button', { name: done.title })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), {
    target: { value: 'little reading' },
  });
  await waitFor(() =>
    expect(api.list).toHaveBeenLastCalledWith(
      expect.any(AbortSignal),
      expect.objectContaining({ query: 'little reading', status: 'open' }),
    ),
  );
  expect(screen.getByRole('button', { name: task.title })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Filters' }));
  await user.click(screen.getByRole('checkbox', { name: 'Low' }));
  await user.click(await screen.findByRole('button', { name: 'Show 0 tasks' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument(),
  );
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ query: 'little reading', priority: ['low'] }),
  );
  expect(
    screen.getByRole('heading', { level: 2, name: 'Nothing here just yet.' }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(screen.getByRole('textbox', { name: 'Search tasks' })).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Clear all' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Filters' }));
  await user.click(screen.getByRole('button', { name: 'Clear all' }));
  await user.click(await screen.findByRole('button', { name: 'Show 1 task' }));
  await user.click(screen.getByRole('button', { name: /^Upcoming/ }));
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ view: 'upcoming', query: '' }),
  );
  expect(screen.getByRole('button', { name: task.title })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: done.title })).not.toBeInTheDocument();
});

it('keeps search input responsive and sends one request after continuous typing', async () => {
  await renderTaskList();
  vi.useFakeTimers();
  try {
    vi.mocked(api.list).mockClear();
    const input = screen.getByRole('textbox', { name: 'Search tasks' });
    for (let length = 1; length <= 'quiet morning'.length; length += 1) {
      const value = 'quiet morning'.slice(0, length);
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveValue(value);
      await act(async () => {
        vi.advanceTimersByTime(50);
      });
      expect(api.list).not.toHaveBeenCalled();
    }
    expect(screen.getByRole('button', { name: task.title })).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(api.list).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
      expect.objectContaining({ query: 'quiet morning', page: 1 }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it.each(['Retry', 'Upcoming'])(
  'shows one task error and recovers via %s without creating a task',
  async (action) => {
    const user = userEvent.setup();
    vi.mocked(api.list).mockRejectedValueOnce(new Error('Connection failed'));
    await renderLoadedApp();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Check your connection');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Connection failed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New task' })).toBeDisabled();

    const views = within(screen.getByRole('navigation', { name: 'Task views' }));
    await user.click(action === 'Retry' ? retry : views.getByRole('button', { name: /^Upcoming/ }));
    expect(await screen.findByRole('button', { name: task.title })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api.list).toHaveBeenLastCalledWith(
      expect.any(AbortSignal),
      expect.objectContaining({ view: action === 'Retry' ? 'all' : 'upcoming' }),
    );
    expect(api.create).not.toHaveBeenCalled();
  },
);

it('counts paused tasks in My tasks but excludes them from Today', async () => {
  freezeDate('2026-11-01T12:00:00Z');
  serveTasks([
    { ...task, due_date: '2026-11-01' },
    { ...task, id: 'paused', title: 'Daily walk', paused: true, due_date: '2026-11-01' },
    done,
  ]);
  await renderLoadedApp();
  expect(screen.getByRole('button', { name: 'My tasks 2' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Today 1' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Manage paused task Daily walk' })).toBeVisible();
  expect(screen.getByText('Open tasks').parentElement).toHaveTextContent('Open tasks2');
});
