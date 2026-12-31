import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { usePicker } from '../useDropdown';
import { useFieldValidation } from './fieldValidation';
import type { Preferences } from '../contracts';
import { weekDays } from '../contracts';
import {
  addDays,
  calendarWeekdays,
  clampDate,
  dateOnly,
  formatDate,
  parseDate,
  shiftMonthStart,
  todayInTimezone,
  weekdayIndex,
} from '../dates';

const monthFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export default function DatePicker({
  value,
  onChange,
  preferences,
  label = 'Due date',
  min = '0001-01-01',
  max = '9999-12-31',
  required = false,
  missingMessage,
  validationError,
}: {
  value: string;
  onChange: (value: string, invalid?: boolean) => void;
  preferences: Preferences;
  label?: string;
  min?: string;
  max?: string;
  required?: boolean;
  missingMessage?: string;
  validationError?: string;
}) {
  const dateLabel = label.endsWith(' date') ? label : `${label} date`;
  const panel = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const format = preferences.date_format;
  const text = draft ?? (value ? formatDate(value, format) : '');
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(value);
  const month = focused.slice(0, 7);
  const today = open ? todayInTimezone(preferences.timezone) : '';
  const outsideRange = (day: string) => day < min || day > max;

  let error = '';
  if (draft && !parseDate(draft.trim(), format))
    error = `Enter a date like ${formatDate('2026-01-31', format)}.`;
  else if (value && outsideRange(value))
    error = `Choose a date between ${formatDate(min, format)} and ${formatDate(max, format)}.`;
  const { control, popup } = useFieldValidation({
    error: validationError || error,
    showError: !!validationError,
    missing: validationError || missingMessage || `Choose the ${dateLabel.toLowerCase()}.`,
    showMissing: !!missingMessage,
  });
  const { id } = control;

  useLayoutEffect(() => {
    const calendar = panel.current;
    if (!open || !calendar) return;
    const heading = calendar.querySelector<HTMLElement>('.calendar-heading')!;
    const day = calendar.querySelector<HTMLButtonElement>(`[data-date="${focused}"]`);
    // The month and year can wrap when text is enlarged.
    calendar.style.setProperty('--calendar-heading-height', heading.offsetHeight + 'px');
    day?.focus();
    if (day && day.getBoundingClientRect().top < heading.getBoundingClientRect().bottom) {
      day.scrollIntoView?.({ block: 'nearest' });
    }
  }, [open, focused]);

  // Focusing a late date can scroll the month controls out of the editor.
  useLayoutEffect(() => {
    if (open) panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);

  const picker = usePicker(open, () => setOpen(false));

  function select(day: string) {
    onChange(day);
    setDraft(null);
    picker.close();
  }

  function moveMonth(amount: number) {
    setFocused(clampDate(shiftMonthStart(month, amount), min, max));
  }

  const calendar = useMemo(() => {
    if (!open) return null;
    const weekStart = weekDays.indexOf(preferences.week_starts_on);
    const first = `${month}-01`;
    const offset = weekdayIndex(first, weekStart);
    const start = addDays(first, -offset);
    const days = Array.from({ length: 42 }, (_, index) => {
      const day = addDays(start, index);
      return {
        day,
        label: parseDate(day, 'YYYY-MM-DD') ? formatDate(day, format) : null,
      };
    });
    return {
      days,
      weekdays: calendarWeekdays(weekStart),
      title: monthFormatter.format(dateOnly(first)),
    };
  }, [open, month, preferences.week_starts_on, format]);

  return (
    <div className="date-picker" {...picker.props}>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="date-picker-input">
        <input
          {...control}
          required={required}
          value={text}
          placeholder={format}
          autoComplete="off"
          onChange={(event) => {
            const raw = event.target.value;
            setDraft(raw);
            const parsed = parseDate(raw.trim(), format);
            if (required || !raw || parsed) onChange(parsed || '', !!raw && !parsed);
          }}
          onBlur={(event) => {
            if (event.currentTarget.validity.valid) setDraft(null);
          }}
        />
        <button
          ref={picker.toggle}
          type="button"
          className="date-picker-toggle"
          aria-label={`Choose ${dateLabel.toLowerCase()}`}
          aria-expanded={open}
          aria-controls={open ? `${id}-calendar` : undefined}
          onClick={() => {
            setFocused(clampDate(value || todayInTimezone(preferences.timezone), min, max));
            setOpen(!open);
          }}
        >
          <CalendarDays size={18} aria-hidden="true" />
        </button>
      </div>
      {popup}
      {calendar && (
        <div
          ref={panel}
          id={`${id}-calendar`}
          className="date-calendar"
          role="group"
          aria-label={`${dateLabel} calendar`}
        >
          <div className="calendar-heading">
            <button
              type="button"
              aria-label="Previous month"
              disabled={month <= min.slice(0, 7)}
              onClick={() => moveMonth(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            <strong aria-live="polite">{calendar.title}</strong>
            <button
              type="button"
              aria-label="Next month"
              disabled={month >= max.slice(0, 7)}
              onClick={() => moveMonth(1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          <div role="grid" aria-label={calendar.title}>
            <div role="row" className="calendar-week">
              {calendar.weekdays.map((day) => (
                <span key={day} role="columnheader" aria-label={day}>
                  {day.slice(0, 2)}
                </span>
              ))}
            </div>
            {Array.from({ length: 6 }, (_, row) => (
              <div key={row} role="row" className="calendar-week">
                {calendar.days.slice(row * 7, row * 7 + 7).map(({ day, label }, index) =>
                  label === null ? (
                    <div key={`empty-${index}`} role="gridcell" />
                  ) : (
                    <div key={day} role="gridcell" aria-selected={day === value}>
                      <button
                        type="button"
                        data-date={day}
                        disabled={outsideRange(day)}
                        tabIndex={day === focused ? 0 : -1}
                        aria-label={label}
                        aria-current={day === today ? 'date' : undefined}
                        className={`${day.slice(0, 7) !== month ? 'other-month' : ''}${day === value ? ' chosen' : ''}`}
                        onClick={() => select(day)}
                        onKeyDown={(event) => {
                          const offsets: Record<string, number> = {
                            ArrowLeft: -1,
                            ArrowRight: 1,
                            ArrowUp: -7,
                            ArrowDown: 7,
                            Home: -index,
                            End: 6 - index,
                          };
                          if (!Object.hasOwn(offsets, event.key)) return;
                          const next = addDays(day, offsets[event.key]);
                          if (parseDate(next, 'YYYY-MM-DD')) {
                            event.preventDefault();
                            setFocused(clampDate(next, min, max));
                          }
                        }}
                      >
                        {Number(day.slice(-2))}
                      </button>
                    </div>
                  ),
                )}
              </div>
            ))}
          </div>
          <div className="calendar-actions">
            <button type="button" onClick={() => select('')}>
              Clear date
            </button>
            <button
              type="button"
              disabled={outsideRange(today)}
              onClick={() => select(today)}
            >
              Today
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
