import { useLayoutEffect, useState } from 'react';
import type { Preferences } from '../../shared/contracts';

export function useTheme(
  authenticated: boolean,
  preferencesLoading: boolean,
  savedTheme: Preferences['theme'],
) {
  const [themePreview, setThemePreview] = useState<Preferences['theme']>();
  useLayoutEffect(() => {
    if (authenticated && preferencesLoading) return;
    const theme = authenticated ? savedTheme : 'light';
    try {
      if (theme === 'light') sessionStorage.removeItem('kansodo.theme');
      else sessionStorage.setItem('kansodo.theme', theme);
    } catch {
      // The saved account preference still works without browser storage.
    }
  }, [authenticated, preferencesLoading, savedTheme]);

  const theme = authenticated ? (themePreview ?? savedTheme) : 'light';
  useLayoutEffect(() => {
    if (authenticated && preferencesLoading) return;
    const root = document.documentElement;
    root.dataset.theme = theme;
    const system = window.matchMedia?.('(prefers-color-scheme: dark)');
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    function updateColor() {
      if (meta) meta.content = authenticated ? getComputedStyle(root).backgroundColor : '#f5f4ef';
    }
    updateColor();
    if (theme === 'system') system?.addEventListener('change', updateColor);
    return () => {
      system?.removeEventListener('change', updateColor);
      delete root.dataset.theme;
    };
  }, [authenticated, preferencesLoading, theme]);
  return setThemePreview;
}
