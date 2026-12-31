import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Clock3 } from 'lucide-react';
import type { Preferences } from '../contracts';
import { formatTime, parseTime } from '../dates';
import { usePicker } from '../useDropdown';
import { useFieldValidation } from './fieldValidation';

type Props = {
  label?: string;
  required?: boolean;
  error?: string;
  value: string | null;
  format: Preferences['time_format'];
  onChange: (time: string | null) => void;
};

function twoDigits(value: number) {
  return String(value).padStart(2, '0');
}

export default function TimePicker({
  value,
  format,
  onChange,
  label = 'Due time',
  required = false,
  error = '',
}: Props) {
  const options = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const formatError =
    draft && !parseTime(draft, format)
      ? 'Enter a time like ' + formatTime('15:30', format) + '.'
      : '';
  const { control, popup } = useFieldValidation({
    error: formatError || error,
    missing: 'Choose a reminder time.',
    showError: !!error,
    showMissing: required,
  });
  const open = selection !== null;

  const picker = usePicker(open, () => setSelection(null));

  useEffect(() => {
    if (open) options.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);

  function finish(next: string | null) {
    setDraft(null);
    onChange(next);
    picker.close();
  }

  function wheel(unit: 'hour' | 'minute' | 'period', value: string) {
    const [hour, minute] = value.split(':').map(Number);
    function option(direction: number) {
      if (unit === 'minute') {
        const label = twoDigits((minute + direction * 15 + 60) % 60);
        return { time: twoDigits(hour) + ':' + label, label };
      }
      const step = unit === 'period' ? 12 : 1;
      const h = (hour + direction * step + 24) % 24;
      const time = twoDigits(h) + ':' + twoDigits(minute);
      if (unit === 'period') return { time, label: h < 12 ? 'AM' : 'PM' };
      const label = format === '12h' ? String(h % 12 || 12) : twoDigits(h);
      return { time, label };
    }
    const current = option(0);
    return (
      <div className="time-wheel">
        {[-1, 1].map((step) => {
          const next = option(step);
          const Icon = step < 0 ? ChevronUp : ChevronDown;
          return (
            <button
              key={step}
              type="button"
              aria-label={(step < 0 ? 'Previous ' : 'Next ') + unit + ', ' + next.label}
              onClick={() => setSelection(next.time)}
            >
              <Icon size={16} />
              {unit === 'period' && step < 0 === (current.label === 'AM') ? null : next.label}
            </button>
          );
        })}
        <strong>{current.label}</strong>
      </div>
    );
  }

  return (
    <div className="time-picker" {...picker.props}>
      <label htmlFor={control.id} className="field-label">
        {label}
      </label>
      <div className="date-picker-input">
        <input
          {...control}
          required={required}
          autoComplete="off"
          placeholder="No time"
          value={draft ?? (value ? formatTime(value, format) : '')}
          onFocus={() => setSelection(null)}
          onChange={(event) => {
            const text = event.target.value;
            setDraft(text);
            const parsed = parseTime(text, format);
            if (!text || parsed) onChange(parsed);
          }}
          onBlur={() => {
            if (!formatError) setDraft(null);
          }}
        />
        <button
          ref={picker.toggle}
          type="button"
          className="date-picker-toggle"
          aria-label={'Choose ' + label.toLowerCase()}
          aria-expanded={open}
          aria-controls={open ? control.id + '-clock' : undefined}
          onClick={() => setSelection(open ? null : (value ?? '09:00'))}
        >
          <Clock3 size={18} aria-hidden="true" />
        </button>
      </div>
      {popup}
      {open && (
        <div
          ref={options}
          className="time-options"
          role="group"
          aria-label="Choose time"
          id={control.id + '-clock'}
        >
          <div className="time-wheels" aria-live="polite">
            {wheel('hour', selection)}
            {wheel('minute', selection)}
            {format === '12h' && wheel('period', selection)}
          </div>
          <div className="time-actions">
            {!required && (
              <button className="clear-button" type="button" onClick={() => finish(null)}>
                Clear time
              </button>
            )}
            <button className="button primary" type="button" onClick={() => finish(selection)}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
