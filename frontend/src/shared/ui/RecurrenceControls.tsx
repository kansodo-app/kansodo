import FieldSelect from './FieldSelect';
import { weekDays, type Preferences, type OverdueBehavior } from '../contracts';
import { weekdayLabels } from '../dates';

// Recurrence rules number Monday as 0, calendar dates number Sunday as 0.
const dayName = (day: number) => weekDays[(day + 1) % 7];
export const fullDay = (day: number) => weekdayLabels[dayName(day)];
export const shortDay = (day: number) => fullDay(day).slice(0, 3);

export function CalendarChoices({
  label,
  options,
  required = true,
  selected,
  onChange,
  className = 'repeat-days',
}: {
  label: string;
  options: { value: number; name: string; ariaLabel?: string }[];
  required?: boolean;
  selected: number[];
  onChange: (values: number[]) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={className}>
      {options.map(({ name, value, ariaLabel }) => {
        const active = selected.includes(value);
        return (
          <button
            key={value}
            type="button"
            aria-label={ariaLabel}
            aria-pressed={active}
            disabled={required && active && selected.length === 1}
            onClick={() =>
              onChange(
                active
                  ? selected.filter((n) => n !== value)
                  : [...selected, value].sort((a, b) => a - b),
              )
            }
          >
            {name}
          </button>
        );
      })}
    </div>
  );
}

export function DayChoices({
  label,
  start,
  days,
  onChange,
  required = false,
}: {
  label: string;
  start: Preferences['week_starts_on'];
  days: number[];
  onChange: (days: number[]) => void;
  required?: boolean;
}) {
  const first = (weekDays.indexOf(start) + 6) % 7;
  const options = weekDays.map((_, index) => {
    const value = (index + first) % 7;
    return { value, name: shortDay(value), ariaLabel: dayName(value) };
  });
  return (
    <CalendarChoices
      className="repeat-days weekday-choices"
      label={label}
      options={options}
      selected={days}
      required={required}
      onChange={onChange}
    />
  );
}

const descriptions = {
  skip: 'Keep the overdue task open. Completing or skipping it moves to the next future date.',
  catch_up: 'Complete each missed occurrence before moving to the next.',
  auto_skip: 'Skip overdue dates automatically. Each skip uses one occurrence.',
};

export function OverdueSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: OverdueBehavior;
  onChange: (value: OverdueBehavior) => void;
}) {
  return (
    <div>
      <label>
        {label}
        <FieldSelect
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value as OverdueBehavior)}
        >
          <option value="skip">Skip missed dates</option>
          <option value="catch_up">Catch up</option>
          <option value="auto_skip">Automatically skip</option>
        </FieldSelect>
      </label>
      <small className="repeat-preview">{descriptions[value]}</small>
    </div>
  );
}
