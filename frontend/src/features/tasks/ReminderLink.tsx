import { useEffect, useEffectEvent, useState } from 'react';
import { api } from '../../shared/api';
import { Bell, Check } from 'lucide-react';
import { formatTimestamp } from '../../shared/dates';
import type { Preferences, Todo } from '../../shared/contracts';
import { ConflictError, loadErrorMessage, NotFoundError } from '../../shared/errors';
import Modal from '../../shared/ui/Modal';
import { useActionFeedback } from '../../shared/useActionFeedback';

const durations = [10, 30, 60] as const;

export default function ReminderLink({
  preferences,
  onOpen,
  onError,
  onNotice,
}: {
  preferences: Preferences;
  onOpen: (task: Todo) => void;
  onError: (message: string) => void;
  onNotice: (message: string, undoId?: string) => void;
}) {
  const [link] = useState(() => new URLSearchParams(location.search));
  const [target, setTarget] = useState<Todo | null>(null);
  const receipt = link.get('snooze');
  const delivery = link.get('complete');
  const [minutes, setMinutes] = useState<(typeof durations)[number]>(10);
  const { busy, error, perform, resetFeedback } = useActionFeedback();
  const close = () => setTarget(null);
  const openTask = useEffectEvent(onOpen);
  const showNotice = useEffectEvent(onNotice);
  const showError = useEffectEvent(onError);

  useEffect(() => {
    const id = link.get('task');
    if (!id) return;
    const controller = new AbortController();
    api
      .task(id, controller.signal, receipt)
      .then((task) => {
        if (controller.signal.aborted) return;
        history.replaceState(history.state, '', location.pathname);
        if (delivery && task.completed) showNotice('This task is already complete.');
        else if (receipt || delivery) setTarget(task);
        else openTask(task);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        // Keep transient failures retryable on refresh.
        if (error instanceof NotFoundError)
          history.replaceState(history.state, '', location.pathname);
        showError(loadErrorMessage(error, "We couldn't open your task."));
      });
    return () => controller.abort();
  }, [link, receipt, delivery]);
  if (!target || (!receipt && !delivery)) return null;

  if (receipt && target.snooze_available === false) {
    const until = target.snoozed_until;
    return (
      <Modal
        title={until ? 'Reminder already snoozed' : 'Snooze link expired'}
        description={
          until
            ? `This reminder is already snoozed until ${formatTimestamp(until, preferences)}.`
            : 'This link is no longer active. Open the task to check its current reminder.'
        }
        busy={false}
        error=""
        onClose={close}
      >
        <div className="modal-actions">
          <button className="button secondary" onClick={close}>
            Close
          </button>
          <button
            className="button primary"
            onClick={() => {
              close();
              onOpen(target);
            }}
          >
            Open task
          </button>
        </div>
      </Modal>
    );
  }

  const duration = minutes === 60 ? '1 hour' : `${minutes} min`;
  const nextEmail = new Date(Date.now() + minutes * 60000).toISOString();

  async function confirm(task: Todo) {
    if (delivery) {
      const undoId = crypto.randomUUID();
      await api.completeReminder(task, delivery, undoId);
      onNotice('Task completed.', undoId);
    } else if (receipt) {
      try {
        await api.snooze(task.id, receipt, minutes);
      } catch (err) {
        // Another tab may have used the link since this dialog opened.
        if (!(err instanceof NotFoundError || err instanceof ConflictError)) throw err;
        const current = await api.task(task.id, undefined, receipt);
        if (current.snooze_available !== false) throw err;
        setTarget(current);
        return;
      }
      const delay = minutes === 60 ? '1 hour' : `${minutes} minutes`;
      onNotice(`Reminder snoozed for ${delay}.`);
    }
    close();
  }

  return (
    <Modal
      title={delivery ? 'Complete task' : 'Snooze reminder'}
      description={
        delivery
          ? 'Mark this task as complete?'
          : 'When would you like another email? Your due date will stay the same.'
      }
      onClose={close}
      busy={busy}
      error={error}
      onDismissError={resetFeedback}
    >
      {!delivery && (
        <fieldset className="editor-fields snooze-options" disabled={busy}>
          <legend className="field-label">Remind me in</legend>
          <div className="snooze-durations">
            {durations.map((value) => (
              <button
                key={value}
                type="button"
                className={minutes === value ? 'button primary' : 'button secondary'}
                aria-pressed={minutes === value}
                onClick={() => {
                  resetFeedback();
                  setMinutes(value);
                }}
              >
                {minutes === value && <Check size={16} aria-hidden="true" />}
                {value === 60 ? '1 hour' : `${value} min`}
              </button>
            ))}
          </div>
          <p className="modal-description" aria-live="polite">
            <Bell size={16} aria-hidden="true" />
            Next email around {formatTimestamp(nextEmail, preferences)}
          </p>
        </fieldset>
      )}
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button
          className="button primary"
          disabled={busy}
          onClick={() =>
            void perform(
              () => confirm(target),
              '',
              delivery ? "We couldn't complete your task." : "We couldn't snooze this reminder.",
            )
          }
        >
          {delivery ? 'Complete task' : `Snooze ${duration}`}
        </button>
      </div>
    </Modal>
  );
}
