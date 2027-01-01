import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { api } from '../../shared/api';
import { defaultPreferences } from '../../shared/contracts';
import type { Preferences, SidebarPreferences } from '../../shared/contracts';
import { SessionExpiredError } from '../../shared/errors';

export function useAppPreferences(
  authenticated: boolean,
  refreshVersion: number,
  workspaceStorageKey: string,
  onSessionExpired: (message: string) => void,
) {
  const sessionExpired = useEffectEvent(onSessionExpired);
  const [view, setView] = useState<Preferences['default_view']>('all');
  const [sort, setSort] = useState<Preferences['default_sort']>('newest');
  const [preferences, setPreferences] = useState(defaultPreferences);
  const [sidebarPreview, setSidebarPreview] = useState<SidebarPreferences>();
  const [settledPreferencesVersion, setSettledPreferencesVersion] = useState<number | null>(null);
  const preferencesLoading = settledPreferencesVersion === null;
  const [preferencesFailure, setPreferencesFailure] = useState<
    'startup' | 'refresh' | 'inline' | null
  >(null);
  const preferencesVersion = useRef(0);
  const preferencesLoaded = useRef(false);
  const viewChosen = useRef(false);
  const sortChosen = useRef(false);
  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    const version = preferencesVersion.current;
    if (!preferencesLoaded.current) setSettledPreferencesVersion(null);
    setPreferencesFailure(null);
    void api
      .preferences(controller.signal, !preferencesLoaded.current)
      .then((data) => {
        if (controller.signal.aborted || preferencesVersion.current !== version) return;
        preferencesLoaded.current = true;
        setPreferences({ ...defaultPreferences, ...data });
        if (!viewChosen.current) setView(data.default_view);
        if (!sortChosen.current) setSort(data.default_sort);
      })
      .catch((err) => {
        // Clearing the session can already have cancelled the preferences effect.
        if (err instanceof SessionExpiredError) {
          sessionExpired(err.message);
          return;
        }
        if (!controller.signal.aborted && preferencesVersion.current === version) {
          setPreferencesFailure(preferencesLoaded.current ? 'refresh' : 'startup');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSettledPreferencesVersion(refreshVersion);
      });
    return () => controller.abort();
  }, [authenticated, refreshVersion]);

  function preferencesSaved(data: Preferences) {
    preferencesVersion.current += 1;
    preferencesLoaded.current = true;
    setSettledPreferencesVersion(refreshVersion);
    setPreferencesFailure(null);
    setPreferences({ ...defaultPreferences, ...data });
    try {
      localStorage.setItem(`${workspaceStorageKey}.preferences`, `${Date.now()}-${Math.random()}`);
    } catch {
      // Focus/visibility refresh still works when storage is unavailable.
    }
  }

  function replacePreferredWorkspace(sourceId: string, destinationId: string) {
    preferencesVersion.current += 1;
    setPreferences((saved) =>
      saved.preferred_workspace_id === sourceId
        ? { ...saved, preferred_workspace_id: destinationId }
        : saved,
    );
  }

  function chooseView(value: Preferences['default_view']) {
    viewChosen.current = true;
    setView(value);
  }

  function chooseSort(value: Preferences['default_sort']) {
    sortChosen.current = true;
    setSort(value);
  }

  return {
    preferences,
    preferencesLoading,
    preferencesFailure,
    dismissPreferencesError: () =>
      setPreferencesFailure(preferencesLoaded.current ? null : 'inline'),
    preferencesCurrent: settledPreferencesVersion === refreshVersion,
    preferencesSaved,
    replacePreferredWorkspace,
    view,
    chooseView,
    resetView: () => setView(preferences.default_view),
    sort,
    chooseSort,
    sidebar: sidebarPreview ?? preferences,
    setSidebarPreview,
  };
}
