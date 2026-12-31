import { useEffect, useReducer, useState } from 'react';

export function useAppRefresh(authenticated: boolean, workspaceStorageKey: string) {
  const [refreshVersion, refreshAccount] = useReducer((version: number) => version + 1, 0);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    // Returning to a tab often fires both events for the same activation.
    let lastActivation = -Infinity;
    const visible = () => {
      const now = performance.now();
      if (document.hidden || now - lastActivation < 100) return;
      lastActivation = now;
      setNow(new Date());
      refreshAccount();
    };
    const changed = (event: StorageEvent) => {
      if (event.key === `${workspaceStorageKey}.preferences`) refreshAccount();
    };
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('storage', changed);
    return () => {
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('storage', changed);
    };
  }, [authenticated, workspaceStorageKey]);

  return { refreshVersion, refreshAccount, now };
}
