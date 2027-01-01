import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../src/shared/api';
import type { TaskPage, TaskSummary } from '../../src/shared/contracts';
import { useTaskPage } from '../../src/features/tasks/useTaskPage';
import { deferred } from './setup';
import { emptyPage, occurrence, task } from './tasks';

vi.mock('../../src/shared/api', () => ({ api: { list: vi.fn(), taskCounts: vi.fn() } }));

const selection = {
  workspace_id: 'personal',
  view: 'all',
  status: 'open',
  query: '',
  taskFilters: {},
  sort: 'newest',
  today: '2026-11-02',
} as const;
const onCountsLoaded = vi.fn();

async function advance(milliseconds: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

function mount() {
  return renderHook(
    ({ query, enabled, workspace_id }) =>
      useTaskPage(enabled, { ...selection, query, workspace_id }, onCountsLoaded, 0),
    { initialProps: { query: '', enabled: true, workspace_id: 'personal' } },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.mocked(api.list).mockResolvedValue(emptyPage);
});

it('aborts immediately and ignores old responses during the debounce and after new results', async () => {
  const old = deferred<TaskPage>();
  const search = deferred<TaskPage>();
  vi.mocked(api.list).mockReturnValueOnce(old.promise).mockReturnValueOnce(search.promise);
  const { result, rerender } = mount();
  const oldSignal = vi.mocked(api.list).mock.calls[0][0];
  rerender({ query: 'quiet', enabled: true, workspace_id: 'personal' });
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => old.resolve({ ...emptyPage, total: 99 }));
  expect(onCountsLoaded).not.toHaveBeenCalled();
  await advance(250);
  const searchSignal = vi.mocked(api.list).mock.calls[1][0];
  rerender({ query: 'quiet morning', enabled: true, workspace_id: 'personal' });
  expect(searchSignal?.aborted).toBe(true);
  await advance(250);
  expect(result.current.loading).toBe(false);
  expect(onCountsLoaded).toHaveBeenCalledTimes(1);
  await act(async () => search.resolve({ ...emptyPage, items: [task], total: 99 }));
  expect(result.current.tasks).toEqual([]);
  expect(result.current.pageCount).toBe(1);
  expect(onCountsLoaded).toHaveBeenCalledTimes(1);
});

it('ignores errors from an obsolete request', async () => {
  const { promise, reject: rejectOld } = deferred<never>();
  vi.mocked(api.list).mockReturnValueOnce(promise);
  const { result, rerender } = mount();
  rerender({ query: 'quiet', enabled: true, workspace_id: 'personal' });
  await act(async () => rejectOld(new Error('Old request failed')));
  expect(onCountsLoaded).not.toHaveBeenCalled();
  expect(result.current.loadFailed).toBe(false);
});

const successor = {
  ...occurrence,
  due_date: '2026-11-03',
  scheduled_date: '2026-11-03',
  recurrence: { ...occurrence.recurrence, remaining: 2 },
};

it.each([
  { action: 'refresh', initial: task, stale: [], items: [] },
  { action: 'skip', initial: occurrence, stale: [occurrence.id], items: [successor] },
])(
  'retries a failed $action and replaces stale rows',
  async ({ action, initial, stale, items }) => {
    const retry = deferred<TaskPage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ ...emptyPage, items: [initial], total: 1 })
      .mockRejectedValueOnce(new Error('Offline'))
      .mockReturnValueOnce(retry.promise);
    const { result } = mount();
    await act(async () => {});
    expect(result.current.tasks).toEqual([initial]);
    await act(async () => {
      result.current.refresh(action === 'skip' ? initial.id : undefined);
    });
    expect(result.current.loadFailed).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.tasks).toEqual([initial]);
    expect(result.current.staleIds).toEqual(stale);

    act(() => result.current.refresh());
    expect(result.current.loading).toBe(true);
    expect(result.current.loadFailed).toBe(false);
    expect(result.current.staleIds).toEqual(stale);
    await act(async () => retry.resolve({ ...emptyPage, items, total: items.length }));
    expect(result.current.loading).toBe(false);
    expect(result.current.tasks).toEqual(items);
    expect(result.current.staleIds).toEqual([]);
    expect(result.current.loadFailed).toBe(false);
  },
);

it('clears search immediately, cancels the pending search, and resets pagination', async () => {
  vi.mocked(api.list).mockResolvedValue({ ...emptyPage, total: 60 });
  const { result, rerender } = mount();
  await act(async () => {});
  await act(async () => result.current.setPage(2));
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ page: 2 }),
  );
  rerender({ query: 'quiet', enabled: true, workspace_id: 'personal' });
  expect(result.current.page).toBe(1);
  expect(api.list).toHaveBeenCalledTimes(2);
  rerender({ query: '', enabled: true, workspace_id: 'personal' });
  await act(async () => {});
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ page: 1, query: '' }),
  );
  await advance(250);
  expect(api.list).toHaveBeenCalledTimes(3);
});

it('refreshes and paginates a settled search without another debounce', async () => {
  vi.mocked(api.list).mockResolvedValue({ ...emptyPage, total: 60 });
  const { result, rerender } = mount();
  await act(async () => {});
  rerender({ query: 'quiet', enabled: true, workspace_id: 'personal' });
  await advance(249);
  expect(api.list).toHaveBeenCalledTimes(1);
  await advance(1);
  await act(async () => result.current.setPage(2));
  expect(api.list).toHaveBeenCalledTimes(3);
  expect(api.list).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    expect.objectContaining({ page: 2, query: 'quiet' }),
  );
  await act(async () => result.current.refresh());
  expect(api.list).toHaveBeenCalledTimes(4);
});

it.each(['disable', 'unmount', 'workspace'])('cancels a pending search on %s', async (action) => {
  const { rerender, unmount } = mount();
  await act(async () => {});
  rerender({ query: 'quiet', enabled: true, workspace_id: 'personal' });
  if (action === 'unmount') unmount();
  else
    rerender({
      query: '',
      enabled: action !== 'disable',
      workspace_id: action === 'workspace' ? 'work' : 'personal',
    });
  await advance(250);
  expect(api.list).toHaveBeenCalledTimes(action === 'workspace' ? 2 : 1);
  expect(vi.mocked(api.list).mock.calls.some(([, options]) => options?.query === 'quiet')).toBe(
    false,
  );
});

it('refreshes once at the next deadline and cancels a timer after switching workspaces', async () => {
  const timed = { ...task, due_time: '09:00', overdue: false };
  const counts = { ...emptyPage.counts, open: 1, active: 1, all: 1, due_today: 1 };
  const initial = { ...emptyPage, items: [timed], total: 1, counts };
  vi.mocked(api.list)
    .mockResolvedValueOnce({ ...initial, refresh_after: 60 })
    .mockResolvedValueOnce({
      ...initial,
      refresh_after: 20,
      items: [{ ...timed, overdue: true }],
      counts: { ...counts, overdue: 1 },
    });
  const { result, rerender } = mount();
  await act(async () => {});
  await advance(59_999);
  expect(result.current.tasks).toEqual([timed]);
  expect(result.current.counts.overdue).toBe(0);
  expect(api.list).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(result.current.tasks).toEqual([{ ...timed, overdue: true }]);
  expect(result.current.counts.overdue).toBe(1);
  expect(onCountsLoaded).toHaveBeenLastCalledWith({ ...counts, overdue: 1 });
  rerender({ query: '', enabled: true, workspace_id: 'work' });
  await advance(60_000);
  expect(api.list).toHaveBeenCalledTimes(3);
  expect(result.current.tasks).toEqual([]);
  expect(result.current.counts).toEqual(emptyPage.counts);
});

it('refreshes only counts on Account and ignores a late summary after returning to Tasks', async () => {
  const refresh = deferred<TaskSummary>();
  const counts = { ...emptyPage.counts, open: 1, active: 1, all: 1, due_today: 1 };
  vi.mocked(api.taskCounts)
    .mockResolvedValueOnce({ counts, refresh_after: 60 })
    .mockReturnValueOnce(refresh.promise);
  const { result, rerender } = renderHook(
    (screen: 'account' | 'tasks') => useTaskPage(true, selection, onCountsLoaded, 0, screen),
    { initialProps: 'account' as 'account' | 'tasks' },
  );
  await advance(0);
  expect(result.current.counts).toEqual(counts);
  await advance(59_999);
  expect(api.taskCounts).toHaveBeenCalledExactlyOnceWith(
    expect.any(AbortSignal),
    selection.workspace_id,
    selection.today,
  );
  await advance(1);
  expect(api.taskCounts).toHaveBeenCalledTimes(2);
  expect(api.list).not.toHaveBeenCalled();
  const [signal] = vi.mocked(api.taskCounts).mock.calls[1];
  rerender('tasks');
  expect(signal.aborted).toBe(true);
  await advance(0);
  await act(async () => refresh.resolve({ counts, refresh_after: 1 }));
  await advance(1000);
  expect(result.current.counts).toEqual(emptyPage.counts);
  expect(onCountsLoaded).toHaveBeenCalledTimes(2);
  expect(api.list).toHaveBeenCalledTimes(1);
  expect(api.taskCounts).toHaveBeenCalledTimes(2);
});

it('ignores a late refresh from another workspace, including its counts and deadline', async () => {
  const refresh = deferred<TaskPage>();
  const work = { ...task, workspace_id: 'work', id: 'report' };
  const counts = { ...emptyPage.counts, open: 1, active: 1, all: 1 };
  vi.mocked(api.list)
    .mockResolvedValueOnce({
      ...emptyPage,
      items: [task],
      total: 1,
      counts: { ...counts, due_today: 1 },
    })
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValueOnce({ ...emptyPage, items: [work], total: 1, counts });
  const { result, rerender } = mount();
  await act(async () => {});
  expect(result.current.hasCurrentCounts).toBe(true);
  act(() => result.current.refresh());
  rerender({ query: '', enabled: true, workspace_id: 'work' });
  expect(result.current.hasCurrentCounts).toBe(false);
  await act(async () => {});
  expect(result.current.hasCurrentCounts).toBe(true);
  await act(async () => refresh.resolve({ ...emptyPage, refresh_after: 1 }));
  await advance(1000);
  expect(result.current.tasks).toEqual([work]);
  expect(result.current.counts).toEqual(counts);
  expect(onCountsLoaded).toHaveBeenCalledTimes(2);
  expect(api.list).toHaveBeenCalledTimes(3);
});

it('does not immediately reload a deadline beyond the browser timer range', async () => {
  vi.mocked(api.list).mockResolvedValue({ ...emptyPage, refresh_after: 30 * 86400 });
  mount();
  await act(async () => {});
  await advance(1000);
  expect(api.list).toHaveBeenCalledOnce();
});
