'use client';

import type { Column } from '@tanstack/react-table';
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';

interface DataTableColumnHeaderProps<TData> {
  column: Column<TData>;
  title: string;
  /** Filter trigger (e.g. `<DataTableTextFilter>`), rendered next to the title. */
  filter?: ReactNode;
}

/**
 * Column title + sort toggle (asc → desc → none) + optional filter. Single-column sort, like
 * Filament's tables.
 */
export function DataTableColumnHeader<TData>({
  column,
  title,
  filter,
}: DataTableColumnHeaderProps<TData>) {
  const sorted = column.getIsSorted();
  return (
    <div className="flex items-center gap-1">
      {column.getCanSort() ? (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 h-7 px-2 font-medium"
          aria-label={`Sort by ${title}${sorted ? ` (${sorted === 'asc' ? 'ascending' : 'descending'})` : ''}`}
          onClick={() => column.toggleSorting(undefined, false)}
        >
          {title}
          {sorted === 'desc' ? (
            <ArrowDownIcon className="text-primary" />
          ) : sorted === 'asc' ? (
            <ArrowUpIcon className="text-primary" />
          ) : (
            <ChevronsUpDownIcon className="text-muted-foreground" />
          )}
        </Button>
      ) : (
        <span>{title}</span>
      )}
      {filter}
    </div>
  );
}
