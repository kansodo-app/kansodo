import { ReminderFields, useReminderSchedule } from './ReminderFields';
import FieldSelect from '../../shared/ui/FieldSelect';
import { sameSelection } from '../../shared/sameSelection';
import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useState } from 'react';
import PriorityField from './PriorityField';
import type {
  Preferences,
  Priority,
  Recurrence,
  Reminder,
  Todo,
  TodoInput,
  Workspace,
} from '../../shared/contracts';
import { TagPicker } from '../tags/TagPicker';
import SchedulePreview from './SchedulePreview';
import RepeatFields, { repeatLabel } from './RepeatFields';
import { addDays, formatDate, todayInTimezone, weekdayIndex } from '../../shared/dates';
import Modal from '../../shared/ui/Modal';
import DatePicker from '../../shared/ui/DatePicker';
import DueFields from './DueFields';
import { ValidatedInput, WorkspaceSelect } from '../../shared/ui/fieldValidation';
import { useModalAction } from '../../shared/useActionFeedback';

// Presets can omit optional defaults that are present on a saved schedule.
function sameRule(a: Recurrence | null, b: Recurrence | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.frequency === b.frequency &&
    a.interval === b.interval &&
    a.mode === b.mode &&
    (a.overdue ?? 'skip') === (b.overdue ?? 'skip') &&
    !!a.use_working_days === !!b.use_working_days &&
    a.weekdays.join() === b.weekdays.join() &&
    (a.months ?? []).join() === (b.months ?? []).join() &&
    (a.month_days ?? []).join() === (b.month_days ?? []).join() &&
    (a.days_before_end ?? null) === (b.days_before_end ?? null) &&
    a.last_day === b.last_day &&
    a.monthly_weekday?.position === b.monthly_weekday?.position &&
    a.monthly_weekday?.weekday === b.monthly_weekday?.weekday &&
    a.monthly_weekday?.working_days?.join() === b.monthly_weekday?.working_days?.join() &&
    a.until === b.until &&
    a.remaining === b.remaining
  );
}

export default function TaskEditor({
  todo,
  preferences,
  workspaces,
  workspaceId,
  onClose,
  onSave,
  onSkip,
  onPause,
  onResume,
}: {
  todo: Todo | null;
  preferences: Preferences;
  workspaces: Workspace[];
  workspaceId: string;
  onClose: () => void;
  onPause: (todo: Todo, date: string | null) => Promise<void>;
  onResume: (todo: Todo) => Promise<void>;
  onSkip: (todo: Todo) => Promise<void>;
  onSave: (data: TodoInput & { workspace_id: string }) => Promise<void>;
}) {
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState(todo?.workspace_id || workspaceId);
  const [tagIds, setTagIds] = useState(todo?.tag_ids ?? []);
  const changedTags = !sameSelection(tagIds, todo?.tag_ids ?? []);
  const [title, setTitle] = useState(todo?.title || '');
  const [description, setDescription] = useState(todo?.description || '');
  const [priority, setPriority] = useState<Priority>(
    todo?.priority || preferences.default_priority,
  );
  const [due, setDue] = useState(todo?.due_date || '');
  const [autoDue, setAutoDue] = useState(false);
  const [dueTime, setDueTime] = useState(todo?.due_time ?? null);
  const [rule, setRule] = useState<Recurrence | null>(todo?.recurrence ?? null);
  const [scope, setScope] = useState<'one' | 'future'>('one');
  const [preview, setPreview] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [timed, setTimed] = useState(false);
  const [resumeDate, setResumeDate] = useState('');
  const existing = !!todo?.recurrence && !todo.completed;
  const changedRule = !sameRule(rule, todo?.recurrence ?? null);
  const keepSchedule =
    existing &&
    ((!changedRule && scope === 'one') ||
      (due === todo.due_date && rule?.frequency === todo.recurrence?.frequency));
  const changedTime = dueTime !== (todo?.due_time ?? null);
  const [choice, setChoice] = useState<Reminder | undefined>(
    todo ? (todo.reminder ?? null) : undefined,
  );
  const selected =
    choice === undefined
      ? dueTime
        ? preferences.default_timed_reminder
        : preferences.default_all_day_reminder
      : choice;
  const { fields, canSave, changedReminder } = useReminderSchedule(
    todo,
    due,
    dueTime,
    selected,
    preferences,
  );
  const { value: reminder, incompatible } = fields;
  // A muted occurrence can still have a reminder on later dates. Explicitly
  // clear that policy when changing the series between timed and all-day.
  const changesSeriesTiming =
    existing &&
    !!rule &&
    changedTime &&
    (changedRule || scope === 'future') &&
    !!dueTime !== !!todo.series_time;
  const changedDescription = description.trim() !== todo?.description.trim();
  const unedited =
    !!todo &&
    !changedRule &&
    !changedReminder &&
    !changedTags &&
    (due || null) === todo.due_date &&
    !changedTime &&
    title.trim() === todo.title.trim() &&
    !changedDescription &&
    priority === todo.priority &&
    selectedWorkspaceId === todo.workspace_id;
  const scheduled = keepSchedule ? todo.scheduled_date! : due;
  const anchor = keepSchedule ? todo.anchor_day! : Number(due.slice(-2));
  const { busy, modalProps, resetFeedback, submitAction } = useModalAction(
    onClose,
    'We couldn’t save your task.',
  );

  const draft = {
    workspace_id: selectedWorkspaceId,
    title,
    description,
    priority,
    ...(changedTags && { tag_ids: tagIds }),
    due_date: due || null,
    ...(changedTime && { due_time: dueTime }),
    // Omitting None on create would let a different server default take effect.
    ...((changedReminder || changesSeriesTiming || (!todo && due)) && { reminder }),
  };

  function changeRecurrence(next: Recurrence | null) {
    const needsDate = !rule && !due;
    const weekdaysChanged = autoDue && next?.weekdays !== rule?.weekdays;
    if (next && (needsDate || weekdaysChanged)) {
      let first = todayInTimezone(preferences.timezone);
      while (next.weekdays.length && !next.weekdays.includes(weekdayIndex(first, 1))) {
        first = addDays(first, 1);
      }
      setAutoDue(true);
      setDue(first);
    }
    setRule(next);
  }

  function submit() {
    if (unedited || !canSave()) return;
    return submitAction(() =>
      onSave({
        ...draft,
        title: title.trim(),
        description: todo && !changedDescription ? todo.description : description.trim(),
        ...(changedRule && { recurrence: rule }),
        ...(existing && { scope: changedRule ? 'future' : scope }),
      }),
    );
  }

  function stopRepeating() {
    return submitAction(() => onSave({ ...draft, recurrence: null }));
  }

  if (todo && rule && (pausing || todo.paused)) {
    const tomorrow = addDays(todayInTimezone(preferences.timezone), 1);
    return (
      <Modal
        title={todo.paused ? 'Paused series' : 'Pause series'}
        description={todo.title}
        {...modalProps}
      >
        <ValidatedForm
          onSubmit={() => {
            void submitAction(() =>
              todo.paused ? onResume(todo) : onPause(todo, timed ? resumeDate : null),
            );
          }}
        >
          <fieldset className="editor-fields" disabled={busy}>
            <div className="repeat-panel repeat-settings">
              <div className="repeat-preview">
                <strong>{repeatLabel(rule)}</strong>
                {todo.paused
                  ? todo.resume_on
                    ? 'Resumes on ' + formatDate(todo.resume_on, preferences.date_format)
                    : 'Paused until you resume.'
                  : 'You can find this series in My tasks while it’s paused.'}
              </div>
              {!todo.paused && (
                <>
                  <label>
                    Resume
                    <FieldSelect
                      aria-label="Resume"
                      value={timed ? 'date' : 'manual'}
                      onChange={(e) => setTimed(e.target.value === 'date')}
                    >
                      <option value="manual">When I resume it</option>
                      <option value="date">On a date</option>
                    </FieldSelect>
                  </label>
                  {timed && (
                    <DatePicker
                      required
                      label="Resume date"
                      value={resumeDate}
                      onChange={setResumeDate}
                      min={tomorrow}
                      max={rule.until || undefined}
                      preferences={preferences}
                    />
                  )}
                </>
              )}
              <small className="pause-description">
                {rule.mode === 'fixed'
                  ? 'The schedule picks up on the next matching date, including the day you resume.'
                  : 'An overdue task becomes due on the day you resume.'}{' '}
                Pausing preserves your remaining occurrences.
              </small>
            </div>
            {todo.paused && (
              <button
                type="button"
                className="button secondary"
                onClick={() => void stopRepeating()}
              >
                Stop repeating and keep task
              </button>
            )}
          </fieldset>
          <div className="modal-actions">
            <button
              className="button secondary"
              type="button"
              disabled={busy}
              onClick={
                todo.paused
                  ? onClose
                  : () => {
                      resetFeedback();
                      setPausing(false);
                    }
              }
            >
              Cancel
            </button>
            <SubmitButton className="button primary" disabled={busy}>
              {todo.paused ? 'Resume now' : 'Confirm pause'}
            </SubmitButton>
          </div>
        </ValidatedForm>
      </Modal>
    );
  }

  return (
    <Modal title={todo ? 'Edit task' : 'Create task'} {...modalProps}>
      <ValidatedForm onSubmit={submit} className="modal-editor-form task-editor">
        <fieldset disabled={busy} className="editor-fields">
          <WorkspaceSelect
            label="Workspace"
            missing="Choose a workspace for this task."
            workspaces={workspaces}
            value={selectedWorkspaceId}
            onChange={setSelectedWorkspaceId}
          />
          <ValidatedInput
            label="Task name"
            data-autofocus={todo ? undefined : true}
            missing="Enter a task name."
            pattern=".*\S.*"
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="What would you like to do?"
          />
          <label>
            <span className="field-label">Description</span>
            <textarea
              maxLength={5000}
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="A little more detail"
            />
          </label>
          <DueFields
            due={due}
            dueTime={dueTime}
            recurring={!!rule && !todo?.completed}
            preferences={preferences}
            onDate={(value) => {
              setAutoDue(false);
              setDue(value);
            }}
            onTime={setDueTime}
          />
          {due && <ReminderFields {...fields} onChange={setChoice} />}
          <PriorityField value={priority} onChange={setPriority} />
          <TagPicker ids={tagIds} onChange={setTagIds} create />
          {!todo?.completed && (
            <RepeatFields
              rule={rule}
              existing={existing}
              onPreview={() => setPreview(true)}
              date={due && scheduled}
              anchor={anchor}
              preferences={preferences}
              onChange={changeRecurrence}
            >
              {existing && !changedRule && (
                <label>
                  Apply changes to
                  <FieldSelect
                    value={scope}
                    onChange={(e) => setScope(e.target.value as 'one' | 'future')}
                  >
                    <option value="one">Only this occurrence</option>
                    <option value="future">This and future occurrences</option>
                  </FieldSelect>
                </label>
              )}
              {existing && changedRule && (
                <small>Changes apply to this and future occurrences.</small>
              )}
              {existing && unedited && (
                <div className="form-row series-actions">
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() => {
                      resetFeedback();
                      setPausing(true);
                    }}
                  >
                    Pause series
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => void submitAction(() => onSkip(todo))}
                  >
                    Skip occurrence
                  </button>
                </div>
              )}
            </RepeatFields>
          )}
          {existing && !rule && (
            <small>This task will stay active. No more occurrences will be created.</small>
          )}
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <SubmitButton
            className={unedited ? 'button secondary' : 'button primary'}
            disabled={busy || unedited || incompatible}
          >
            {busy ? 'Saving…' : todo ? 'Save changes' : 'Add task'}
          </SubmitButton>
        </div>
      </ValidatedForm>
      {preview && rule && due && scheduled && (
        <SchedulePreview
          title={title}
          rule={rule}
          due={due}
          dueTime={dueTime}
          seriesTime={
            !existing || (changedTime && (changedRule || scope === 'future'))
              ? dueTime
              : todo.series_time
          }
          scheduled={scheduled}
          anchor={anchor}
          preferences={preferences}
          onClose={() => setPreview(false)}
          onEdit={() => setPreview(false)}
        />
      )}
    </Modal>
  );
}
