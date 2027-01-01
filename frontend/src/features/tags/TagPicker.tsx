import { inputText } from '../../shared/text';
import { useRef, useState, useEffect, useId, useLayoutEffect } from 'react';
import { ChevronDown, Check, X, Plus } from 'lucide-react';
import { matchingTags, TagBadge, tagNameLimit, tagQuota, useTags } from './Tags';
import TagEditor from './TagEditor';

export function TagPicker({
  ids,
  onChange,
  create = false,
  untagged = false,
  onUntagged,
}: {
  ids: string[];
  onChange: (ids: string[]) => void;
  create?: boolean;
  untagged?: boolean;
  onUntagged?: () => void;
}) {
  const { tags, error, loading, retry } = useTags();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const tabbing = useRef(false);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const limit = create ? 10 : tagQuota;
  const term = search.trim().toLowerCase();
  const matches = matchingTags(tags, term);
  function toggleUntagged() {
    onUntagged?.();
    setOpen(false);
  }
  function toggle(key: string) {
    onChange(ids.includes(key) ? ids.filter((v) => v !== key) : [...ids, key]);
    setSearch('');
    input.current?.focus();
  }
  useLayoutEffect(() => {
    if (open) options.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open, loading, error, ids.length]);

  useEffect(() => {
    if (!open) return;
    function outside(e: MouseEvent) {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) setOpen(false);
    }
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, [open]);
  return (
    <div
      className="tag-picker"
      ref={ref}
      onBlur={(e) => {
        if (tabbing.current && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
        tabbing.current = false;
      }}
      onKeyDown={(e) => {
        tabbing.current = e.key === 'Tab';
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          e.stopPropagation();
          input.current?.focus();
          setOpen(false);
        }
      }}
    >
      <label htmlFor={id}>
        Tags{' '}
        {create && (
          <span aria-hidden="true">
            {ids.length} of {limit}
          </span>
        )}
      </label>
      <div className="tag-input field-control">
        <div className="tag-input-values">
          {ids.map((key) => {
            const tag = tags.find((t) => t.id === key);
            return (
              <button
                key={key}
                type="button"
                aria-label={'Remove tag ' + (tag?.name ?? '')}
                onClick={() => toggle(key)}
              >
                {tag ? (
                  <TagBadge tag={tag}>
                    <X aria-hidden="true" />
                  </TagBadge>
                ) : (
                  <span className="badge">
                    {loading ? 'Loading…' : 'Unavailable'}
                    <X aria-hidden="true" />
                  </span>
                )}
              </button>
            );
          })}
          {untagged && (
            <button type="button" onClick={toggleUntagged}>
              <span className="badge tag-overflow">
                Untagged
                <X aria-hidden="true" />
              </span>
            </button>
          )}
          <input
            ref={input}
            id={id}
            type="text"
            autoComplete="off"
            value={search}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onChange={(e) => {
              setSearch(inputText(e.target, tagNameLimit));
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'ArrowDown') {
                e.preventDefault();
                if (!open) {
                  setOpen(true);
                  return;
                }
                if (
                  e.key === 'Enter' &&
                  matches.length === 1 &&
                  (ids.includes(matches[0].id) || ids.length < limit)
                )
                  toggle(matches[0].id);
                else
                  ref.current
                    ?.querySelector<HTMLButtonElement>('.tag-options button:not(:disabled)')
                    ?.focus();
              }
            }}
          />
        </div>
        <button
          type="button"
          aria-expanded={open}
          ref={toggleButton}
          aria-label="Choose tags"
          onClick={() => {
            input.current?.focus();
            setOpen(!open);
          }}
        >
          <ChevronDown size={16} />
        </button>
      </div>
      {error && (
        <button type="button" className="tag-retry" onClick={retry}>
          Couldn't load tags. Retry
        </button>
      )}
      {open && !error && (
        <div className="tag-options" ref={options}>
          <div className="tag-options-list">
            {onUntagged && !term && (
              <button type="button" aria-pressed={untagged} onClick={toggleUntagged}>
                Untagged{untagged && <Check size={16} />}
              </button>
            )}
            {matches.map((tag) => (
              <button
                type="button"
                key={tag.id}
                aria-label={tag.name}
                disabled={ids.length >= limit && !ids.includes(tag.id)}
                aria-pressed={ids.includes(tag.id)}
                onClick={() => toggle(tag.id)}
              >
                <TagBadge tag={tag} />
                {ids.includes(tag.id) && <Check size={16} />}
              </button>
            ))}
            {!matches.length && (create || term) && (
              <small>{loading ? 'Loading tags…' : 'No tags yet'}</small>
            )}
          </div>
          {create &&
            tags.length < tagQuota &&
            ids.length < limit &&
            !matches.some((t) => t.name.toLowerCase() === term) && (
              <button
                type="button"
                className="tag-create"
                onClick={() => {
                  // The menu item unmounts. Give the dialog a stable focus return target.
                  toggleButton.current?.focus({ preventScroll: true });
                  setOpen(false);
                  setCreating(true);
                }}
              >
                <Plus size={16} />
                Create new tag
              </button>
            )}
        </div>
      )}
      {creating && (
        <TagEditor
          initialName={search.trim()}
          onSave={(tag) => {
            onChange([...ids, tag.id]);
            setSearch('');
          }}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}
