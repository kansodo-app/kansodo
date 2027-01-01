import { inputText } from '../../shared/text';
import { ArrowDownWideNarrow, Search, X } from 'lucide-react';
import { useRef } from 'react';
import { sortLabels } from '../../shared/contracts';
import type { Preferences, TaskFilters } from '../../shared/contracts';
import { SelectOptions } from '../../shared/ui/fieldValidation';
import { FilterButton } from './TaskFilters';

export interface TaskToolbarProps {
  query: string;
  setQuery: (value: string) => void;
  taskFilters: TaskFilters;
  setTaskFilters: (value: TaskFilters) => void;
  sort: Preferences['default_sort'];
  onSort: (value: Preferences['default_sort']) => void;
  onCreate: () => void;
  createDisabled: boolean;
  total: number;
}

interface Props extends TaskToolbarProps {
  preferences: Preferences;
  today: string;
  loading: boolean;
  loadFailed: boolean;
  filterCount: number;
}

export default function TaskToolbar({
  query,
  setQuery,
  taskFilters,
  setTaskFilters,
  sort,
  onSort,
  onCreate,
  createDisabled,
  total,
  preferences,
  today,
  loading,
  loadFailed,
  filterCount,
}: Props) {
  const searchInput = useRef<HTMLInputElement>(null);
  return (
    <div className="task-toolbar">
      <button className="button primary add-button" disabled={createDisabled} onClick={onCreate}>
        New task
      </button>
      <div className="search-box">
        <label htmlFor="task-search">
          <Search size={14} aria-hidden="true" />
        </label>
        <input
          aria-label="Search tasks"
          id="task-search"
          ref={searchInput}
          placeholder="Search…"
          value={query}
          onChange={(event) => setQuery(inputText(event.target, 200))}
        />
        {query && (
          <button
            aria-label="Clear search"
            className="icon-button"
            onClick={() => {
              setQuery('');
              searchInput.current?.focus();
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>
      <FilterButton
        filters={taskFilters}
        onChange={setTaskFilters}
        count={filterCount}
        preferences={preferences}
        total={total}
        today={today}
        loading={loading}
        failed={loadFailed}
      />
      <label className="select-control">
        <ArrowDownWideNarrow size={14} />
        <select
          aria-label="Sort tasks"
          value={sort}
          onChange={(event) => onSort(event.target.value as Preferences['default_sort'])}
        >
          <SelectOptions labels={sortLabels} />
        </select>
      </label>
    </div>
  );
}
