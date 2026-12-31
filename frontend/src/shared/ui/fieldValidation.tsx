import FieldSelect from './FieldSelect';
import { RefreshValidity } from './ValidatedForm';
import { useContext, useId, useState } from 'react';
import type { ComponentPropsWithoutRef, InvalidEvent } from 'react';
import { CircleAlert } from 'lucide-react';
import type { Workspace } from '../contracts';

type Control = HTMLInputElement | HTMLSelectElement;
type Messages = {
  missing?: string;
  invalid?: string;
  error?: string;
};

export function useFieldValidation({
  missing = '',
  invalid = missing,
  error = '',
  showMissing = false,
  showError = false,
}: Messages & { showMissing?: boolean; showError?: boolean }) {
  const refresh = useContext(RefreshValidity);
  const id = useId();
  const errorId = `${id}-error`;
  const [message, setMessage] = useState('');

  // Recheck constraints after React updates the value, options or related fields.
  function ref(field: Control | null) {
    if (!field) return;
    const { valueMissing, typeMismatch, tooShort, patternMismatch } = field.validity;
    const { rangeUnderflow, rangeOverflow, stepMismatch } = field.validity;
    const outOfRange = rangeUnderflow || rangeOverflow || stepMismatch;
    const short = field instanceof HTMLInputElement && field.value.length < field.minLength;
    field.setCustomValidity(
      valueMissing
        ? missing
        : typeMismatch || tooShort || short || patternMismatch || outOfRange
          ? invalid
          : error,
    );
    refresh?.();
    if (
      (message || showError || (showMissing && valueMissing)) &&
      message !== field.validationMessage
    ) {
      setMessage(field.validationMessage);
    }
  }

  function onInvalid(event: InvalidEvent<Control>) {
    event.preventDefault();
    const field = event.currentTarget;
    // Native validation fires once per invalid control, in document order.
    if (field.form?.querySelector('input:invalid, select:invalid') !== field) {
      setMessage('');
      return;
    }
    setMessage(field.validationMessage);
    field.focus();
  }

  return {
    control: {
      id,
      ref,
      onInvalid,
      onBlurCapture: (event: React.FocusEvent<Control>) => {
        const field = event.currentTarget;
        if (refresh && field.value) setMessage(field.validationMessage);
      },
      'aria-invalid': message ? true : undefined,
      'aria-describedby': message ? errorId : undefined,
    },
    popup: message && (
      <div className="error-banner validation-popover" id={errorId} role="alert">
        <CircleAlert size={18} aria-hidden="true" />
        {message}
      </div>
    ),
  };
}

type RequiredField = Messages & { label: string; missing: string; showError?: boolean };

export function ValidatedInput({
  label,
  missing,
  invalid,
  error,
  showError,
  ...props
}: RequiredField & ComponentPropsWithoutRef<'input'>) {
  const { control, popup } = useFieldValidation({ missing, invalid, error, showError });
  return (
    <div>
      <label htmlFor={control.id}>{label}</label>
      <input required {...props} {...control} />
      {popup}
    </div>
  );
}

type TextValue = { value: string; onChange: (value: string) => void };

export function CurrentPasswordInput({ value, onChange }: TextValue) {
  return (
    <ValidatedInput
      label="Current password"
      missing="Enter your current password."
      type="password"
      autoComplete="current-password"
      maxLength={1024}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function SelectOptions({ labels }: { labels: Record<string, string> }) {
  return Object.entries(labels).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));
}

export function WorkspaceOptions({ workspaces }: { workspaces: Workspace[] }) {
  return workspaces.map(({ id, name }) => (
    <option key={id} value={id}>
      {name}
    </option>
  ));
}

export function WorkspaceSelect({
  label,
  missing,
  workspaces,
  value,
  onChange,
}: TextValue & { label: string; missing: string; workspaces: Workspace[] }) {
  const { control, popup } = useFieldValidation({ missing });
  // A workspace may disappear while the form is open. Require an explicit replacement.
  const available = workspaces.some((workspace) => workspace.id === value);
  return (
    <div>
      <label htmlFor={control.id}>{label}</label>
      <FieldSelect
        required
        value={available ? value : ''}
        onChange={(event) => onChange(event.target.value)}
        {...control}
      >
        {!available && (
          <option value="" disabled>
            Choose another workspace
          </option>
        )}
        <WorkspaceOptions workspaces={workspaces} />
      </FieldSelect>
      {popup}
    </div>
  );
}
