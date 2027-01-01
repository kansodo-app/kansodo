import { useState } from 'react';
import type { Preferences, Reminder, Task, TaskUpdate } from '../../shared/contracts';
import { dueLabel, effectiveDeadline } from '../../shared/dates';
import Modal from '../../shared/ui/Modal';
import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useModalAction } from '../../shared/useActionFeedback';
import PriorityField from './PriorityField';
import DueFields from './DueFields';
import { ReminderFields, useReminderSchedule } from './ReminderFields';

const fieldLabels = { date: 'due date', reminder: 'reminder', priority: 'priority' };
export type QuickEdit = { task: Task; field: keyof typeof fieldLabels };

export default function QuickTaskEditor({
  task,
  field,
  preferences,
  today,
  onClose,
  onSave,
}: QuickEdit & {
  preferences: Preferences;
  today: string;
  onClose: () => void;
  onSave: (changes: TaskUpdate) => Promise<void>;
}) {
  const editingDate = field === 'date';
  const editingPriority = field === 'priority';
  const [priority, setPriority] = useState(task.priority);
  const recurring = !!task.recurrence && !task.completed;
  const [due, setDue] = useState(task.due_date ?? '');
  const [dueTime, setDueTime] = useState(task.due_time ?? null);
  const [choice, setChoice] = useState<Reminder>();
  const selected = choice === undefined ? (task.reminder ?? null) : choice;
  const { fields, canSave, changedReminder } = useReminderSchedule(
    task,
    due,
    dueTime,
    selected,
    preferences,
  );
  const { busy, modalProps, submitAction } = useModalAction(
    onClose,
    `We couldn't update this ${fieldLabels[field]}.`,
  );

  const changes: TaskUpdate = {};
  if (editingPriority) {
    if (priority !== task.priority) changes.priority = priority;
  } else {
    if ((due || null) !== task.due_date) changes.due_date = due || null;
    if (dueTime !== (task.due_time ?? null)) changes.due_time = dueTime;
    if (changedReminder) changes.reminder = fields.value;
  }
  const unchanged = !Object.keys(changes).length;
  if (recurring) changes.scope = 'one';

  // A valid reminder follows the deadline automatically. Only ask for a choice if needed.
  const showReminder =
    field === 'reminder' ||
    fields.incompatible ||
    fields.passed ||
    fields.deliveryError ||
    choice !== undefined;
  let description = recurring ? 'This occurrence only' : '';
  if (field === 'reminder') {
    const effective = effectiveDeadline(due, dueTime, preferences);
    const day = dueLabel(effective?.date ?? due, preferences, today);
    const date = day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : day;
    const time = effective ? ' at ' + effective.label : '';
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
