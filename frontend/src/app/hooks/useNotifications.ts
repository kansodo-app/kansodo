import { useEffect, useState } from 'react';

export function useNotifications() {
  const [notice, setNotice] = useState<{ message: string; undoId?: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function showNotice(message: string, undoId?: string) {
    // Give consecutive actions with identical messages their own five seconds.
    setNotice({ message, undoId });
  }

  return { notice, showNotice, clearNotice: () => setNotice(null) };
}
