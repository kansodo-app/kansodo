import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';
import type { TaskCounts, Workspace } from '../../shared/contracts';

export function useWorkspaces(
  authenticated: boolean,
  storageKey: string,
  preferredWorkspaceId: string | null,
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

  const updateOpenCount = useCallback((id: string, update: (count: number) => number) => {
    setWorkspaces((items) =>
      items.map((item) =>
        item.id === id ? { ...item, open_count: update(item.open_count) } : item,
      ),
    );
  }, []);

  const updateWorkspaceCounts = useCallback(
    (counts: TaskCounts) => updateOpenCount(workspaceId, () => counts.open),
    [workspaceId, updateOpenCount],
  );

  function adjustOpenCount(id: string, delta: number) {
    updateOpenCount(id, (count) => Math.max(0, count + delta));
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
      // Skip the last-used workspace when storage is unavailable.
    }
    const selected =
      workspaces.find((item) => item.id === preferredWorkspaceId) ||
      workspaces.find((item) => item.id === remembered) ||
      workspaces.find((item) => item.is_primary) ||
      workspaces[0];
    activate(selected.id);
  }, [
    authenticated,
    loading,
    preferencesLoading,
    workspaces,
    workspace,
    preferredWorkspaceId,
    storageKey,
    activate,
  ]);

  return {
    workspaces,
    updateWorkspaceCounts,
    adjustOpenCount,
    applyWorkspaceChange,
    workspaceId,
    activate,
    loading,
    error,
    workspace,
  };
}
