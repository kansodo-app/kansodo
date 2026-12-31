import FieldSelect from '../../shared/ui/FieldSelect';
import { useState, type ReactNode } from 'react';
import type { OverdueBehavior, Preferences, Recurrence } from '../../shared/contracts';
import { weekDays } from '../../shared/contracts';
import { shortMonths } from '../../shared/dates';
import {
  CalendarChoices,
  DayChoices,
  OverdueSelect,
  fullDay,
  shortDay,
} from '../../shared/ui/RecurrenceControls';
import { SelectOptions } from '../../shared/ui/fieldValidation';
import DatePicker from '../../shared/ui/DatePicker';

const weekdays = [0, 1, 2, 3, 4];
const weekend = [5, 6];
const positions = ['First', 'Second', 'Third', 'Fourth', 'Last'];
const clearPattern = {
  use_working_days: false,
  weekdays: [],
  months: [],
  days_before_end: null,
  last_day: false,
  month_days: [],
  monthly_weekday: null,
};
const units = ['day', 'week', 'month', 'year'] as const;

const monthChoices = shortMonths.map((name, index) => ({ name, value: index + 1 }));
const dateChoices = Array.from({ length: 31 }, (_, i) => ({ name: String(i + 1), value: i + 1 }));

const repeatOptions = {
  day: 'Every day',
  weekdays: 'Every weekday',
  week: 'Every week',
  month: 'Every month',
  year: 'Every year',
  custom: 'Custom…',
};

const customPresets = {
  working_days: 'Every working day',
  weekend: 'Every weekend',
  alternate_weekend: 'Every other weekend',
};

function weeklyPreset({ interval, weekdays: days }: Recurrence) {
  if (days.join() === weekdays.join() && interval === 1) return 'weekdays';
  if (days.join() === weekend.join()) {
    if (interval === 1) return 'weekend';
    if (interval === 2) return 'alternate_weekend';
  }
}

export function repeatLabel(rule: Recurrence) {
  const { frequency, interval, mode, last_day, weekdays: days } = rule;
  if (rule.use_working_days)
    return `${customPresets.working_days} · ${days.map(shortDay).join(', ')}`;
  const weekly = weeklyPreset(rule);
  if (weekly) return weekly === 'weekdays' ? repeatOptions.weekdays : customPresets[weekly];
  const gap = interval === 1 ? frequency : `${interval} ${frequency}s`;
  if (mode === 'completion') return `${interval === 1 ? '1 ' : ''}${gap} after completion`;
  if (rule.months?.length)
    return `Every ${gap} in ${rule.months.map((m) => shortMonths[m - 1]).join(', ')}`;
  if (rule.days_before_end)
    return `${rule.days_before_end} day${rule.days_before_end === 1 ? '' : 's'} before the end of every ${gap}`;
  if (rule.monthly_weekday) {
    const { position, weekday } = rule.monthly_weekday;
    const name =
      weekday === 'workday' ? 'working day' : weekday === 'weekday' ? weekday : fullDay(weekday);
    return `${positions[position === -1 ? 4 : position - 1]} ${name} of every ${gap}`;
  }
  if (rule.month_days?.length) return `Every ${gap} on ${rule.month_days.join(', ')}`;
  if (last_day) return `Last day of every ${gap}`;
  return `Every ${gap}` + (days.length ? ' on ' + days.map(shortDay).join(', ') : '');
}

function preset(value: string, workingDays: number[], overdue: OverdueBehavior): Recurrence {
  let days: number[] = [];
  if (value === 'working_days') days = workingDays;
  if (value === 'weekdays') days = weekdays;
  if (value === 'weekend' || value === 'alternate_weekend') days = weekend;
  return {
    frequency: units.find((unit) => unit === value) ?? 'week',
    interval: value === 'alternate_weekend' ? 2 : 1,
    overdue,
    use_working_days: value === 'working_days',
    mode: 'fixed',
    last_day: false,
    remaining: null,
    until: null,
    weekdays: days,
  };
}

function choiceFor(rule: Recurrence | null) {
  if (!rule) return '';
  if (rule.use_working_days || rule.until || rule.remaining) return 'custom';
  if (
    rule.interval !== 1 ||
    rule.mode !== 'fixed' ||
    rule.months?.length ||
    rule.days_before_end ||
    rule.last_day ||
    rule.month_days?.length ||
    rule.monthly_weekday
  )
    return 'custom';
  if (!rule.weekdays.length) return rule.frequency;
  return weeklyPreset(rule) === 'weekdays' ? 'weekdays' : 'custom';
}

export default function RepeatFields({
  rule,
  onChange,
  date,
  anchor,
  preferences,
  existing,
  onPreview,
  children,
}: {
  children?: ReactNode;
  rule: Recurrence | null;
  onChange: (rule: Recurrence | null) => void;
  date: string;
  anchor: number;
  preferences: Preferences;
  existing: boolean;
  onPreview: () => void;
}) {
  const [choice, setChoice] = useState(() => choiceFor(rule));
  const [end, setEnd] = useState(rule?.until ? 'until' : rule?.remaining ? 'count' : 'never');
  const [overdue, setOverdue] = useState(
    rule?.overdue ?? (existing ? 'skip' : preferences.default_overdue),
  );
  function update(changes: Partial<Recurrence>) {
    if (rule) onChange({ ...rule, ...changes });
  }
  return (
    <>
      <label>
        Repeat
        <FieldSelect
          aria-label="Repeat"
          value={choice}
          onChange={(event) => {
            const value = event.target.value;
            setChoice(value);
            if (value === 'custom' && rule) return;
            setEnd('never');
            onChange(value ? preset(value, preferences.working_days, overdue) : null);
          }}
        >
          <option value="">{existing ? 'Stop repeating' : 'Does not repeat'}</option>
          <SelectOptions labels={repeatOptions} />
        </FieldSelect>
      </label>
      {rule && (
        <div className="repeat-panel repeat-settings">
          {choice === 'custom' && (
            <>
              <div className="repeat-days repeat-presets" role="group" aria-label="Quick schedules">
                {Object.entries(customPresets).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={
                      (rule.use_working_days ? 'working_days' : weeklyPreset(rule)) === value
                    }
                    onClick={() =>
                      update({
                        ...clearPattern,
                        ...preset(value, preferences.working_days, overdue),
                        until: rule.until,
                        remaining: rule.remaining,
                      })
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="form-row">
                <label>
                  Repeat every
                  <input
                    required
                    type="number"
                    min={1}
                    max={999}
                    value={rule.interval || ''}
                    onChange={(e) =>
                      update({ interval: Number(e.target.value), use_working_days: false })
                    }
                  />
                </label>
                <label>
                  Unit
                  <FieldSelect
                    value={rule.frequency}
                    onChange={(e) =>
                      update({
                        frequency: e.target.value as Recurrence['frequency'],
                        ...clearPattern,
                      })
                    }
                  >
                    {units.map((unit) => (
                      <option key={unit} value={unit}>
                        {unit[0].toUpperCase() + unit.slice(1)}
                        {rule.interval !== 1 && 's'}
                      </option>
                    ))}
                  </FieldSelect>
                </label>
              </div>
              <label>
                Schedule
                <FieldSelect
                  value={rule.mode}
                  onChange={(e) =>
                    update({
                      mode: e.target.value as Recurrence['mode'],
                      overdue: e.target.value === 'completion' ? 'skip' : overdue,
                      ...clearPattern,
                    })
                  }
                >
                  <option value="fixed">Based on scheduled date</option>
                  <option value="completion">After completion</option>
                </FieldSelect>
              </label>
              {rule.mode === 'fixed' && rule.frequency === 'week' && (
                <DayChoices
                  label="Repeat on"
                  start={preferences.week_starts_on}
                  days={rule.weekdays}
                  onChange={(weekdays) => update({ weekdays, use_working_days: false })}
                />
              )}
              {rule.mode === 'fixed' && rule.frequency === 'year' && (
                <YearlyMonths
                  selected={rule.months ?? []}
                  date={date}
                  onChange={(months) => update({ months })}
                />
              )}
              {rule.mode === 'fixed' && rule.frequency === 'month' && (
                <MonthlyPattern
                  workingDays={preferences.working_days}
                  rule={rule}
                  update={update}
                  anchor={anchor}
                />
              )}
              <div className="form-row">
                <label>
                  Ends
                  <FieldSelect
                    value={end}
                    onChange={(e) => {
                      const value = e.target.value;
                      setEnd(value);
                      update({ until: null, remaining: value === 'count' ? 10 : null });
                    }}
                  >
                    <option value="never">Never</option>
                    <option value="until">On date</option>
                    <option value="count">After</option>
                  </FieldSelect>
                </label>
                {end === 'until' && (
                  <DatePicker
                    required
                    label="End date"
                    min={date || undefined}
                    value={rule.until || ''}
                    preferences={preferences}
                    onChange={(d) => update({ until: d || null })}
                  />
                )}
                {end === 'count' && (
                  <label>
                    Occurrences including this one
                    <input
                      type="number"
                      required
                      min={1}
                      max={9999}
                      value={rule.remaining || ''}
                      onChange={(e) => update({ remaining: Number(e.target.value) })}
                    />
                  </label>
                )}
              </div>
            </>
          )}
          {rule.mode === 'fixed' && (
            <OverdueSelect
              label="Overdue behavior"
              value={overdue}
              onChange={(value) => {
                setOverdue(value);
                update({ overdue: value });
              }}
            />
          )}
          <button
            type="button"
            className="button secondary"
            disabled={!date || (end === 'until' && (!rule.until || rule.until < date))}
            onClick={(event) => {
              // Pickers can still hold the last valid value while the user types.
              const invalid = event.currentTarget.form?.querySelector<HTMLInputElement>(
                '.due-fields input:invalid, .repeat-settings input:invalid',
              );
              if (invalid) invalid.reportValidity();
              else onPreview();
            }}
          >
            View schedule
          </button>
          {children}
        </div>
      )}
    </>
  );
}

function YearlyMonths({
  selected,
  date,
  onChange,
}: {
  selected: number[];
  date: string;
  onChange: (months: number[]) => void;
}) {
  return (
    <>
      <label>
        Repeat in
        <FieldSelect
          value={selected.length ? 'months' : 'same'}
          onChange={(e) =>
            onChange(e.target.value === 'months' ? [Number(date.slice(5, 7)) || 1] : [])
          }
        >
          <option value="same">Same month each year</option>
          <option value="months">Specific months</option>
        </FieldSelect>
      </label>
      {selected.length > 0 && (
        <>
          <CalendarChoices
            label="Months of the year"
            className="repeat-days month-choices"
            options={monthChoices}
            selected={selected}
            onChange={onChange}
          />
          <small>The due date stays first. Shorter months use their last day.</small>
        </>
      )}
    </>
  );
}

function MonthlyPattern({
  workingDays,
  rule,
  update,
  anchor,
}: {
  workingDays: number[];
  rule: Recurrence;
  update: (changes: Partial<Recurrence>) => void;
  anchor: number;
}) {
  const pattern = rule.monthly_weekday;
  const days = rule.month_days ?? [];
  let kind = 'date';
  if (rule.days_before_end != null) kind = 'offset';
  else if (pattern) kind = 'ordinal';
  else if (days.length) kind = 'dates';
  else if (rule.last_day) kind = 'last';
  return (
    <>
      <label>
        Repeat on
        <FieldSelect
          aria-label="Repeat on"
          value={kind}
          onChange={(e) => {
            const value = e.target.value;
            update({
              last_day: value === 'last',
              days_before_end: value === 'offset' ? 1 : null,
              monthly_weekday: value === 'ordinal' ? { position: 1, weekday: 0 } : null,
              month_days: value === 'dates' ? [anchor || 1] : [],
            });
          }}
        >
          <option value="date">Same day of the month</option>
          <option value="last">Last day of the month</option>
          <option value="offset">Days before month-end</option>
          <option value="ordinal">Weekday of the month</option>
          <option value="dates">Specific dates</option>
        </FieldSelect>
      </label>
      {kind === 'offset' && (
        <label>
          Days before month-end
          <input
            type="number"
            required
            min={1}
            max={27}
            value={rule.days_before_end || ''}
            onChange={(e) => update({ days_before_end: Number(e.target.value) })}
          />
        </label>
      )}
      {pattern && (
        <div className="form-row">
          <label>
            Position
            <FieldSelect
              aria-label="Position"
              value={pattern.position}
              onChange={(e) =>
                update({ monthly_weekday: { ...pattern, position: Number(e.target.value) } })
              }
            >
              {positions.map((name, i) => (
                <option key={name} value={i === 4 ? -1 : i + 1}>
                  {name}
                </option>
              ))}
            </FieldSelect>
          </label>
          <label>
            Day
            <FieldSelect
              aria-label="Day"
              value={pattern.weekday}
              onChange={(e) => {
                const value = e.target.value;
                update({
                  monthly_weekday: {
                    ...pattern,
                    weekday: value === 'workday' || value === 'weekday' ? value : Number(value),
                    working_days: value === 'workday' ? workingDays : null,
                  },
                });
              }}
            >
              {weekDays.map((_, day) => (
                <option key={day} value={day}>
                  {fullDay(day)}
                </option>
              ))}
              <option value="weekday">Weekday (Mon–Fri)</option>
              <option value="workday">Working day</option>
            </FieldSelect>
          </label>
        </div>
      )}
      {pattern?.working_days && (
        <small>Working days · {pattern.working_days.map(shortDay).join(', ')}</small>
      )}
      {days.length > 0 && (
        <>
          <CalendarChoices
            label="Days of the month"
            options={dateChoices}
            selected={days}
            onChange={(month_days) => update({ month_days })}
          />
          <small>Choose one or more dates. Shorter months use the last day once.</small>
        </>
      )}
      {pattern || days.length || kind === 'offset' ? (
        <small>The due date stays first. This pattern sets the following dates.</small>
      ) : null}
    </>
  );
}
