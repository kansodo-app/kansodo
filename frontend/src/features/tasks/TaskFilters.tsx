import FieldSelect from '../../shared/ui/FieldSelect';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, SlidersHorizontal, X } from 'lucide-react';
import { prioritiesDescending, priorityLabels, taskTypeLabels } from '../../shared/contracts';
import type { Preferences, Priority, TaskFilters } from '../../shared/contracts';
import { addDays } from '../../shared/dates';
import { SelectOptions } from '../../shared/ui/fieldValidation';
import DatePicker from '../../shared/ui/DatePicker';
import { TagPicker } from '../tags/TagPicker';
import { withTags } from '../tags/Tags';

const fields = {
  due: {
    label: 'Due date',
    any: 'Any date',
    options: {
      today: 'Today',
      tomorrow: 'Tomorrow',
      week: 'Next 7 days',
      month: 'Next 30 days',
      none: 'No due date',
      custom: 'Custom range',
    },
  },
  task_type: {
    label: 'Task type',
    any: 'All tasks',
    options: taskTypeLabels,
  },
  series_status: {
    label: 'Series status',
    any: 'Any status',
    options: {
      active: 'Active',
      paused: 'Paused',
      ending: 'Ending soon',
      final: 'Final occurrence',
    },
  },
  frequency: {
    label: 'Frequency',
    any: 'Any frequency',
    options: { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' },
  },
};
type Field = keyof typeof fields;
const keys = Object.keys(fields) as Field[];

function fieldValue(filters: TaskFilters, key: Field) {
  return filters[key] === 'all' ? '' : (filters[key] ?? '');
}

export function countFilters(filters: TaskFilters) {
  const priority = filters.priority?.length ? 1 : 0;
  const tags = filters.tag_ids?.length || filters.tag_match === 'untagged' ? 1 : 0;
  return priority + tags + keys.filter((key) => fieldValue(filters, key)).length;
}

interface Props {
  filters: TaskFilters;
  onChange: (next: TaskFilters) => void;
  count: number;
  total: number;
  preferences: Preferences;
  today: string;
  loading: boolean;
  failed: boolean;
}

export function FilterButton({
  filters,
  onChange,
  count,
  total,
  preferences,
  today,
  loading,
  failed,
}: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<{ from: string; to: string }>();
  const invalid = range && (!range.from || !range.to || range.from > range.to);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = trigger.current!;
    const box = panel.current!;
    // Keep the standard controls visible on shorter screens. The custom date
    // pickers can expand inside the panel without moving it under the pointer.
    let panelHeight = box.offsetHeight;
    function position(event?: Event) {
      // Re-measure after a viewport change switches control sizes or wraps labels.
      if (event?.type === 'resize') {
        box.style.maxHeight = '';
        panelHeight = box.offsetHeight;
      }
      const rect = anchor.getBoundingClientRect();
      const top = Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - panelHeight - 12));
      box.style.top = top + 'px';
      box.style.maxHeight = window.innerHeight - top - 12 + 'px';
      box.style.left =
        Math.max(
          12,
          Math.min(rect.right - box.offsetWidth, window.innerWidth - box.offsetWidth - 12),
        ) + 'px';
    }
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !box.contains(event.target) &&
        !anchor.contains(event.target)
      )
        setOpen(false);
    }
    position();
    box.focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);

  function updateRange(from: string, to: string) {
    setRange({ from, to });
    if (from && to && from <= to)
      onChange({ ...filters, due: 'custom', due_from: from, due_to: to });
  }

  function changeField(key: Field, value: string) {
    if (key === 'due' && value === 'custom') {
      updateRange(today, addDays(today, 6));
      return;
    }
    const next = { ...filters };
    delete next[key];
    if (key === 'due') {
      setRange(undefined);
      delete next.due_from;
      delete next.due_to;
    }
    if (key === 'task_type' && value === 'one_time') {
      delete next.series_status;
      delete next.frequency;
    }
    onChange(value ? { ...next, [key]: value } : next);
  }

  function changePriority(value: Priority, checked: boolean) {
    const { priority, ...rest } = filters;
    const selected = prioritiesDescending.filter((item) =>
      item === value ? checked : priority?.includes(item),
    );
    onChange(selected.length ? { ...filters, priority: selected } : rest);
  }

  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <>
      <button
        ref={trigger}
        className="filter-trigger"
        aria-label="Filters"
        aria-description={
          count ? `${count} active ${count === 1 ? 'filter' : 'filters'}` : undefined
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setRange(
            filters.due_from && filters.due_to
              ? { from: filters.due_from, to: filters.due_to }
              : undefined,
          );
          setOpen(!open);
        }}
      >
        <SlidersHorizontal size={15} /> Filters
        {count > 0 && <b className="badge">{count}</b>} <Chevron size={15} />
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            className="filter-panel"
            role="dialog"
            aria-label="Filters"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
            }}
          >
            <div className="filter-body">
              <div className="filter-heading">
                Filters
                <button className="icon-button" aria-label="Close filters" onClick={close}>
                  <X size={16} />
                </button>
              </div>
              <fieldset>
                <legend>Priority</legend>
                <div className="filter-choices">
                  {prioritiesDescending.map((p) => (
                    <label key={p}>
                      <input
                        type="checkbox"
                        checked={filters.priority?.includes(p) ?? false}
                        onChange={(e) => changePriority(p, e.target.checked)}
                      />
                      {priorityLabels[p]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="editor-fields">
                <TagPicker
                  ids={filters.tag_ids ?? []}
                  onChange={(ids) => onChange(withTags(filters, ids))}
                  untagged={filters.tag_match === 'untagged'}
                  onUntagged={() =>
                    onChange({
                      ...withTags(filters, []),
                      tag_match: filters.tag_match === 'untagged' ? undefined : 'untagged',
                    })
                  }
                />
                {(filters.tag_ids?.length ?? 0) > 1 && (
                  <fieldset className="tag-match">
                    <legend>Match</legend>
                    <div className="filter-choices">
                      {(['any', 'all'] as const).map((match) => (
                        <label key={match}>
                          <input
                            type="radio"
                            name="tag-match"
                            checked={filters.tag_match === match}
                            onChange={() => onChange({ ...filters, tag_match: match })}
                          />
                          {match === 'any' ? 'Any selected tag' : 'All selected tags'}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                {keys.map((key) => {
                  const field = fields[key];
                  const series = key === 'series_status' || key === 'frequency';
                  if (series && filters.task_type === 'one_time') return null;
                  return (
                    <div key={key}>
                      <label>
                        {field.label}
                        <FieldSelect
                          value={fieldValue(filters, key)}
                          onChange={(e) => changeField(key, e.target.value)}
                        >
                          <option value="">{field.any}</option>
                          <SelectOptions labels={field.options} />
                        </FieldSelect>
                      </label>
                      {key === 'due' && range && (
                        <div className="filter-range">
                          <DatePicker
                            label="Start date"
                            required
                            preferences={preferences}
                            value={range.from}
                            onChange={(v) => updateRange(v, range.to)}
                          />
                          <DatePicker
                            label="End date"
                            required
                            preferences={preferences}
                            value={range.to}
                            onChange={(v) => updateRange(range.from, v)}
                          />
                          {invalid && <span role="alert">Choose a valid start and end date.</span>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="filter-footer">
              <button
                className="clear-button"
                onClick={() => {
                  setRange(undefined);
                  onChange({});
                }}
              >
                Clear all
              </button>
              <button className="button primary" disabled={loading || !!invalid} onClick={close}>
                {failed
                  ? 'Close'
                  : loading
                    ? 'Loading…'
                    : `Show ${total} ${total === 1 ? 'task' : 'tasks'}`}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
