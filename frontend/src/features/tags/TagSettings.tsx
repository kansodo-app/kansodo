import { inputText } from '../../shared/text';
import { useState, useCallback, useEffect } from 'react';
import { Pencil, Trash2, Search, ArrowDownAZ, ArrowDownZA } from 'lucide-react';
import { matchingTags, TagBadge, tagQuota, useTags } from './Tags';
import TaskResult, { type EditTaskFromResults, useTaskOpener } from '../tasks/TaskResult';
import TagEditor from './TagEditor';
import { api } from '../../shared/api';
import type { Tag, Preferences } from '../../shared/contracts';
import Modal from '../../shared/ui/Modal';
import { useDialogPage } from '../../shared/ui/Pagination';
import { useModalAction } from '../../shared/useActionFeedback';
import { formatDate, effectiveDeadline } from '../../shared/dates';

function taskCountLabel(count: number) {
  return `${count} ${count === 1 ? 'task' : 'tasks'}`;
}

type Props = {
  onEditTask: EditTaskFromResults;
  preferences: Preferences;
  onNotice: (message: string) => void;
};
export default function TagSettings({ preferences, onNotice, onEditTask }: Props) {
  const { tags, loading, error } = useTags();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('name');
  const [editor, setEditor] = useState<Tag | null>();
  const [deleting, setDeleting] = useState<Tag>();
  const [selected, setSelected] = useState<Tag>();
  const matches = matchingTags(tags, search.trim().toLowerCase()).sort((a, b) => {
    if (sort === 'name-desc') return b.name.localeCompare(a.name);
    if (sort === 'tasks' && a.task_count !== b.task_count) return b.task_count - a.task_count;
    return a.name.localeCompare(b.name);
  });
  return (
    <div className="tag-settings">
      <p className="account-description">Use the same tags across all your workspaces.</p>
      <div className="tag-toolbar">
        <button
          type="button"
          className="button primary add-button"
          disabled={tags.length >= tagQuota || loading || error}
          onClick={() => setEditor(null)}
        >
          New tag
        </button>
        <span>
          {tags.length} of {tagQuota} tags
        </span>
        <label className="search-box">
          <Search size={15} />
          <input
            aria-label="Search tags"
            placeholder="Search tags…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label className="select-control">
          {sort === 'name-desc' ? <ArrowDownZA size={16} /> : <ArrowDownAZ size={16} />}
          <select aria-label="Sort tags" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name">Name A–Z</option>
            <option value="name-desc">Name Z–A</option>
            <option value="tasks">Most tasks</option>
          </select>
        </label>
      </div>
      {error ? (
        <p className="account-description" role="alert">
          We couldn't load tags.
        </p>
      ) : matches.length ? (
        <table aria-label="Tags">
          <thead>
            <tr>
              <th aria-label="Tag" />
              <th aria-label="Tasks" />
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {matches.map((tag) => (
              <tr key={tag.id}>
                <td>
                  <TagBadge tag={tag} />
                </td>
                <td>
                  <button
                    type="button"
                    className="tag-count"
                    aria-label={`View ${taskCountLabel(tag.task_count)} tagged ${tag.name}`}
                    onClick={() => setSelected(tag)}
                  >
                    {tag.task_count}
                  </button>
                </td>
                <td>
                  <button
                    className="icon-button"
                    aria-label={'Edit tag ' + tag.name}
                    onClick={() => setEditor(tag)}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    className="icon-button delete-button"
                    aria-label={'Delete tag ' + tag.name}
                    onClick={() => setDeleting(tag)}
                  >
                    <Trash2 size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : loading || search.trim() ? (
        <p className="account-description" role="status">
          {loading ? 'Loading tags…' : 'No tags yet.'}
        </p>
      ) : (
        <p className="account-description account-empty" role="status">
          No tags yet.
        </p>
      )}
      {editor !== undefined && (
        <TagEditor
          tag={editor ?? undefined}
          onClose={() => setEditor(undefined)}
          onSave={() => {
            setSearch('');
            onNotice(editor ? 'Tag updated.' : 'Tag created.');
          }}
        />
      )}
      {deleting && (
        <DeleteTag tag={deleting} onNotice={onNotice} onClose={() => setDeleting(undefined)} />
      )}
      {selected && (
        <TagTasks
          onEditTask={onEditTask}
          tag={selected}
          preferences={preferences}
          onClose={() => setSelected(undefined)}
        />
      )}
    </div>
  );
}
type DialogProps = { tag: Tag; onClose: () => void };
function DeleteTag({ tag, onNotice, onClose }: DialogProps & Pick<Props, 'onNotice'>) {
  const { removed } = useTags();
  const { busy, error, submitAction } = useModalAction(onClose, "We couldn't delete this tag.");
  return (
    <Modal
      title="Delete tag?"
      error={error}
      busy={busy}
      onClose={onClose}
      description={
        <>
          This removes <strong>{tag.name}</strong> from all tasks and recurring schedules. Your
          tasks will be kept.
        </>
      }
    >
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          className="button danger"
          disabled={busy}
          onClick={() =>
            submitAction(async () => {
              await api.deleteTag(tag.id);
              removed(tag.id);
              onNotice('Tag deleted.');
            })
          }
        >
          Delete tag
        </button>
      </div>
    </Modal>
  );
}

function TagTasks({
  tag,
  preferences,
  onClose,
  onEditTask,
}: DialogProps & Pick<Props, 'preferences' | 'onEditTask'>) {
  const opener = useTaskOpener((task) => onEditTask(task, onClose));
  const [query, setQuery] = useState('');
  const term = query.trim();
  const [settled, setSettled] = useState('');
  useEffect(() => {
    if (!term) {
      setSettled('');
      return;
    }
    const timer = window.setTimeout(() => setSettled(term), 250);
    return () => window.clearTimeout(timer);
  }, [term]);
  return (
    <Modal
      closeFooter
      title={'Tasks tagged ' + tag.name}
      description={
        <span className="modal-summary">
          <span>All workspaces</span>
          <span>{taskCountLabel(tag.task_count)}</span>
        </span>
      }
      error={opener.error}
      onDismissError={opener.dismiss}
      busy={opener.busy}
      onClose={onClose}
    >
      <label className="search-box">
        <Search size={15} />
        <input
          aria-label="Search tagged tasks"
          disabled={opener.busy}
          placeholder="Search tasks…"
          value={query}
          onChange={(e) => setQuery(inputText(e.target, 200))}
        />
      </label>
      {term && term !== settled ? (
        <p role="status">Loading tasks…</p>
      ) : (
        <TaggedList opener={opener} key={term} query={term} tag={tag} preferences={preferences} />
      )}
    </Modal>
  );
}

function TaggedList({
  opener,
  tag,
  query,
  preferences,
}: {
  tag: Tag;
  opener: ReturnType<typeof useTaskOpener>;
  query: string;
  preferences: Preferences;
}) {
  const load = useCallback(
    (page: number, signal: AbortSignal) => api.taggedTasks(tag.id, page, query, signal),
    [tag.id, query],
  );
  const { data, error, list, pagination } = useDialogPage(
    load,
    "We couldn't load tasks for this tag.",
  );
  return (
    <div ref={list} className="editor-fields modal-results">
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p role="status">Loading tasks…</p>
      ) : !data.total ? (
        <p className="field-label">{query ? 'No matching tasks.' : 'No tasks use this tag yet.'}</p>
      ) : (
        data.items.map((task) => {
          const effective = effectiveDeadline(task.due_date, task.due_time, preferences);
          return (
            <TaskResult key={task.id} id={task.id} opener={opener}>
              <strong>{task.title}</strong>
              {task.description && <small>{task.description}</small>}
              <small>
                {task.workspace} ·{' '}
                {task.completed ? 'Completed' : task.paused ? 'Paused' : 'Active'} ·{' '}
                {task.due_date
                  ? formatDate(effective?.date ?? task.due_date, preferences.date_format)
                  : 'No due date'}
                {effective && ' · ' + effective.label}
              </small>
            </TaskResult>
          );
        })
      )}
      {pagination}
    </div>
  );
}
