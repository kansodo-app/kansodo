import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { api } from '../../shared/api';
import type { Task } from '../../shared/contracts';
import { loadErrorMessage } from '../../shared/errors';

export type EditTaskFromResults = (task: Task, closeResults: () => void) => void;

export function useTaskOpener(onEdit: (task: Task) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function open(id: string) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const task = await api.task(id, controller.signal);
      if (!controller.signal.aborted) onEdit(task);
    } catch (err) {
      if (!controller.signal.aborted)
        setError(loadErrorMessage(err, "We couldn't open your task."));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return { busy, error, dismiss: () => setError(''), open };
}

export default function TaskResult({
  id,
  opener,
  children,
}: {
  id: string | null;
  opener: ReturnType<typeof useTaskOpener>;
  children: ReactNode;
}) {
  if (!id)
    return (
      <div className="field-control">
        <span>{children}</span>
      </div>
    );
  return (
    <button
      type="button"
      className="field-control"
      aria-disabled={opener.busy}
      onClick={(event) => {
        if (opener.busy) return;
        // Keep the result focused during loading so the editor can return focus here.
        event.currentTarget.focus({ preventScroll: true });
        void opener.open(id);
      }}
    >
      <span>{children}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
  );
}
