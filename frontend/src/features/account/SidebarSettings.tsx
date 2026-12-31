import { GripVertical } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { Preferences, SidebarPreferences, SidebarView } from '../../shared/contracts';
import { orderedSidebarViews, sidebarViews } from '../../shared/sidebarViews';

function toggleHidden<T extends string>(hidden: T[], view: T) {
  return hidden.includes(view) ? hidden.filter((item) => item !== view) : [...hidden, view];
}

function move(order: SidebarView[], from: number, to: number) {
  const next = [...order];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

type Drag = {
  pointer: number;
  from: number;
  to: number;
  startY: number;
  offset: number;
  height: number;
  centers: number[];
  edges: number[];
};

export default function SidebarSettings({
  preferences,
  busy,
  editPreferences,
  onPreview,
}: {
  preferences: Preferences;
  busy: boolean;
  editPreferences: (changes: Partial<Preferences>) => void;
  onPreview?: (preview: SidebarPreferences | undefined) => void;
}) {
  const { hidden_sidebar_views: hiddenViews, hidden_task_counts: hiddenCounts } = preferences;
  const visibleTasks = sidebarViews.filter(
    ({ view }) => view !== 'analytics' && !hiddenViews.includes(view),
  );

  const order = preferences.sidebar_order;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const focusAfterMove = useRef<HTMLButtonElement | null>(null);
  const from = drag?.from;
  const to = drag?.to;

  useLayoutEffect(() => {
    onPreview?.({
      sidebar_order: from == null || to == null ? order : move(order, from, to),
      hidden_sidebar_views: hiddenViews,
      hidden_task_counts: hiddenCounts,
    });
    return () => onPreview?.(undefined);
  }, [order, from, to, hiddenViews, hiddenCounts, onPreview]);

  useLayoutEffect(() => {
    focusAfterMove.current?.focus({ preventScroll: true });
    focusAfterMove.current = null;
  }, [order]);

  useEffect(() => {
    if (from == null) return;
    function cancel() {
      setDrag(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') cancel();
    }
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
    };
  }, [from]);

  function commit(start: number, end: number, handle: HTMLButtonElement) {
    if (start === end || end < 0 || end >= order.length) return;
    focusAfterMove.current = handle;
    const { label } = orderedSidebarViews(order)[start];
    setAnnouncement(`${label} moved to position ${end + 1} of ${order.length}.`);
    editPreferences({ sidebar_order: move(order, start, end) });
  }

  function begin(event: PointerEvent<HTMLButtonElement>, index: number) {
    if (!event.isPrimary || event.button !== 0 || drag || busy) return;
    const handle = event.currentTarget;
    const rows = Array.from(handle.closest('tbody')!.rows);
    const bounds = rows.map((row) => row.getBoundingClientRect());
    const fieldTop = handle.closest('fieldset')!.getBoundingClientRect().top;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    setDrag({
      pointer: event.pointerId,
      from: index,
      to: index,
      height: bounds[index].height,
      edges: bounds.map(({ top, bottom }, i) => (i > index ? bottom : top) - fieldTop),
      centers: bounds.map(({ top, height }) => top + height / 2),
      startY: event.clientY,
      offset: 0,
    });
  }

  function slide(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { centers, from } = drag;
    const y = centers[from] + event.clientY - drag.startY;
    const center = Math.max(centers[0], Math.min(y, centers[centers.length - 1]));
    const to = centers.reduce(
      (best, point, i) => (Math.abs(point - center) < Math.abs(centers[best] - center) ? i : best),
      from,
    );
    setDrag({ ...drag, to, offset: center - centers[from] });
  }

  // Keep the captured handle mounted in place until release. Only the rows
  // between the original slot and the drop position need to make space.
  function shift(index: number) {
    if (!drag) return 0;
    if (index === drag.from) return drag.offset;
    if (index > drag.from && index <= drag.to) return -drag.height;
    if (index < drag.from && index >= drag.to) return drag.height;
    return 0;
  }

  return (
    <fieldset className="preference-section sidebar-settings" disabled={busy}>
      <legend>Sidebar</legend>
      <table className="settings-table" aria-label="Sidebar preferences">
        <thead>
          <tr>
            <th scope="col">View</th>
            <th scope="col">
              Show<span> in sidebar</span>
            </th>
            <th scope="col">
              <span>Task </span>count
            </th>
          </tr>
        </thead>
        <tbody>
          {orderedSidebarViews(order).map(({ view, label, Icon }, index) => {
            const visible = !hiddenViews.includes(view);
            return (
              <tr
                key={view}
                className={drag?.from === index ? 'sidebar-dragging' : undefined}
                style={drag ? { transform: `translateY(${shift(index)}px)` } : undefined}
              >
                <th scope="row">
                  <span>
                    <button
                      type="button"
                      className="sidebar-grip"
                      aria-label={`Reorder ${label}`}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      title="Drag to reorder, or click the handle and use the up and down arrow keys"
                      onPointerDown={(event) => begin(event, index)}
                      onPointerMove={slide}
                      onPointerUp={(event) => {
                        if (!drag || event.pointerId !== drag.pointer) return;
                        setDrag(null);
                        commit(drag.from, drag.to, event.currentTarget);
                      }}
                      onPointerCancel={() => setDrag(null)}
                      onLostPointerCapture={() => setDrag(null)}
                      onKeyDown={(event) => {
                        if (drag || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                        event.preventDefault();
                        commit(
                          index,
                          index + (event.key === 'ArrowUp' ? -1 : 1),
                          event.currentTarget,
                        );
                      }}
                    >
                      <GripVertical size={18} aria-hidden="true" />
                    </button>
                    <Icon size={18} aria-hidden="true" />
                    {label}
                  </span>
                </th>
                <td>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Show ${label} in sidebar`}
                      checked={visible}
                      disabled={visibleTasks.length === 1 && visibleTasks[0].view === view}
                      onChange={() =>
                        editPreferences({
                          hidden_sidebar_views: toggleHidden(hiddenViews, view),
                        })
                      }
                    />
                  </label>
                </td>
                <td>
                  {view === 'analytics' ? (
                    '—'
                  ) : (
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`Show task count for ${label}`}
                        checked={visible && !hiddenCounts.includes(view)}
                        disabled={!visible}
                        onChange={() =>
                          editPreferences({
                            hidden_task_counts: toggleHidden(hiddenCounts, view),
                          })
                        }
                      />
                    </label>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {drag && drag.from !== drag.to && (
        <span className="sidebar-drop-line" style={{ top: drag.edges[drag.to] }} />
      )}
      <span className="sidebar-announcement" aria-live="polite">
        {announcement}
      </span>
      {visibleTasks.length === 1 && <small>Keep at least one task view visible.</small>}
    </fieldset>
  );
}
