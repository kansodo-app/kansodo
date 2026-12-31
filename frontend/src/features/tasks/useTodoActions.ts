import { useRef, useState } from 'react';
import { api } from '../../shared/api';
import { actionError } from '../../shared/errors';
import type { Todo } from '../../shared/contracts';

export function useTodoActions(
  onUpdated: (todo: Todo) => void,
  onDuplicated: (todo: Todo) => void,
  onError: (message: string) => void,
  onNotice: (message: string, undoId?: string) => void,
) {
  const [pending, setPending] = useState<string[]>([]);
  const [completing, setCompleting] = useState<string[]>([]);
  const inFlight = useRef(new Set<string>());

  async function perform(todo: Todo, action: () => Promise<void>, fallback: string) {
    // React disables controls on the next render; also block same-tick actions.
    if (inFlight.current.has(todo.id)) return;
    inFlight.current.add(todo.id);
    setPending([...inFlight.current]);
    onError('');
    try {
      await action();
    } catch (error) {
      onError(actionError(error, fallback));
    } finally {
      inFlight.current.delete(todo.id);
      setPending([...inFlight.current]);
    }
  }

  function toggle(todo: Todo) {
    return perform(
      todo,
      async () => {
        const undoId = crypto.randomUUID();
        const updated = await api.update(todo, { completed: !todo.completed }, undoId);
        // Publish the undo token in response order, before any animation delay.
        onNotice(updated.completed ? 'Task completed.' : 'Task moved back to active.', undoId);
        if (
          updated.completed &&
          window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches
        ) {
          setCompleting((ids) => [...ids, todo.id]);
          await new Promise((resolve) => window.setTimeout(resolve, 260));
          setCompleting((ids) => ids.filter((id) => id !== todo.id));
        }
        onUpdated(updated);
      },
      "We couldn't update your task.",
    );
  }

  function duplicate(todo: Todo) {
    return perform(
      todo,
      async () => {
        const undoId = crypto.randomUUID();
        const copy = await api.create(
          {
            workspace_id: todo.workspace_id,
            title: todo.title,
            description: todo.description,
            priority: todo.priority,
            ...(todo.tag_ids?.length && { tag_ids: todo.tag_ids }),
            due_date: todo.due_date,
            reminder: todo.reminder ?? null,
            ...(todo.due_time && { due_time: todo.due_time }),
          },
          undoId,
        );
        onDuplicated(copy);
        onNotice('Task duplicated.', undoId);
      },
      "We couldn't duplicate your task.",
    );
  }

  return { pending, completing, toggle, duplicate, perform };
}
