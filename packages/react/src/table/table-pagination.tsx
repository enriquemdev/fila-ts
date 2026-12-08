'use client';

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
} from 'lucide-react';
import { useId } from 'react';
import { Button } from '../ui/button.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';

export interface TablePaginationProps {
  page: number;
  perPage: number;
  total: number;
  perPageOptions: readonly number[];
  onPageChange: (page: number) => void;
  onPerPageChange: (perPage: number) => void;
  /** Formats counts (`1,234`). */
  formatNumber: (value: number) => string;
}

/** "Showing 11–20 of 200", rows per page and first/previous/next/last. */
export function TablePagination({
  page,
  perPage,
  total,
  perPageOptions,
  onPageChange,
  onPerPageChange,
  formatNumber,
}: TablePaginationProps) {
  const perPageId = useId();
  const pages = Math.max(1, Math.ceil(total / perPage));
  const from = total === 0 ? 0 : Math.min(total, (page - 1) * perPage + 1);
  const to = Math.min(total, page * perPage);
  const options = perPageOptions.includes(perPage)
    ? perPageOptions
    : [...perPageOptions, perPage].sort((a, b) => a - b);
  const items = options.map((value) => ({ value: String(value), label: String(value) }));

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-col-reverse gap-3 text-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="text-fila-muted-foreground" aria-live="polite">
        {total === 0
          ? 'No records'
          : `Showing ${formatNumber(from)}–${formatNumber(to)} of ${formatNumber(total)}`}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span id={perPageId} className="text-fila-muted-foreground">
            Rows per page
          </span>
          <Select
            items={items}
            value={String(perPage)}
            onValueChange={(value) => {
              const next = Number(value);
              if (Number.isInteger(next) && next > 0) onPerPageChange(next);
            }}
          >
            <SelectTrigger aria-labelledby={perPageId} size="sm" className="w-18">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <span className="tabular-nums">
          Page {formatNumber(page)} of {formatNumber(pages)}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="First page"
            disabled={page <= 1}
            onClick={() => onPageChange(1)}
          >
            <ChevronsLeftIcon aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            <ChevronLeftIcon aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Next page"
            disabled={page >= pages}
            onClick={() => onPageChange(page + 1)}
          >
            <ChevronRightIcon aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Last page"
            disabled={page >= pages}
            onClick={() => onPageChange(pages)}
          >
            <ChevronsRightIcon aria-hidden />
          </Button>
        </div>
      </div>
    </nav>
  );
}
