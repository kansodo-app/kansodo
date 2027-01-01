import { effectiveDeadline } from '../../shared/dates';
import type { Preferences } from '../../shared/contracts';
import DatePicker from '../../shared/ui/DatePicker';
import TimePicker from '../../shared/ui/TimePicker';

export default function DueFields({
  due,
  dueTime,
  recurring,
  preferences,
  onDate,
  onTime,
}: {
  due: string;
  dueTime: string | null;
  recurring: boolean;
  preferences: Preferences;
  onDate: (value: string) => void;
  onTime: (time: string | null) => void;
}) {
  const adjustment = effectiveDeadline(due, dueTime, preferences)?.adjustment;
  return (
    <>
      <div className="form-row due-fields">
        <DatePicker
          required={!!dueTime || recurring}
          missingMessage={
            dueTime
              ? 'Choose a due date for this time.'
              : 'Choose a due date for this repeat schedule.'
          }
          value={due}
          onChange={onDate}
          preferences={preferences}
        />
        <TimePicker value={dueTime} onChange={onTime} format={preferences.time_format} />
      </div>
      {adjustment && <small role="status">{adjustment}</small>}
    </>
  );
}
