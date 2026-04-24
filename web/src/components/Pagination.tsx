/**
 * Pagination Components
 *
 * Provides:
 * - Pagination: full page-based navigation with page-size selector
 * - Skeleton: animated loading placeholder rows
 * - EmptyState: zero-data placeholder with optional CTA
 */

import { useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';

// ─────────────────────────────────────────────────────────────────────────────
// Pagination
// ─────────────────────────────────────────────────────────────────────────────

export interface PaginationProps {
  /** Current page number (1-indexed) */
  page: number;
  /** Total number of items */
  total: number;
  /** Items per page */
  pageSize: number;
  /** Callback when page changes */
  onPageChange: (page: number) => void;
  /** Callback when page size changes */
  onPageSizeChange?: (pageSize: number) => void;
  /** Available page size options */
  pageSizeOptions?: number[];
  /** Whether data is loading */
  loading?: boolean;
  /** Extra className for the wrapper */
  className?: string;
}

export function Pagination({
  page,
  total,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50, 100],
  loading = false,
  className = '',
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const startItem = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endItem = Math.min(page * pageSize, total);

  const goFirst = useCallback(() => onPageChange(1), [onPageChange]);
  const goPrev = useCallback(() => onPageChange(Math.max(1, page - 1)), [onPageChange, page]);
  const goNext = useCallback(() => onPageChange(Math.min(totalPages, page + 1)), [onPageChange, page, totalPages]);
  const goLast = useCallback(() => onPageChange(totalPages), [onPageChange, totalPages]);

  if (total === 0 && !loading) return null;

  return (
    <div
      className={`flex flex-col sm:flex-row items-center justify-between gap-3 px-1 py-2 ${className}`}
      role="navigation"
      aria-label="Pagination"
    >
      {/* Item count */}
      <p className="text-xs text-muted-foreground font-medium tabular-nums">
        {total === 0
          ? 'No items'
          : `Showing ${startItem}–${endItem} of ${total}`}
      </p>

      <div className="flex items-center gap-2">
        {/* Page-size selector */}
        {onPageSizeChange && (
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground hidden sm:inline">Per page</span>
            <Select
              value={String(pageSize)}
              onValueChange={(v) => onPageSizeChange(Number(v))}
              disabled={loading}
            >
              <SelectTrigger className="h-8 w-16 rounded-lg text-xs border-border bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-xl border-border shadow-xl">
                {pageSizeOptions.map((size) => (
                  <SelectItem key={size} value={String(size)} className="text-xs font-bold">
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Navigation buttons */}
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8 rounded-lg border-border"
            onClick={goFirst}
            disabled={page === 1 || loading}
            aria-label="First page"
          >
            <ChevronFirst className="size-3.5" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8 rounded-lg border-border"
            onClick={goPrev}
            disabled={page === 1 || loading}
            aria-label="Previous page"
          >
            <ChevronLeft className="size-3.5" />
          </Button>

          <span className="px-3 text-xs font-bold tabular-nums text-foreground">
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : `${page} / ${totalPages}`}
          </span>

          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8 rounded-lg border-border"
            onClick={goNext}
            disabled={page >= totalPages || loading}
            aria-label="Next page"
          >
            <ChevronRight className="size-3.5" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8 rounded-lg border-border"
            onClick={goLast}
            disabled={page >= totalPages || loading}
            aria-label="Last page"
          >
            <ChevronLast className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Skeleton
// ─────────────────────────────────────────────────────────────────────────────

export interface SkeletonRowsProps {
  /** Number of skeleton rows */
  count?: number;
  /** Number of columns per row */
  cols?: number;
  /** Row height class */
  rowHeight?: string;
}

export function SkeletonRows({ count = 5, cols = 4, rowHeight = 'h-12' }: SkeletonRowsProps) {
  return (
    <>
      {Array.from({ length: count }).map((_, i) => (
        <tr key={i} className="border-b border-border animate-pulse">
          {Array.from({ length: cols }).map((_, j) => (
            <td key={j} className={`px-4 py-3 ${j === 0 ? 'pl-6' : ''} ${j === cols - 1 ? 'pr-6' : ''}`}>
              <div
                className={`${rowHeight} rounded-lg bg-muted/40`}
                style={{ animationDelay: `${i * 60}ms` }}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// EmptyState
// ─────────────────────────────────────────────────────────────────────────────

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: {
    label: string;
    onClick: () => void;
  };
  className?: string;
}

export function EmptyState({ icon, title, description, action, className = '' }: EmptyStateProps) {
  return (
    <div className={`flex flex-col items-center justify-center py-16 gap-3 text-center ${className}`}>
      {icon && (
        <div className="h-14 w-14 rounded-2xl bg-muted/20 flex items-center justify-center text-muted-foreground/40 mb-1">
          {icon}
        </div>
      )}
      <h3 className="text-sm font-bold tracking-tight text-foreground">{title}</h3>
      {description && (
        <p className="text-xs text-muted-foreground max-w-xs">{description}</p>
      )}
      {action && (
        <Button
          size="sm"
          className="mt-2 rounded-lg px-5 font-bold text-xs uppercase tracking-widest"
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// usePagination hook — manages page/pageSize state
// ─────────────────────────────────────────────────────────────────────────────

import { useState } from 'react';

export interface UsePaginationOptions {
  initialPage?: number;
  initialPageSize?: number;
}

export function usePagination({ initialPage = 1, initialPageSize = 20 }: UsePaginationOptions = {}) {
  const [page, setPage] = useState(initialPage);
  const [pageSize, setPageSize] = useState(initialPageSize);

  const handlePageChange = useCallback((p: number) => setPage(p), []);
  const handlePageSizeChange = useCallback((ps: number) => {
    setPageSize(ps);
    setPage(1); // reset to first page on size change
  }, []);

  return {
    page,
    pageSize,
    setPage: handlePageChange,
    setPageSize: handlePageSizeChange,
    reset: useCallback(() => { setPage(1); }, []),
  };
}
