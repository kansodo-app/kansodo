import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { loadErrorMessage } from '../errors';

export const DEFAULT_PAGE_SIZE = 25;

export interface PaginationProps {
  label?: string;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}

export function pageCount(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function useDialogPage<T extends { total: number }>(
  load: (page: number, signal: AbortSignal) => Promise<T>,
  pageSize: number,
  fallback: string,
  label?: string,
) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError('');
    load(page, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        const lastPage = pageCount(result.total, pageSize);
        if (page > lastPage) setPage(lastPage);
        else setData(result);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(loadErrorMessage(err, fallback));
      });
    return () => controller.abort();
  }, [load, page, pageSize, fallback]);

  function onPageChange(next: number) {
    setPage(next);
    list.current?.closest('dialog')?.scrollTo?.(0, 0);
  }

  const pagination = data && (
    <Pagination
      label={label}
      page={page}
      pageCount={pageCount(data.total, pageSize)}
      onPageChange={onPageChange}
    />
  );
  return { data, error, list, pagination };
}

export default function Pagination({
  page,
  pageCount,
  onPageChange,
  label = 'Task pages',
}: PaginationProps) {
  if (pageCount <= 1) return null;
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  const compactStart = Math.max(1, Math.min(page - 1, pageCount - 2));
  const pages = Array.from({ length: Math.min(5, pageCount) }, (_, i) => start + i);
  return (
    <nav className="pagination list-footer" aria-label={label}>
      <span className="page-summary">
        Page {page} of {pageCount}
      </span>
      <button aria-label="First page" disabled={page === 1} onClick={() => onPageChange(1)}>
        <ChevronsLeft size={18} />
      </button>
      <button aria-label="Previous" disabled={page === 1} onClick={() => onPageChange(page - 1)}>
        <ChevronLeft size={18} />
      </button>
      {pages.map((n) => (
        <button
          key={n}
          className={n < compactStart || n > compactStart + 2 ? 'extra-page' : undefined}
          aria-label={`Page ${n}`}
          aria-current={n === page ? 'page' : undefined}
          onClick={() => onPageChange(n)}
        >
          {n}
        </button>
      ))}
      <button aria-label="Next" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
        <ChevronRight size={18} />
      </button>
      <button
        aria-label="Last page"
        disabled={page >= pageCount}
        onClick={() => onPageChange(pageCount)}
      >
        <ChevronsRight size={18} />
      </button>
    </nav>
  );
}
