import { TaskTags } from '../tags/Tags';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlarmClock,
  Bell,
  BellOff,
  CalendarDays,
  Pause,
  Clock,
  Flag,
  Repeat2,
  Check,
  ClockAlert,
  Copy,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { Preferences, Task } from '../../shared/contracts';
import { repeatLabel } from './RepeatFields';
import type { QuickEdit } from './QuickTaskEditor';
import SchedulePreview from './SchedulePreview';
import {
  displayTimezone,
  todayInTimezone,
  addDays,
  dueLabel,
  formatDate,
  effectiveDeadline,
} from '../../shared/dates';

function DescriptionPreview({ task }: { task: Task }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const text = ref.current;
    if (!text || expanded) return;
    const measure = () =>
      setClipped(text.scrollWidth > text.clientWidth || task.description.includes('\n'));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [task.description, expanded]);

  return (
    <>
      <p ref={ref} className={expanded ? 'description-expanded' : undefined}>
        {task.description}
      </p>
      {(clipped || expanded) && (
        <button
          className="description-toggle"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Show less' : 'Show more'} of the description for ${task.title}`}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

export interface TaskRowControls {
  preferences: Preferences;
  today: string;
  onToggle: (task: Task) => void;
  onEdit: (task: Task) => void;
  onDuplicate: (task: Task) => void;
  quickEdit: QuickEdit | null;
  onQuickEdit: (edit: QuickEdit) => void;
  onClearReminder: (task: Task) => void;
  onDelete: (task: Task) => void;
}

export default function TaskRow({
  task,
  preferences,
  today,
  pending,
  completing,
  onToggle,
  onEdit,
  onDuplicate,
  quickEdit,
  onQuickEdit,
  onClearReminder,
  onDelete,
}: TaskRowControls & { task: Task; pending: boolean; completing: boolean }) {
  const [preview, setPreview] = useState(false);
  const snoozed = preferences.email_reminders && task.snoozed_until;
  const at = snoozed || task.reminder_at;
  const reminderTime = useMemo(
    () => at && reminderLabel(at, task.due_date, preferences),
    [at, task.due_date, preferences],
  );
  const ReminderIcon = preferences.email_reminders ? Bell : BellOff;
  const delivery = preferences.email_reminders ? 'Email reminder' : 'Email reminders disabled';
  const reminderButton = useRef<HTMLButtonElement>(null);
  const [clearedSlot, setClearedSlot] = useState<{
    width: number;
    height: number;
    due: string | null;
  } | null>(null);
  const keepSlot =
    !task.reminder_at && !task.completed && !task.paused && clearedSlot?.due === task.due_date;
  const rule = task.completed ? null : task.recurrence;
  const recurrenceLabel = task.recurrence && repeatLabel(task.recurrence);
  const priorityBadge = (
    <span className={`badge priority-badge ${task.priority}`}>
      <span />
      {task.priority}
    </span>
  );
  const repeatBadge = task.recurrence && (
    <span className="badge repeat-label">
      <Repeat2 size={14} aria-hidden="true" />
      {recurrenceLabel}
    </span>
  );
  const final = task.final_occurrence;
  const EndingIcon = final ? Flag : Clock;
  let ending = '';
  if (final) ending = 'Final occurrence';
  else if (rule?.remaining && rule.remaining <= 3) ending = rule.remaining + ' left';
  else if (rule?.until && rule.until <= addDays(today, 7))
    ending = 'Ends ' + formatDate(rule.until, preferences.date_format);
  const canPreview =
    rule && !task.paused && task.due_date && task.scheduled_date && task.anchor_day;
  const editing = quickEdit?.task.id === task.id ? quickEdit.field : null;
  const effective = useMemo(
    () => effectiveDeadline(task.due_date, task.due_time, preferences),
    [task.due_date, task.due_time, preferences],
  );
  const date = task.paused ? task.resume_on : (effective?.date ?? task.due_date);
  let dateLabel = task.paused ? 'Paused' : 'No date';
  if (date) dateLabel = (task.paused ? 'Resumes ' : '') + dueLabel(date, preferences, today);
  const deadline = effective
    ? [dateLabel, effective.label, effective.adjustment].filter(Boolean).join(' ')
    : dateLabel;
  const overdue = task.overdue;

  return (
    <li
      className={`task-row ${completing ? 'task-completed completing' : task.completed ? 'task-completed' : ''}`}
    >
      {task.paused ? (
        <button
          className="icon-button task-pause"
          aria-label={`Manage paused task ${task.title}`}
          disabled={pending}
          onClick={() => onEdit(task)}
        >
          <Pause size={16} aria-hidden="true" />
        </button>
      ) : (
        <button
          className="task-checkbox"
          role="checkbox"
          aria-checked={task.completed || completing}
          aria-label={`Mark ${task.title} as ${task.completed ? 'active' : 'completed'}`}
          disabled={pending}
          onClick={() => onToggle(task)}
        >
          <Check size={14} strokeWidth={2.5} aria-hidden="true" />
        </button>
      )}
      <div className="task-text">
        <div className="task-title-line">
          <button className="task-title" onClick={() => onEdit(task)} disabled={pending}>
            {task.title}
          </button>
          {canPreview ? (
            <button
              className="task-badge-button"
              type="button"
              aria-label={`View schedule for ${task.title}, ${recurrenceLabel}`}
              title="View schedule"
              disabled={pending}
              onClick={() => setPreview(true)}
            >
              {repeatBadge}
            </button>
          ) : (
            repeatBadge
          )}
          {ending && (
            <span className={`badge repeat-label ending-badge${final ? ' final' : ''}`}>
              <EndingIcon size={13} aria-hidden="true" />
              {ending}
            </span>
          )}
        </div>
        {preview && rule && task.due_date && task.scheduled_date && task.anchor_day && (
          <SchedulePreview
            title={task.title}
            rule={rule}
            due={task.due_date}
            dueTime={task.due_time}
            seriesTime={task.series_time}
            scheduled={task.scheduled_date}
            anchor={task.anchor_day}
            preferences={preferences}
            onClose={() => setPreview(false)}
            onEdit={() => {
              setPreview(false);
              onEdit(task);
            }}
          />
        )}
        {preferences.show_description_preview && task.description && (
          <DescriptionPreview task={task} />
        )}
        {preferences.show_tags && !!task.tag_ids?.length && <TaskTags ids={task.tag_ids} />}
      </div>
      <div className="task-meta">
        {task.paused ? (
          <span className="task-priority">{priorityBadge}</span>
        ) : (
          <button
            type="button"
            className="task-badge-button quick-trigger task-priority"
            title="Priority"
            aria-label={`Edit priority for ${task.title}`}
            aria-description={task.priority}
            aria-haspopup="dialog"
            aria-expanded={editing === 'priority'}
            disabled={pending}
            onClick={() => onQuickEdit({ task, field: 'priority' })}
          >
            {priorityBadge}
          </button>
        )}
        <div className="task-schedule">
          {keepSlot && (
            <span
              aria-hidden="true"
              style={{ width: clearedSlot.width, height: clearedSlot.height }}
            />
          )}
          {task.reminder_at && (
            <button
              ref={reminderButton}
              type="button"
              className="task-badge-button quick-trigger"
              aria-label={`Edit reminder for ${task.title}`}
              aria-description={`${snoozed ? 'Snoozed to' : delivery} ${reminderTime}`}
              aria-haspopup="dialog"
              aria-expanded={editing === 'reminder'}
              disabled={pending}
              onClick={() => onQuickEdit({ task, field: 'reminder' })}
            >
              {snoozed ? (
                <span className="reminder-badge snoozed" title="Snoozed email reminder">
                  <AlarmClock size={14} aria-hidden="true" />
                  Snoozed to {reminderTime}
                </span>
              ) : (
                <span className="reminder-badge" title={delivery}>
                  <ReminderIcon size={14} role="img" aria-label={delivery} />
                  {reminderTime}
                </span>
              )}
            </button>
          )}
          {task.paused ? (
            <span className="due-date">
              {task.resume_on && <CalendarDays size={13} aria-hidden="true" />}
              {dateLabel}
            </span>
          ) : (
            <button
              type="button"
              title={effective?.adjustment ?? 'Due date'}
              className={`due-date quick-trigger${overdue ? ' overdue' : ''}`}
              aria-label={`Edit due date for ${task.title}`}
              aria-description={overdue ? 'Overdue, ' + deadline : deadline}
              aria-haspopup="dialog"
              aria-expanded={editing === 'date'}
              disabled={pending}
              onClick={() => onQuickEdit({ task, field: 'date' })}
            >
              {overdue ? (
                <ClockAlert size={15} aria-hidden="true" />
              ) : (
                <CalendarDays size={13} aria-hidden="true" />
              )}
              <span>
                {dateLabel}
                {effective && (
                  <>
                    {' '}
                    <time dateTime={effective.time}>{effective.label}</time>
                  </>
                )}
              </span>
            </button>
          )}
        </div>
      </div>
      <div
        className="task-actions"
        data-reminder-slot={!!task.reminder_at || keepSlot || undefined}
      >
        {task.reminder_at && (
          <button
            type="button"
            className="icon-button clear-reminder"
            title="Clear email reminder"
            aria-label={`Clear email reminder for ${task.title}`}
            disabled={pending}
            onClick={() => {
              // Preserve the row geometry without keeping either control interactive.
              const { width, height } = reminderButton.current!.getBoundingClientRect();
              setClearedSlot({ width, height, due: task.due_date });
              onClearReminder(task);
            }}
          >
            <BellOff size={15} aria-hidden="true" />
          </button>
        )}
        <button
          className="icon-button"
          title="Edit task"
          aria-label={`Edit ${task.title}`}
          disabled={pending}
          onClick={() => onEdit(task)}
        >
          <Pencil size={15} />
        </button>
        <button
          className="icon-button"
          aria-label={`Duplicate ${task.title}`}
          title="Duplicate task"
          disabled={pending}
          onClick={() => onDuplicate(task)}
        >
          <Copy size={15} aria-hidden="true" />
        </button>
        <button
          className="icon-button delete-button"
          title="Delete task"
          aria-label={`Delete ${task.title}`}
          disabled={pending}
          onClick={() => onDelete(task)}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </li>
  );
}

function reminderLabel(at: string, due: string | null, preferences: Preferences) {
  const date = new Date(at);
  const day = todayInTimezone(preferences.timezone, date);
  const time = date.toLocaleTimeString('en-US', {
    timeZone: displayTimezone(preferences.timezone),
    hour: preferences.time_format === '12h' ? 'numeric' : '2-digit',
    minute: '2-digit',
    hourCycle: preferences.time_format === '12h' ? 'h12' : 'h23',
  });
  return day === due ? time : formatDate(day, preferences.date_format) + ' ' + time;
}
