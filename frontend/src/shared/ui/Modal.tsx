import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import Banner from './Banner';
import { X } from 'lucide-react';

export default function Modal({
  children,
  title,
  description,
  onClose,
  busy,
  error,
  onDismissError,
  closeFooter,
}: {
  children: ReactNode;
  title: string;
  description?: ReactNode;
  onClose: () => void;
  busy: boolean;
  error: string;
  onDismissError?: () => void;
  closeFooter?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    const target =
      dialog?.querySelector<HTMLElement>('[data-autofocus]') ?? dialog?.querySelector('h2');
    target?.focus();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    if (error && ref.current) ref.current.scrollTop = 0;
  }, [error]);

  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={title}
      onCancel={(event) => {
        // React propagates dialog cancellation to enclosing editors, even through portals.
        event.stopPropagation();
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current && !busy) onClose();
      }}
    >
      <div className="modal-content">
        <div className="modal-heading">
          <h2 tabIndex={-1}>{title}</h2>
          <button
            className="icon-button"
            type="button"
            aria-label="Close dialog"
            disabled={busy}
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </div>
        {description && <p className="modal-description">{description}</p>}
        {error && <Banner className="form-error" message={error} onDismiss={onDismissError} />}
        {children}
        {closeFooter && (
          <div className="modal-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
              Close
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}
