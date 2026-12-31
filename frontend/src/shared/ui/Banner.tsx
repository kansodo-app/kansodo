import { useState } from 'react';
import { X } from 'lucide-react';

export default function Banner({
  message,
  className = '',
  tone = 'error',
  onDismiss,
}: {
  message: string;
  className?: string;
  tone?: 'error' | 'warning' | 'success';
  onDismiss?: () => void;
}) {
  // Some warnings describe an ongoing condition, like an unsupported time zone.
  // Hide those locally without clearing the underlying failure.
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <div
      role={tone === 'success' ? 'status' : 'alert'}
      className={`banner ${tone}-banner ${className}`}
    >
      <span>{message}</span>
      <button
        type="button"
        className="icon-button"
        aria-label={tone === 'success' ? 'Dismiss confirmation' : `Dismiss ${tone}`}
        onClick={onDismiss ?? (() => setDismissed(true))}
      >
        <X size={16} />
      </button>
    </div>
  );
}
