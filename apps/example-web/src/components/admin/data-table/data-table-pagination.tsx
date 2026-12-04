'use client';

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
} from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

interface DataTablePaginationProps {
  currentPage: number;
  pageCount: number;
  setCurrentPage: (page: number) => void;
  pageSize: number;
  setPageSize: (size: number) => void;
  total?: number;
  selected?: number;
}

export function DataTablePagination({
  currentPage,
  pageCount,
  setCurrentPage,
  pageSize,
  setPageSize,
  total,
  selected = 0,
}: DataTablePaginationProps) {
  const labelId = useId();
  const options = PAGE_SIZE_OPTIONS.includes(pageSize)
    ? PAGE_SIZE_OPTIONS
    : [...PAGE_SIZE_OPTIONS, pageSize].sort((a, b) => a - b);
  const isFirst = currentPage <= 1;
  const isLast = currentPage >= pageCount;

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-1 text-sm"
    >
      <div className="text-muted-foreground">
        {selected > 0 && `${selected} selected · `}
        {typeof total === 'number' && `${total} ${total === 1 ? 'row' : 'rows'}`}
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex items-center gap-2">
          <span id={labelId} className="font-medium">
            Rows per page
          </span>
          <Select
            value={String(pageSize)}
            onValueChange={(value) => {
              if (!value) return;
              setPageSize(Number(value));
              setCurrentPage(1);
            }}
          >
            <SelectTrigger size="sm" aria-labelledby={labelId} className="w-18">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <span className="font-medium" data-testid="page-indicator">
          Page {currentPage} of {Math.max(pageCount, 1)}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Go to first page"
            disabled={isFirst}
            onClick={() => setCurrentPage(1)}
          >
            <ChevronsLeftIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Go to previous page"
            disabled={isFirst}
            onClick={() => setCurrentPage(currentPage - 1)}
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Go to next page"
            disabled={isLast}
            onClick={() => setCurrentPage(currentPage + 1)}
          >
            <ChevronRightIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Go to last page"
            disabled={isLast}
            onClick={() => setCurrentPage(pageCount)}
          >
            <ChevronsRightIcon />
          </Button>
        </div>
      </div>
    </nav>
  );
}
