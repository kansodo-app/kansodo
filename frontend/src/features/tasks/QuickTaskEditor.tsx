import { useState } from 'react';
import type { Preferences, Reminder, Todo, TodoInput } from '../../shared/contracts';
import { dueLabel, formatTime } from '../../shared/dates';
import Modal from '../../shared/ui/Modal';
import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useModalAction } from '../../shared/useActionFeedback';
import PriorityField from './PriorityField';
import DueFields from './DueFields';
import { ReminderFields, useReminderSchedule } from './ReminderFields';

const fieldLabels = { date: 'due date', reminder: 'reminder', priority: 'priority' };
export type QuickEdit = { todo: Todo; field: keyof typeof fieldLabels };

export default function QuickTaskEditor({
  todo,
  field,
  preferences,
  today,
  onClose,
  onSave,
}: QuickEdit & {
  preferences: Preferences;
  today: string;
  onClose: () => void;
  onSave: (changes: Partial<TodoInput>) => Promise<void>;
}) {
  const editingDate = field === 'date';
  const editingPriority = field === 'priority';
  const [priority, setPriority] = useState(todo.priority);
  const recurring = !!todo.recurrence && !todo.completed;
  const [due, setDue] = useState(todo.due_date ?? '');
  const [dueTime, setDueTime] = useState(todo.due_time ?? null);
  const [choice, setChoice] = useState<Reminder>();
  const selected = choice === undefined ? (todo.reminder ?? null) : choice;
  const { fields, canSave, changedReminder } = useReminderSchedule(
    todo,
    due,
    dueTime,
    selected,
    preferences,
  );
  const { busy, modalProps, submitAction } = useModalAction(
    onClose,
    `We couldn’t update this ${fieldLabels[field]}.`,
  );

  const changes: Partial<TodoInput> = {};
  if (editingPriority) {
    if (priority !== todo.priority) changes.priority = priority;
  } else {
    if ((due || null) !== todo.due_date) changes.due_date = due || null;
    if (dueTime !== (todo.due_time ?? null)) changes.due_time = dueTime;
    if (changedReminder) changes.reminder = fields.value;
  }
  const unchanged = !Object.keys(changes).length;
  if (recurring) changes.scope = 'one';

  // A valid reminder follows the deadline automatically. Only ask for a choice if needed.
  const showReminder =
    field === 'reminder' ||
    fields.incompatible ||
    fields.passed ||
    fields.deliveryDisabled ||
    choice !== undefined;
  let description = recurring ? 'This occurrence only' : '';
  if (field === 'reminder') {
    const day = dueLabel(due, preferences, today);
    const date = day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : day;
    const time = dueTime ? ' at ' + formatTime(dueTime, preferences.time_format) : '';
    description = 'Due ' + date + time + (recurring ? ' · ' + description : '');
  }

  return (
    <Modal title={`Edit ${fieldLabels[field]}`} description={description} {...modalProps}>
      <ValidatedForm
        className="quick-editor modal-editor-form"
        onSubmit={() => {
          if (unchanged || (!editingPriority && !canSave())) return;
          void submitAction(() => onSave(changes));
        }}
      >
        <fieldset className="editor-fields" disabled={busy}>
          {editingPriority && <PriorityField value={priority} onChange={setPriority} />}
          {editingDate && (
            <DueFields
              due={due}
              dueTime={dueTime}
              recurring={recurring}
              preferences={preferences}
              onDate={setDue}
              onTime={setDueTime}
            />
          )}
          {!editingPriority && due && showReminder && (
            <ReminderFields
              {...fields}
              preview={editingDate ? undefined : fields.preview}
              onChange={setChoice}
            />
          )}
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <SubmitButton className="button primary" disabled={busy || unchanged}>
            {busy ? 'Saving…' : 'Save changes'}
          </SubmitButton>
        </div>
      </ValidatedForm>
    </Modal>
  );
}
