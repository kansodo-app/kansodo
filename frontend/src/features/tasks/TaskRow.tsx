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
import type { Preferences, Todo } from '../../shared/contracts';
import { repeatLabel } from './RepeatFields';
import type { QuickEdit } from './QuickTaskEditor';
import SchedulePreview from './SchedulePreview';
import {
  displayTimezone,
  todayInTimezone,
  addDays,
  dueLabel,
  formatDate,
  formatTime,
} from '../../shared/dates';

function DescriptionPreview({ todo }: { todo: Todo }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const text = ref.current;
    if (!text || expanded) return;
    const measure = () =>
      setClipped(text.scrollWidth > text.clientWidth || todo.description.includes('\n'));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [todo.description, expanded]);

  return (
    <>
      <p ref={ref} className={expanded ? 'description-expanded' : undefined}>
        {todo.description}
      </p>
      {(clipped || expanded) && (
        <button
          className="description-toggle"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Show less' : 'Show more'} of the description for ${todo.title}`}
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
  onToggle: (todo: Todo) => void;
  onEdit: (todo: Todo) => void;
  onDuplicate: (todo: Todo) => void;
  quickEdit: QuickEdit | null;
  onQuickEdit: (edit: QuickEdit) => void;
  onClearReminder: (todo: Todo) => void;
  onDelete: (todo: Todo) => void;
}

export default function TaskRow({
  todo,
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
}: TaskRowControls & { todo: Todo; pending: boolean; completing: boolean }) {
  const [preview, setPreview] = useState(false);
  const snoozed = preferences.email_reminders && todo.snoozed_until;
  const at = snoozed || todo.reminder_at;
  const reminderTime = useMemo(
    () => at && reminderLabel(at, todo.due_date, preferences),
    [at, todo.due_date, preferences],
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
    !todo.reminder_at && !todo.completed && !todo.paused && clearedSlot?.due === todo.due_date;
  const rule = todo.completed ? null : todo.recurrence;
  const recurrenceLabel = todo.recurrence && repeatLabel(todo.recurrence);
  const priorityBadge = (
    <span className={`badge priority-badge ${todo.priority}`}>
      <span />
      {todo.priority}
    </span>
  );
  const repeatBadge = todo.recurrence && (
    <span className="badge repeat-label">
      <Repeat2 size={14} aria-hidden="true" />
      {recurrenceLabel}
    </span>
  );
  const final = rule?.remaining === 1 || todo.final_occurrence;
  const EndingIcon = final ? Flag : Clock;
  let ending = '';
  if (final) ending = 'Final occurrence';
  else if (rule?.remaining && rule.remaining <= 3) ending = rule.remaining + ' left';
  else if (rule?.until && rule.until <= addDays(today, 7))
    ending = 'Ends ' + formatDate(rule.until, preferences.date_format);
  const canPreview =
    rule && !todo.paused && todo.due_date && todo.scheduled_date && todo.anchor_day;
  const editing = quickEdit?.todo.id === todo.id ? quickEdit.field : null;
  const date = todo.paused ? todo.resume_on : todo.due_date;
  let dateLabel = todo.paused ? 'Paused' : 'No date';
  if (date) dateLabel = (todo.paused ? 'Resumes ' : '') + dueLabel(date, preferences, today);
  const timeLabel = todo.due_time && formatTime(todo.due_time, preferences.time_format);
  const deadline = timeLabel ? dateLabel + ' ' + timeLabel : dateLabel;
  const overdue =
    !todo.paused && !todo.completed && (todo.overdue || (todo.due_date && todo.due_date < today));

  return (
    <li
      className={`task-row ${completing ? 'task-completed completing' : todo.completed ? 'task-completed' : ''}`}
    >
      {todo.paused ? (
        <button
          className="icon-button task-pause"
          aria-label={`Manage paused task ${todo.title}`}
          disabled={pending}
          onClick={() => onEdit(todo)}
        >
          <Pause size={16} aria-hidden="true" />
        </button>
      ) : (
        <button
          className="task-checkbox"
          role="checkbox"
          aria-checked={todo.completed || completing}
          aria-label={`Mark ${todo.title} as ${todo.completed ? 'active' : 'completed'}`}
          disabled={pending}
          onClick={() => onToggle(todo)}
        >
          <Check size={14} strokeWidth={2.5} aria-hidden="true" />
        </button>
      )}
      <div className="task-text">
        <div className="task-title-line">
          <button className="task-title" onClick={() => onEdit(todo)} disabled={pending}>
            {todo.title}
          </button>
          {canPreview ? (
            <button
              className="task-badge-button"
              type="button"
              aria-label={`View schedule for ${todo.title}, ${recurrenceLabel}`}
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
        {preview && rule && todo.due_date && todo.scheduled_date && todo.anchor_day && (
          <SchedulePreview
            title={todo.title}
            rule={rule}
            due={todo.due_date}
            dueTime={todo.due_time}
            seriesTime={todo.series_time}
            scheduled={todo.scheduled_date}
            anchor={todo.anchor_day}
            preferences={preferences}
            onClose={() => setPreview(false)}
            onEdit={() => {
              setPreview(false);
              onEdit(todo);
            }}
          />
        )}
        {preferences.show_description_preview && todo.description && (
          <DescriptionPreview todo={todo} />
        )}
        {preferences.show_tags && !!todo.tag_ids?.length && <TaskTags ids={todo.tag_ids} />}
      </div>
      <div className="task-meta">
        {todo.paused ? (
          <span className="task-priority">{priorityBadge}</span>
        ) : (
          <button
            type="button"
            className="task-badge-button quick-trigger task-priority"
            title="Priority"
            aria-label={`Edit priority for ${todo.title}`}
            aria-description={todo.priority}
            aria-haspopup="dialog"
            aria-expanded={editing === 'priority'}
            disabled={pending}
            onClick={() => onQuickEdit({ todo, field: 'priority' })}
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
          {todo.reminder_at && (
            <button
              ref={reminderButton}
              type="button"
              className="task-badge-button quick-trigger"
              aria-label={`Edit reminder for ${todo.title}`}
              aria-description={`${snoozed ? 'Snoozed to' : delivery} ${reminderTime}`}
              aria-haspopup="dialog"
              aria-expanded={editing === 'reminder'}
              disabled={pending}
              onClick={() => onQuickEdit({ todo, field: 'reminder' })}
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
          {todo.paused ? (
            <span className="due-date">
              {todo.resume_on && <CalendarDays size={13} aria-hidden="true" />}
              {dateLabel}
            </span>
          ) : (
            <button
              type="button"
              title="Due date"
              className={`due-date quick-trigger${overdue ? ' overdue' : ''}`}
              aria-label={`Edit due date for ${todo.title}`}
              aria-description={overdue ? 'Overdue, ' + deadline : deadline}
              aria-haspopup="dialog"
              aria-expanded={editing === 'date'}
              disabled={pending}
              onClick={() => onQuickEdit({ todo, field: 'date' })}
            >
              {overdue ? (
                <ClockAlert size={15} aria-hidden="true" />
              ) : (
                <CalendarDays size={13} aria-hidden="true" />
              )}
              <span>
                {dateLabel}
                {todo.due_time && (
                  <>
                    {' '}
                    <time dateTime={todo.due_time}>{timeLabel}</time>
                  </>
                )}
              </span>
            </button>
          )}
        </div>
      </div>
      <div
        className="task-actions"
        data-reminder-slot={!!todo.reminder_at || keepSlot || undefined}
      >
        {todo.reminder_at && (
          <button
            type="button"
            className="icon-button clear-reminder"
            title="Clear email reminder"
            aria-label={`Clear email reminder for ${todo.title}`}
            disabled={pending}
            onClick={() => {
              // Preserve the row geometry without keeping either control interactive.
              const { width, height } = reminderButton.current!.getBoundingClientRect();
              setClearedSlot({ width, height, due: todo.due_date });
              onClearReminder(todo);
            }}
          >
            <BellOff size={15} aria-hidden="true" />
          </button>
        )}
        <button
          className="icon-button"
          title="Edit task"
          aria-label={`Edit ${todo.title}`}
          disabled={pending}
          onClick={() => onEdit(todo)}
        >
          <Pencil size={15} />
        </button>
        <button
          className="icon-button"
          aria-label={`Duplicate ${todo.title}`}
          title="Duplicate task"
          disabled={pending}
          onClick={() => onDuplicate(todo)}
        >
          <Copy size={15} aria-hidden="true" />
        </button>
        <button
          className="icon-button delete-button"
          title="Delete task"
          aria-label={`Delete ${todo.title}`}
          disabled={pending}
          onClick={() => onDelete(todo)}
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
