import { useEffect, useImperativeHandle, useState } from 'react';
import type { Ref, RefObject } from 'react';
import { useFormValid } from '../../shared/ui/ValidatedForm';
import Modal from '../../shared/ui/Modal';
import type { ActionFeedback } from '../../shared/useActionFeedback';

export type LeaveGuard = (leave: () => void) => void;

export function requestLeave(guard: LeaveGuard | null, leave: () => void) {
  if (guard) guard(leave);
  else leave();
}

export default function UnsavedChanges({
  guard,
  nextGuard,
  question = 'Save them before leaving?',
  saveLabel = 'Save changes',
  busyLabel = 'Saving…',
  actions,
  subject,
  onSave,
  onDiscard,
}: {
  guard: Ref<LeaveGuard>;
  nextGuard?: RefObject<LeaveGuard | null>;
  question?: string;
  saveLabel?: string;
  busyLabel?: string;
  actions: ActionFeedback;
  subject: string;
  onSave: (afterSave: () => void) => void;
  onDiscard: () => void;
}) {
  const valid = useFormValid();
  const [destination, setDestination] = useState<(() => void) | null>(null);
  const { busy, error, resetFeedback } = actions;

  useImperativeHandle(guard, () => (leave) => {
    if (busy || destination) return;
    resetFeedback();
    // Capture the second form's guard before saving makes both forms busy.
    const next = nextGuard?.current;
    setDestination(() => (next ? () => next(leave) : leave));
  });

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  function cancel() {
    resetFeedback();
    setDestination(null);
  }

  return (
    <>
      <span className="unsaved-changes" aria-live="polite">
        Unsaved changes
      </span>
      {destination && (
        <Modal
          title="Unsaved changes"
          description={`You have unsaved changes to your ${subject}. ${question}`}
          busy={busy}
          error={error}
          onDismissError={resetFeedback}
          onClose={cancel}
        >
          <div className="modal-actions">
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={cancel}
              data-autofocus
            >
              Cancel
            </button>
            <button
              type="button"
              className="button danger-outline"
              disabled={busy}
              onClick={() => {
                onDiscard();
                destination();
              }}
            >
              Discard changes
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy || !valid}
              onClick={() => onSave(destination)}
            >
              {busy ? busyLabel : saveLabel}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
