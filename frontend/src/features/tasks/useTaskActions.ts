import { useRef, useState } from 'react';
import { api } from '../../shared/api';
import { actionError } from '../../shared/errors';
import { reminderTime } from './ReminderFields';
import type { Preferences, Task } from '../../shared/contracts';

export function useTaskActions(
  onUpdated: (task: Task) => void,
  onDuplicated: (task: Task) => void,
  onError: (message: string) => void,
  onNotice: (message: string, undoId?: string) => void,
  preferences: Pick<Preferences, 'timezone' | 'email_reminders'>,
) {
  const [pending, setPending] = useState<string[]>([]);
  const [completing, setCompleting] = useState<string[]>([]);
  const inFlight = useRef(new Set<string>());

  async function perform(task: Task, action: () => Promise<void>, fallback: string) {
    // React disables controls on the next render; also block same-tick actions.
    if (inFlight.current.has(task.id)) return;
    inFlight.current.add(task.id);
    setPending([...inFlight.current]);
    onError('');
    try {
      await action();
    } catch (error) {
      onError(actionError(error, fallback));
    } finally {
      inFlight.current.delete(task.id);
      setPending([...inFlight.current]);
    }
  }

  function toggle(task: Task) {
    return perform(
      task,
      async () => {
        const undoId = crypto.randomUUID();
        const updated = await api.update(task, { completed: !task.completed }, undoId);
        // Publish the undo token in response order, before any animation delay.
        onNotice(updated.completed ? 'Task completed.' : 'Task moved back to active.', undoId);
        if (
          updated.completed &&
          window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches
        ) {
          setCompleting((ids) => [...ids, task.id]);
          await new Promise((resolve) => window.setTimeout(resolve, 260));
          setCompleting((ids) => ids.filter((id) => id !== task.id));
        }
        onUpdated(updated);
      },
      "We couldn't update your task.",
    );
  }

  function duplicate(task: Task) {
    return perform(
      task,
      async () => {
        const undoId = crypto.randomUUID();
        const planned =
          task.due_date &&
          reminderTime(task.due_date, task.due_time, task.reminder ?? null, preferences.timezone);
        const omitReminder =
          task.reminder != null &&
          (!preferences.email_reminders || !planned || planned <= Date.now());
        const copy = await api.create(
          {
            workspace_id: task.workspace_id,
            title: task.title,
            description: task.description,
            priority: task.priority,
            ...(task.tag_ids?.length && { tag_ids: task.tag_ids }),
            due_date: task.due_date,
            reminder: omitReminder ? null : (task.reminder ?? null),
            ...(task.due_time && { due_time: task.due_time }),
          },
          undoId,
        );
        onDuplicated(copy);
        onNotice(
          omitReminder ? 'Task duplicated without its unavailable reminder.' : 'Task duplicated.',
          undoId,
        );
      },
      "We couldn't duplicate your task.",
    );
  }

  return { pending, completing, toggle, duplicate, perform };
}
