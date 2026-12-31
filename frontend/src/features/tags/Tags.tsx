import { createContext, useContext, useEffect, useReducer, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { Tag, TaskFilters } from '../../shared/contracts';
import { api } from '../../shared/api';

export const tagQuota = 100;
export const tagNameLimit = 30;
const visibleTagLimit = 2;

export function matchingTags(tags: Tag[], term: string) {
  return tags.filter((tag) => tag.name.toLowerCase().includes(term));
}

export function withTags(filters: TaskFilters, ids: string[]): TaskFilters {
  const { tag_match, tag_ids, ...rest } = filters;
  return ids.length
    ? { ...rest, tag_ids: ids, tag_match: ids.length > 1 && tag_match === 'all' ? 'all' : 'any' }
    : rest;
}

function keepSelectedTags(filters: TaskFilters, keep: (id: string) => boolean) {
  if (!filters.tag_ids) return filters;
  const ids = filters.tag_ids.filter(keep);
  return ids.length === filters.tag_ids.length ? filters : withTags(filters, ids);
}

export function useTagCatalog(
  enabled: boolean,
  accountPage: boolean,
  refresh: number,
  setFilters: Dispatch<SetStateAction<TaskFilters>>,
) {
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [version, retry] = useReducer((value: number) => value + 1, 0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    api
      .tags(controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setError(false);
        setTags(items);
        const available = new Set(items.map((tag) => tag.id));
        setFilters((current) => keepSelectedTags(current, (id) => available.has(id)));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [enabled, accountPage, refresh, version, setFilters]);
  function saved(tag: Tag) {
    setTags((items) =>
      [...items.filter((t) => t.id !== tag.id), tag].sort((a, b) => a.name.localeCompare(b.name)),
    );
    retry();
  }
  function removed(id: string) {
    setTags((items) => items.filter((t) => t.id !== id));
    setFilters((current) => keepSelectedTags(current, (key) => key !== id));
    retry();
  }
  function filter(id: string) {
    setFilters((current) => withTags(current, [id]));
  }
  return { tags, loading, error, retry, saved, removed, filter };
}

export const TagContext = createContext<ReturnType<typeof useTagCatalog> | null>(null);
export function useTags() {
  const catalog = useContext(TagContext);
  if (!catalog) throw new Error('Missing tag catalog');
  return catalog;
}

export function TagBadge({
  tag,
  children,
}: {
  tag: Pick<Tag, 'color' | 'name'>;
  children?: React.ReactNode;
}) {
  return (
    <span className={'badge tag-badge workspace-' + tag.color}>
      <i aria-hidden="true" />
      {tag.name}
      {children}
    </span>
  );
}

export function TaskTags({ ids }: { ids: string[] }) {
  const { tags, filter } = useTags();
  const [expanded, setExpanded] = useState(false);
  const selected = ids
    .map((id) => tags.find((t) => t.id === id))
    .filter((tag) => tag !== undefined);
  if (!selected.length) return null;
  return (
    <div className="task-tags">
      {(expanded ? selected : selected.slice(0, visibleTagLimit)).map((tag) => (
        <button
          key={tag.id}
          type="button"
          className="task-badge-button"
          aria-label={'Filter by ' + tag.name}
          onClick={() => filter(tag.id)}
        >
          <TagBadge tag={tag} />
        </button>
      ))}
      {selected.length > visibleTagLimit && (
        <button
          className="task-badge-button"
          aria-description={expanded ? 'Show fewer tags' : 'Show remaining tags'}
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <span className="badge tag-overflow">
            {expanded ? 'Show less' : '+' + (selected.length - visibleTagLimit)}
          </span>
        </button>
      )}
    </div>
  );
}
