import { useRef, useState } from 'react';
import { actionError, requestError } from './errors';

export function useActionFeedback(onNotice?: (message: string) => void) {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState('');

  function resetFeedback() {
    setError('');
  }

  async function perform(action: () => Promise<void>, message = '', fallback = requestError) {
    // State disables controls on the next render; the ref also guards same-tick submissions.
    if (inFlight.current) return;
    inFlight.current = true;
    resetFeedback();
    setBusy(true);
    try {
      await action();
      if (message) onNotice?.(message);
    } catch (err) {
      setError(actionError(err, fallback));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return { busy, error, setError, resetFeedback, perform };
}

export type ActionFeedback = ReturnType<typeof useActionFeedback>;

export function useModalAction(onClose: () => void, fallback: string) {
  const { busy, error, resetFeedback, perform } = useActionFeedback();

  function submitAction(action: () => Promise<void>) {
    return perform(
      async () => {
        await action();
        onClose();
      },
      '',
      fallback,
    );
  }

  const modalProps = { onClose, busy, error, onDismissError: resetFeedback };
  return { busy, error, resetFeedback, submitAction, modalProps };
}
