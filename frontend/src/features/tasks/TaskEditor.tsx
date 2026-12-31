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
  Task,
  TaskInput,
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
  task,
  preferences,
  workspaces,
  workspaceId,
  onClose,
  onSave,
  onSkip,
  onPause,
  onResume,
}: {
  task: Task | null;
  preferences: Preferences;
  workspaces: Workspace[];
  workspaceId: string;
  onClose: () => void;
  onPause: (task: Task, date: string | null) => Promise<void>;
  onResume: (task: Task) => Promise<void>;
  onSkip: (task: Task) => Promise<void>;
  onSave: (data: TaskInput & { workspace_id: string }) => Promise<void>;
}) {
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState(task?.workspace_id || workspaceId);
  const [tagIds, setTagIds] = useState(task?.tag_ids ?? []);
  const changedTags = !sameSelection(tagIds, task?.tag_ids ?? []);
  const [title, setTitle] = useState(task?.title || '');
  const [description, setDescription] = useState(task?.description || '');
  const [priority, setPriority] = useState<Priority>(
    task?.priority || preferences.default_priority,
  );
  const [due, setDue] = useState(task?.due_date || '');
  const [autoDue, setAutoDue] = useState(false);
  const [dueTime, setDueTime] = useState(task?.due_time ?? null);
  const [rule, setRule] = useState<Recurrence | null>(task?.recurrence ?? null);
  const [scope, setScope] = useState<'one' | 'future'>('one');
  const [preview, setPreview] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [timed, setTimed] = useState(false);
  const [resumeDate, setResumeDate] = useState('');
  const existing = !!task?.recurrence && !task.completed;
  const changedRule = !sameRule(rule, task?.recurrence ?? null);
  const keepSchedule =
    existing &&
    ((!changedRule && scope === 'one') ||
      (due === task.due_date && rule?.frequency === task.recurrence?.frequency));
  const changedTime = dueTime !== (task?.due_time ?? null);
  const [choice, setChoice] = useState<Reminder | undefined>(
    task ? (task.reminder ?? null) : undefined,
  );
  const selected =
    choice === undefined
      ? dueTime
        ? preferences.default_timed_reminder
        : preferences.default_all_day_reminder
      : choice;
  const { fields, canSave, changedReminder } = useReminderSchedule(
    task,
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
    !!dueTime !== !!task.series_time;
  const changedDescription = description.trim() !== task?.description.trim();
  const unedited =
    !!task &&
    !changedRule &&
    !changedReminder &&
    !changedTags &&
    (due || null) === task.due_date &&
    !changedTime &&
    title.trim() === task.title.trim() &&
    !changedDescription &&
    priority === task.priority &&
    selectedWorkspaceId === task.workspace_id;
  const scheduled = keepSchedule ? task.scheduled_date! : due;
  const anchor = keepSchedule ? task.anchor_day! : Number(due.slice(-2));
  const { busy, modalProps, resetFeedback, submitAction } = useModalAction(
    onClose,
    "We couldn't save your task.",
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
    ...((changedReminder || changesSeriesTiming || (!task && due)) && { reminder }),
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
        description: task && !changedDescription ? task.description : description.trim(),
        ...(changedRule && { recurrence: rule }),
        ...(existing && { scope: changedRule ? 'future' : scope }),
      }),
    );
  }

  function stopRepeating() {
    return submitAction(() => onSave({ ...draft, recurrence: null }));
  }

  if (task && rule && (pausing || task.paused)) {
    const tomorrow = addDays(todayInTimezone(preferences.timezone), 1);
    return (
      <Modal
        title={task.paused ? 'Paused series' : 'Pause series'}
        description={task.title}
        {...modalProps}
      >
        <ValidatedForm
          onSubmit={() => {
            void submitAction(() =>
              task.paused ? onResume(task) : onPause(task, timed ? resumeDate : null),
            );
          }}
        >
          <fieldset className="editor-fields" disabled={busy}>
            <div className="repeat-panel repeat-settings">
              <div className="repeat-preview">
                <strong>{repeatLabel(rule)}</strong>
                {task.paused
                  ? task.resume_on
                    ? 'Resumes on ' + formatDate(task.resume_on, preferences.date_format)
                    : 'Paused until you resume.'
                  : "You can find this series in My tasks while it's paused."}
              </div>
              {!task.paused && (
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
            {task.paused && (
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
                task.paused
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
              {task.paused ? 'Resume now' : 'Confirm pause'}
            </SubmitButton>
          </div>
        </ValidatedForm>
      </Modal>
    );
  }

  return (
    <Modal title={task ? 'Edit task' : 'Create task'} {...modalProps}>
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
            data-autofocus={task ? undefined : true}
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
            recurring={!!rule && !task?.completed}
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
          {!task?.completed && (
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
                    onClick={() => void submitAction(() => onSkip(task))}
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
            {busy ? 'Saving…' : task ? 'Save changes' : 'Add task'}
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
              : task.series_time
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
