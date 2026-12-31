import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { requestLeave, type LeaveGuard } from '../../features/account/UnsavedChanges';
import type { Preferences } from '../../shared/contracts';
import { sidebarViews } from '../../shared/sidebarViews';

export function useAppNavigation(authenticated: boolean, view: Preferences['default_view']) {
  const main = useRef<HTMLElement>(null);
  const leaveGuard = useRef<LeaveGuard>(null);
  const historyIndex = useRef<number>(window.history.state?.kansodoIndex ?? 0);
  const [path, setPath] = useState(window.location.pathname);
  const accountPage = path === '/account';
  const analyticsPage = path === '/analytics';
  const pageLabel = accountPage
    ? 'Your account'
    : analyticsPage
      ? 'Analytics'
      : sidebarViews.find((item) => item.view === view)?.label;

  useEffect(() => {
    document.title = authenticated ? `${pageLabel} · Kansodo` : 'Kansodo · Your tasks. Your pace.';
  }, [authenticated, pageLabel]);

  const taskPage = !accountPage && !analyticsPage;
  useEffect(() => {
    const history = window.history;
    history.replaceState({ ...history.state, kansodoIndex: historyIndex.current }, '');
    const onPopState = () => {
      const next = window.location.pathname;
      const index = history.state?.kansodoIndex;
      const guard = leaveGuard.current;
      if (guard && next !== '/account') {
        // popstate fires after traversal. Restore the account entry while the
        // dialog is open, then repeat the traversal only on save or discard.
        const delta = index - historyIndex.current;
        if (delta) {
          history.go(-delta);
          guard(() => history.go(delta));
        } else {
          // An unnumbered entry can predate the app's navigation history.
          history.pushState({ kansodoIndex: historyIndex.current }, '', '/account');
          guard(() => history.back());
        }
        return;
      }
      if (index == null) {
        historyIndex.current += 1;
        history.replaceState({ ...history.state, kansodoIndex: historyIndex.current }, '');
      } else {
        historyIndex.current = index;
      }
      setPath(next);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Wait for the destination layout before scrolling past the mobile navigation.
  useLayoutEffect(() => {
    if (main.current === document.activeElement) {
      main.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [path, view]);

  function navigate(next: string) {
    if (window.location.pathname !== next) {
      window.history.pushState({ kansodoIndex: ++historyIndex.current }, '', next);
    }
    setPath(next);
    main.current?.focus({ preventScroll: true });
  }

  function requestNavigation(action: () => void) {
    requestLeave(leaveGuard.current, action);
  }

  return {
    path,
    accountPage,
    analyticsPage,
    taskPage,
    leaveGuard,
    main,
    navigate,
    requestNavigation,
    resetPath: () => setPath('/'),
  };
}
