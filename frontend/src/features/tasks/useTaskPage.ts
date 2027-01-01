import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api } from '../../shared/api';
import { DEFAULT_PAGE_SIZE } from '../../shared/contracts';
import { pageCount } from '../../shared/ui/Pagination';
import type {
  TaskFilters,
  TaskCounts,
  TaskListQuery,
  TaskPage,
  TaskSummary,
} from '../../shared/contracts';

const emptyCounts: TaskCounts = {
  all: 0,
  open: 0,
  active: 0,
  paused: 0,
  completed: 0,
  upcoming: 0,
  overdue: 0,
  due_today: 0,
};

type Selection = Required<Omit<TaskListQuery, 'page' | 'page_size' | keyof TaskFilters>> & {
  taskFilters: TaskFilters;
};

export function useTaskPage(
  enabled: boolean,
  selection: Selection,
  onCountsLoaded: (counts: TaskCounts) => void,
  refreshVersion: number,
  screen: 'tasks' | 'analytics' | 'account' = 'tasks',
) {
  const { workspace_id, view, status, query, taskFilters, sort, today } = selection;
  const filters = JSON.stringify([workspace_id, query, taskFilters, sort, today]);
  const [pagination, setPagination] = useState<{
    filters: string;
    pages: Partial<Record<Selection['view'], number>>;
  }>({ filters, pages: {} });
  // Remember each view's page until the result set changes.
  if (pagination.filters !== filters) setPagination({ filters, pages: {} });
  const page = pagination.filters === filters ? (pagination.pages[view] ?? 1) : 1;
  const setPage = useCallback(
    (next: number) => {
      setPagination((current) => ({ filters, pages: { ...current.pages, [view]: next } }));
    },
    [filters, view],
  );
  const [result, setResult] = useState<TaskPage>();
  // A direct report visit needs only badges. Keep an already loaded list live
  // when switching between tasks and analytics without an extra fetch.
  const countsOnly = screen === 'account' || (screen === 'analytics' && !result);
  const [badges, setBadges] = useState<{
    workspaceId: string;
    today: string;
    counts: TaskCounts;
  }>();
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [staleIds, setStaleIds] = useState<string[]>([]);
  const [revision, reload] = useReducer((value: number) => value + 1, 0);
  const requestedQuery = useRef(query);
  const loadedPage = useRef('');

  const requestKey = JSON.stringify([filters, view, status, page]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    let deadlineTimer: number | undefined;
    function updateBadges({ counts, refresh_after }: TaskSummary) {
      setBadges({ workspaceId: workspace_id, today, counts });
      onCountsLoaded(counts);
      // A deadline can change the badges even when no task rows are displayed.
      if (refresh_after != null) {
        // Hidden tabs refresh on visibility change. Cap clock skew at the
        // browser timer limit so a far-future deadline cannot cause a reload loop.
        const delay = Math.min(2_147_483_647, Math.max(100, Math.ceil(refresh_after * 1000)));
        deadlineTimer = window.setTimeout(() => {
          if (!document.hidden) reload();
        }, delay);
      }
    }

    async function load() {
      try {
        if (countsOnly) {
          const summary = await api.taskCounts(signal, workspace_id, today);
          if (!signal.aborted) updateBadges(summary);
          return;
        }
        requestedQuery.current = query;
        setLoadStatus(loadedPage.current === requestKey ? 'ready' : 'loading');
        const data = await api.list(signal, {
          workspace_id,
          page,
          page_size: DEFAULT_PAGE_SIZE,
          view,
          status,
          query,
          ...taskFilters,
          sort,
          today,
        });
        if (signal.aborted) return;
        loadedPage.current = requestKey;
        setLoadStatus('ready');
        setResult(data);
        updateBadges(data);
        setStaleIds([]);
        const lastPage = pageCount(data.total, data.page_size);
        if (page > lastPage) setPage(lastPage);
      } catch {
        if (signal.aborted) return;
        if (countsOnly) {
          // Fall back to the workspace total and reload stale rows on return.
          clearResults();
          return;
        }
        loadedPage.current = '';
        setLoadStatus('failed');
      }
    }
    // Cancel stale work as soon as the input changes. Only a new search waits;
    // initial loading, clearing search, pagination, and refresh stay immediate.
    const timer =
      !countsOnly && query && query !== requestedQuery.current
        ? window.setTimeout(load, 250)
        : undefined;
    if (timer === undefined) void load();
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(deadlineTimer);
      controller.abort();
    };
  }, [
    enabled,
    countsOnly,
    revision,
    refreshVersion,
    requestKey,
    page,
    setPage,
    workspace_id,
    view,
    status,
    query,
    taskFilters,
    sort,
    today,
    onCountsLoaded,
  ]);

  function resetPage() {
    setPagination({ filters, pages: {} });
  }

  function clearResults() {
    loadedPage.current = '';
    setResult(undefined);
    setBadges(undefined);
    setLoadStatus('loading');
  }

  return {
    tasks: result?.items ?? [],
    counts: badges?.counts ?? emptyCounts,
    hasCurrentCounts: badges?.workspaceId === workspace_id && badges.today === today,
    loading: loadStatus === 'loading',
    loadFailed: !countsOnly && loadStatus === 'failed',
    page,
    total: result?.total ?? 0,
    pageCount: result ? pageCount(result.total, result.page_size) : 1,
    clearResults,
    resetPage,
    setPage,
    staleIds,
    refresh: (taskId?: string) => {
      // Do not allow another action on the old row while reloading after a mutation.
      if (taskId) setStaleIds((ids) => [...ids, taskId]);
      reload();
    },
  };
}
