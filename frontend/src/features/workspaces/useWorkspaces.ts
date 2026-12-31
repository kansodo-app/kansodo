import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';
import type { TaskCounts, Workspace } from '../../shared/contracts';

export function useWorkspaces(
  authenticated: boolean,
  storageKey: string,
  defaultWorkspaceId: string | null,
  preferencesLoading: boolean,
  refreshVersion = 0,
) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const workspace = workspaces.find((item) => item.id === workspaceId);
  const loadedFor = useRef<string | null>(null);

  const refreshRequest = useRef<AbortController | null>(null);

  const updateActiveCount = useCallback((id: string, update: (count: number) => number) => {
    setWorkspaces((items) =>
      items.map((item) =>
        item.id === id ? { ...item, active_count: update(item.active_count) } : item,
      ),
    );
  }, []);

  const updateWorkspaceCounts = useCallback(
    (counts: TaskCounts) => updateActiveCount(workspaceId, () => counts.active),
    [workspaceId, updateActiveCount],
  );

  function adjustActiveCount(id: string, delta: number) {
    updateActiveCount(id, (count) => Math.max(0, count + delta));
  }

  function applyWorkspaceChange(update: (items: Workspace[]) => Workspace[]) {
    // An older list response must not undo a confirmed create, edit or deletion.
    refreshRequest.current?.abort();
    setError('');
    setWorkspaces(update);
  }

  const activate = useCallback(
    (id: string) => {
      setWorkspaceId(id);
      try {
        localStorage.setItem(storageKey, id);
      } catch {
        // Opening a workspace still works when storage is unavailable.
      }
    },
    [storageKey],
  );

  useEffect(() => {
    const refreshing = authenticated && loadedFor.current === storageKey;
    if (!refreshing) {
      loadedFor.current = null;
      setWorkspaces([]);
      setWorkspaceId('');
    }
    setLoading(!refreshing);
    setError('');
    if (!authenticated) return;

    const controller = new AbortController();
    refreshRequest.current = refreshing ? controller : null;
    void api
      .workspaces(controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        if (!items.length) throw new Error("We couldn't load your workspaces.");
        loadedFor.current = storageKey;
        setWorkspaces(items);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "We couldn't load your workspaces.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [authenticated, storageKey, refreshVersion]);

  useEffect(() => {
    if (
      !authenticated ||
      loadedFor.current !== storageKey ||
      loading ||
      preferencesLoading ||
      workspace ||
      !workspaces.length
    )
      return;
    let remembered = '';
    try {
      remembered = localStorage.getItem(storageKey) || '';
    } catch {
      // Fall back to the account's default workspace.
    }
    const selected =
      workspaces.find((item) => item.id === defaultWorkspaceId) ||
      workspaces.find((item) => item.id === remembered) ||
      workspaces.find((item) => item.is_default) ||
      workspaces[0];
    activate(selected.id);
  }, [
    authenticated,
    loading,
    preferencesLoading,
    workspaces,
    workspace,
    defaultWorkspaceId,
    storageKey,
    activate,
  ]);

  return {
    workspaces,
    updateWorkspaceCounts,
    adjustActiveCount,
    applyWorkspaceChange,
    workspaceId,
    activate,
    loading,
    error,
    workspace,
  };
}
