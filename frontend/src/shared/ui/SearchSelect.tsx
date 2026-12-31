import { useEffect, useId, useRef, useState } from 'react';

export default function SearchSelect({
  label,
  listLabel,
  options,
  value,
  onChange,
}: {
  label: string;
  listLabel: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  const noun = listLabel.toLowerCase();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<number | null>(null);
  const search = query.trim().replaceAll('_', ' ').toLowerCase();
  const matches = options.filter((option) =>
    option.label.replaceAll('_', ' ').toLowerCase().includes(search),
  );
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedLabel = options[selectedIndex]?.label ?? '';
  const active = cursor ?? Math.max(0, selectedIndex);

  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, query]);

  function close() {
    setOpen(false);
    setQuery('');
    setCursor(null);
  }

  function select(option: string) {
    onChange(option);
    close();
  }

  return (
    <div
      className="search-select"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <label htmlFor={id}>{label}</label>
      <div className="search-select-input">
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? `${id}-options` : undefined}
          aria-activedescendant={open && matches[active] ? `${id}-option-${active}` : undefined}
          autoComplete="off"
          placeholder={`Search ${noun}…`}
          value={open ? query : selectedLabel}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor(event.target.value.trim() ? 0 : null);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
              if (open) {
                const next = active + (event.key === 'ArrowDown' ? 1 : -1);
                setCursor(Math.max(0, Math.min(matches.length - 1, next)));
              }
            } else if (event.key === 'Enter' && open) {
              event.preventDefault();
              if (matches[active]) select(matches[active].value);
            } else if (event.key === 'Escape' && open) {
              event.preventDefault();
              event.stopPropagation();
              close();
            } else if (event.key === 'Tab') {
              close();
            }
          }}
        />
        {!open && (
          <span className="field-value" aria-hidden="true" data-value={selectedLabel} />
        )}
        <button
          type="button"
          className="search-select-toggle"
          aria-label={`${open ? 'Close' : 'Show'} ${noun}`}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (open) close();
            else {
              input.current?.focus();
              setOpen(true);
            }
          }}
        />
      </div>
      {open && (
        <div className="search-select-dropdown">
          <ul ref={list} id={`${id}-options`} role="listbox" aria-label={listLabel}>
            {matches.map((option, index) => (
              <li
                key={option.value}
                id={`${id}-option-${index}`}
                role="option"
                aria-selected={option.value === value}
                className={index === active ? 'highlighted' : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(option.value)}
              >
                {option.label}
              </li>
            ))}
          </ul>
          {!matches.length && <p role="status">No {noun} found.</p>}
        </div>
      )}
    </div>
  );
}
