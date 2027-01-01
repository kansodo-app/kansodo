import { useEffect, useReducer, useState } from 'react';

export function useAppRefresh(authenticated: boolean, workspaceStorageKey: string) {
  const [refreshVersion, refreshAccount] = useReducer((version: number) => version + 1, 0);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!authenticated) return;
    // Visibility restores both the local date and all account data in one refresh.
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(new Date());
    }, 30_000);
    // Returning to a tab often fires both events for the same activation.
    let lastActivation = -Infinity;
    const visible = () => {
      const now = performance.now();
      if (document.hidden) {
        lastActivation = -Infinity;
        return;
      }
      if (now - lastActivation < 100) return;
      lastActivation = now;
      setNow(new Date());
      refreshAccount();
    };
    const changed = (event: StorageEvent) => {
      if (!document.hidden && event.key === `${workspaceStorageKey}.preferences`) refreshAccount();
    };
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('storage', changed);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('storage', changed);
    };
  }, [authenticated, workspaceStorageKey]);

  return { refreshVersion, refreshAccount, now };
}
