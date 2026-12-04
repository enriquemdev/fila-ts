'use client';

import type { BaseRecord, HttpError } from '@refinedev/core';
import type { UseTableReturnType } from '@refinedev/react-table';
import { flexRender } from '@tanstack/react-table';
import { cn } from 'cn';
import type { ReactNode } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DataTablePagination } from './data-table-pagination';

interface DataTableProps<TData extends BaseRecord> {
  table: UseTableReturnType<TData, HttpError>;
  /** Shown when the query returns no rows. */
  empty?: ReactNode;
  /** Accessible name of the table. */
  label: string;
}

/**
 * Server-driven table (port of refine-ui's DataTable to the Base UI shadcn primitives):
 * skeleton rows while loading, empty state, pagination with page size selector.
 */
export function DataTable<TData extends BaseRecord>({
  table,
  empty,
  label,
}: DataTableProps<TData>) {
  const { reactTable, refineCore } = table;
  const { tableQuery, currentPage, setCurrentPage, pageCount, pageSize, setPageSize } = refineCore;
  const rows = reactTable.getRowModel().rows;
  const columns = reactTable.getVisibleLeafColumns();
  const isLoading = tableQuery.isLoading;
  const isRefetching = tableQuery.isFetching && !isLoading;

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-hidden rounded-lg border">
        <Table aria-label={label} aria-busy={tableQuery.isFetching}>
          <TableHeader>
            {reactTable.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    style={{ width: header.column.columnDef.size ? header.getSize() : undefined }}
                    aria-sort={
                      header.column.getIsSorted() === 'asc'
                        ? 'ascending'
                        : header.column.getIsSorted() === 'desc'
                          ? 'descending'
                          : undefined
                    }
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody className={cn(isRefetching && 'opacity-60 transition-opacity')}>
            {isLoading ? (
              Array.from({ length: Math.min(pageSize, 10) }, (_, rowIndex) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
                <TableRow key={rowIndex} aria-hidden="true" data-testid="skeleton-row">
                  {columns.map((column) => (
                    <TableCell key={column.id}>
                      <Skeleton className="h-5 w-full" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : rows.length > 0 ? (
              rows.map((row) => (
                <TableRow key={row.id} data-state={row.getIsSelected() ? 'selected' : undefined}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id} className="max-w-0 truncate">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns.length} className="h-48 text-center">
                  {empty ?? <span className="text-muted-foreground">No results.</span>}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      {!isLoading && rows.length > 0 && (
        <DataTablePagination
          currentPage={currentPage}
          pageCount={pageCount}
          setCurrentPage={setCurrentPage}
          pageSize={pageSize}
          setPageSize={setPageSize}
          total={tableQuery.data?.total}
          selected={Object.keys(reactTable.getState().rowSelection).length}
        />
      )}
    </div>
  );
}
