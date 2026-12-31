import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import TagSettings from '../../src/features/tags/TagSettings';
import { TagContext } from '../../src/features/tags/Tags';
import { api } from '../../src/shared/api';
import { defaultPreferences } from '../../src/shared/contracts';

vi.mock(import('../../src/shared/api'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, api: vi.mockObject(original.api) };
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

function renderTagSettings(error = false) {
  const catalog = {
    tags: [{ id: 'one', name: 'Books', color: 'sage' as const, task_count: 12 }],
    loading: false,
    error,
    saved: vi.fn(),
    removed: vi.fn(),
    retry: vi.fn(),
    filter: vi.fn(),
  };
  render(
    <TagContext.Provider value={catalog}>
      <TagSettings preferences={defaultPreferences} onNotice={vi.fn()} onEditTask={vi.fn()} />
    </TagContext.Provider>,
  );
}

it.each([{ name: 'Reading' }, { color: 'ocean' }, { name: 'Reading', color: 'ocean' }] as const)(
  'sends only changed tag fields %j',
  async (changes) => {
    const user = userEvent.setup();
    vi.mocked(api.updateTag).mockResolvedValue({
      id: 'one',
      name: 'Books',
      color: 'sage',
      task_count: 12,
      ...changes,
    });
    renderTagSettings();
    await user.click(screen.getByLabelText('Edit tag Books'));
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();
    if ('name' in changes) {
      const input = screen.getByLabelText('Tag name');
      await user.clear(input);
      await user.type(input, ' Reading ');
    }
    if ('color' in changes) await user.click(screen.getByRole('radio', { name: 'Ocean' }));
    await user.click(save);
    expect(api.updateTag).toHaveBeenCalledExactlyOnceWith('one', changes);
  },
);

it('shows an inline error without a retry button when tags fail to load', () => {
  renderTagSettings(true);
  expect(screen.getByRole('alert')).toHaveTextContent("We couldn't load tags.");
  expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
});

it('announces empty search results and restores the named table when cleared', () => {
  renderTagSettings();
  const search = screen.getByLabelText('Search tags');
  fireEvent.change(search, { target: { value: 'Travel' } });
  expect(screen.getByRole('status')).toHaveTextContent('No tags yet.');
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.getByRole('table', { name: 'Tags' })).toBeVisible();
});

function openTaggedTasks() {
  renderTagSettings();
  fireEvent.click(screen.getByLabelText('View 12 tasks tagged Books'));
}

it('returns to the last available page when tasks lose their tag between requests', async () => {
  const requests = vi.mocked(api.taggedTasks);
  const items = Array.from({ length: 10 }, (_, index) => ({
    id: String(index),
    title: `Read chapter ${index + 1}`,
    workspace: 'Personal',
    paused: false,
    due_time: null,
    completed: false,
    due_date: null,
    description: '',
  }));
  requests
    .mockResolvedValueOnce({ page: 1, page_size: 10, items, total: 12 })
    .mockResolvedValueOnce({ page: 2, page_size: 10, items: [], total: 10 })
    .mockResolvedValueOnce({ page: 1, page_size: 10, items, total: 10 });
  openTaggedTasks();
  fireEvent.click(await screen.findByLabelText('Next'));
  expect(await screen.findByText(items[0].title)).toBeVisible();
  expect(screen.queryByLabelText('Next')).toBeNull();
  expect(requests.mock.calls.map(([, page]) => page)).toEqual([1, 2, 1]);
});

it('cancels stale tag searches and loads only settled terms, pages and clears', async () => {
  vi.useFakeTimers();
  const requests = vi.mocked(api.taggedTasks);
  requests.mockImplementation(async (_, page) => ({ page, page_size: 10, items: [], total: 12 }));
  openTaggedTasks();
  const input = screen.getByLabelText('Search tagged tasks');
  const search = (value: string) => fireEvent.change(input, { target: { value } });
  for (const term of ['r', 're', 'rea', 'read']) {
    search(term);
    await act(async () => {
      vi.advanceTimersByTime(60);
    });
  }
  expect(requests.mock.calls[0][3].aborted).toBe(true);
  await act(async () => {
    vi.advanceTimersByTime(250);
  });
  expect(requests.mock.calls.map(([, , term]) => term)).toEqual(['', 'read']);
  fireEvent.click(screen.getByLabelText('Next'));
  expect(requests.mock.lastCall?.slice(1, 3)).toEqual([2, 'read']);
  search('');
  expect(requests.mock.lastCall?.slice(1, 3)).toEqual([1, '']);
  search('discard');
  fireEvent.click(screen.getByLabelText('Close dialog'));
  await act(async () => {
    vi.advanceTimersByTime(250);
  });
  expect(requests).toHaveBeenCalledTimes(4);
});
