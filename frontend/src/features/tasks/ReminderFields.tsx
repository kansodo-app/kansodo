import { useMemo, useReducer, useState } from 'react';
import type { Reminder, Preferences, Todo } from '../../shared/contracts';
import {
  addDays,
  displayTimezone,
  formatTimestampParts,
  millisecondsPerDay,
  todayInTimezone,
} from '../../shared/dates';
import FieldSelect from '../../shared/ui/FieldSelect';
import TimePicker from '../../shared/ui/TimePicker';
import { useFieldValidation, ValidatedInput } from '../../shared/ui/fieldValidation';

const maxLeadMinutes = 40320;
const presets = new Map([
  [0, 'At due time'],
  [5, '5 minutes before'],
  [15, '15 minutes before'],
  [30, '30 minutes before'],
  [60, '1 hour before'],
  [1440, '1 day before'],
  [10080, '1 week before'],
]);

export function sameReminder(a: Reminder, b: Reminder) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      a.days_before === b.days_before &&
      a.time === b.time)
  );
}

export function reminderTime(
  day: string,
  clock: string | null,
  value: Reminder,
  zone: string,
) {
  if (value == null) return null;
  const timed = typeof value === 'number';
  if (timed && (!Number.isInteger(value) || value < 0 || value > maxLeadMinutes)) return null;
  const time = timed ? clock : value.time;
  if (!time) return null;
  const date = timed ? day : addDays(day, -value.days_before);
  const target = Date.parse(date + 'T' + time + 'Z');
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: displayTimezone(zone),
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  });
  // Compare local clock readings on a common timeline, independent of the browser zone.
  function wallTime(instant: number) {
    const at = new Date(instant);
    return Date.parse(todayInTimezone(zone, at) + 'T' + formatter.format(at) + 'Z');
  }

  // Match the worker's local_instant. Yesterday's offset picks the first repeated hour.
  const yesterday = target - millisecondsPerDay;
  let instant = target + (yesterday - wallTime(yesterday));
  const correction = target - wallTime(instant);
  if (correction) {
    const adjusted = instant + correction;
    if (wallTime(adjusted) === target) {
      instant = adjusted;
    } else {
      // A skipped clock time resolves to the first valid minute after the gap.
      let low = adjusted;
      while (instant - low > 60000) {
        const mid = low + Math.floor((instant - low) / 120000) * 60000;
        if (wallTime(mid) < target) low = mid;
        else instant = mid;
      }
    }
  }
  return instant - (timed ? value * 60000 : 0);
}

export function useReminderSchedule(
  todo: Todo | null,
  due: string,
  dueTime: string | null,
  selected: Reminder,
  preferences: Preferences,
) {
  const incompatible = !!due && selected != null && (typeof selected === 'number') !== !!dueTime;
  const reminder = due && !incompatible ? selected : null;
  const changedReminder = !sameReminder(reminder, todo?.reminder ?? null);
  const [, revalidate] = useReducer((n) => n + 1, 0);
  const planned = useMemo(
    () => reminderTime(due, dueTime, reminder, preferences.timezone),
    [due, dueTime, reminder, preferences.timezone],
  );
  const scheduleChanged =
    due !== todo?.due_date || dueTime !== (todo?.due_time ?? null) || changedReminder;
  const disabled = !preferences.email_reminders && reminder != null && scheduleChanged;
  function reminderExpired() {
    return !disabled && scheduleChanged && planned != null && planned <= Date.now();
  }

  const nextEmail = !scheduleChanged && todo?.snoozed_until ? Date.parse(todo.snoozed_until) : planned;
  let reminderPreview: string | undefined;
  if (
    preferences.email_reminders &&
    !todo?.paused &&
    !todo?.completed &&
    nextEmail != null &&
    nextEmail > Date.now()
  ) {
    const { date, time } = formatTimestampParts(new Date(nextEmail).toISOString(), preferences);
    reminderPreview = date + ' at ' + time;
  }

  function canSave() {
    // The scheduled minute may have passed since the last render.
    if (reminderExpired()) {
      revalidate();
      return false;
    }
    return !disabled && !incompatible;
  }

  return {
    canSave,
    changedReminder,
    fields: {
      due,
      incompatible,
      timed: !!dueTime,
      value: reminder,
      format: preferences.time_format,
      passed: reminderExpired(),
      preview: reminderPreview,
      deliveryDisabled: disabled,
    },
  };
}

interface Props {
  label?: string;
  timed: boolean;
  value: Reminder;
  onChange: (value: Reminder) => void;
  format: Preferences['time_format'];
  incompatible?: boolean;
  passed?: boolean;
  deliveryDisabled?: boolean;
  preview?: string;
  due?: string;
}

export function ReminderFields({
  label = 'Email reminder',
  timed,
  value,
  onChange,
  format,
  incompatible,
  passed,
  deliveryDisabled,
  preview,
  due,
}: Props) {
  const [custom, setCustom] = useState(false);
  const allDay = value && typeof value === 'object' ? value : null;
  const customTime = timed && typeof value === 'number' && (custom || !presets.has(value));
  const pastError = passed ? 'This reminder time has passed. Choose a future time or None.' : '';
  const error = incompatible
    ? 'Choose a compatible reminder or None.'
    : deliveryDisabled
      ? 'Email reminders are off. Enable them in settings or choose None.'
      : allDay || customTime
        ? ''
        : pastError;
  const { control, popup } = useFieldValidation({ error, showError: true });
  const option = incompatible
    ? 'choose'
    : customTime
      ? 'custom'
      : allDay
        ? String(allDay.days_before)
        : String(value ?? 'none');
  return (
    <div>
      <div className={due ? 'form-row reminder-row' : 'reminder-default'}>
        <div>
          <label>
            {label}
            <FieldSelect
              {...control}
              aria-label={label}
              value={option}
              required
              onChange={(e) => {
                const next = e.target.value;
                setCustom(next === 'custom');
                if (next === 'none') onChange(null);
                else if (timed) onChange(next === 'custom' ? 45 : Number(next));
                else onChange({ days_before: Number(next), time: allDay?.time ?? '09:00' });
              }}
            >
              {incompatible && (
                <option value="choose" disabled>
                  Choose a new reminder
                </option>
              )}
              <option value="none">None</option>
              {timed ? (
                <>
                  {Array.from(presets, ([n, text]) => (
                    <option key={n} value={n}>
                      {text}
                    </option>
                  ))}
                  <option value="custom">Custom</option>
                </>
              ) : (
                <>
                  <option value="0">On the due date</option>
                  <option value="1">The day before</option>
                </>
              )}
            </FieldSelect>
          </label>
          {popup}
        </div>
        {customTime && (
          <ValidatedInput
            type="number"
            label="Minutes before"
            error={pastError}
            showError
            missing="Enter a lead time."
            invalid="Enter 1 to 40,320 minutes."
            min={1}
            max={maxLeadMinutes}
            step={1}
            value={Number.isNaN(value) ? '' : value}
            onChange={(e) => {
              // Keep saved custom values editable when stepping through a preset.
              setCustom(true);
              // An empty number is NaN, distinct from the valid "At due time" preset (0).
              onChange(e.target.valueAsNumber);
            }}
          />
        )}
        {allDay && (
          <TimePicker
            required
            label="Reminder time"
            error={pastError}
            format={format}
            value={allDay.time || null}
            onChange={(time) => onChange({ ...allDay, time: time ?? '' })}
          />
        )}
      </div>
      {preview && !(customTime && value === 0) && (
        <small className="repeat-preview" aria-live="polite">
          Email will be sent {preview}.
        </small>
      )}
    </div>
  );
}
