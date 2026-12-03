'use client';

import { type HttpError, useDelete, useDeleteMany, useNavigation } from '@refinedev/core';
import { useTable } from '@refinedev/react-table';
import type { ColumnDef, Row, Table } from '@tanstack/react-table';
import { EyeIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/admin/confirm-dialog';
import { DataTable } from '@/components/admin/data-table/data-table';
import { DataTableColumnHeader } from '@/components/admin/data-table/data-table-column-header';
import {
  DataTableDateRangeFilter,
  DataTableTextFilter,
} from '@/components/admin/data-table/data-table-filters';
import { DataTableSearch } from '@/components/admin/data-table/data-table-search';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CUSTOMERS, type Customer, formatDateTime } from './types';

export function CustomerList() {
  const columns = useMemo<ColumnDef<Customer>[]>(
    () => [
      {
        id: 'select',
        size: 36,
        enableSorting: false,
        enableColumnFilter: false,
        header: ({ table }) => (
          <Checkbox
            aria-label="Select all rows on this page"
            checked={table.getIsAllPageRowsSelected()}
            indeterminate={table.getIsSomePageRowsSelected()}
            onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked)}
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            aria-label={`Select ${row.original.name}`}
            checked={row.getIsSelected()}
            onCheckedChange={(checked) => row.toggleSelected(checked)}
          />
        ),
      },
      {
        id: 'name',
        accessorKey: 'name',
        enableColumnFilter: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
        cell: ({ row }) => (
          <Link
            href={`/admin/customers/${row.original.id}`}
            className="font-medium hover:underline"
          >
            {row.original.name}
          </Link>
        ),
      },
      {
        id: 'email',
        accessorKey: 'email',
        meta: { filterOperator: 'contains' },
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title="Email"
            filter={<DataTableTextFilter column={column} title="Email" />}
          />
        ),
      },
      {
        id: 'phone',
        accessorKey: 'phone',
        enableSorting: false,
        enableColumnFilter: false,
        header: 'Phone',
        cell: ({ row }) => row.original.phone ?? <span className="text-muted-foreground">—</span>,
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        meta: { filterOperator: 'between' },
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title="Created"
            filter={<DataTableDateRangeFilter column={column} title="Created" />}
          />
        ),
        cell: ({ row }) => formatDateTime(row.original.createdAt),
      },
      {
        id: 'actions',
        size: 56,
        enableSorting: false,
        enableColumnFilter: false,
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => <RowActions row={row} />,
      },
    ],
    [],
  );

  const table = useTable<Customer, HttpError>({
    columns,
    getRowId: (row) => String(row.id),
    enableRowSelection: true,
    refineCoreProps: {
      resource: CUSTOMERS,
      syncWithLocation: true,
      pagination: { pageSize: 10 },
      sorters: { initial: [{ field: 'createdAt', order: 'desc' }] },
      filters: { mode: 'server' },
    },
  });
  const { reactTable } = table;
  const isFiltered = reactTable.getState().columnFilters.length > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold text-2xl tracking-tight">Customers</h1>
        <Link href="/admin/customers/create" className={buttonVariants()}>
          <PlusIcon />
          New customer
        </Link>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <DataTableSearch table={reactTable} placeholder="Search name, email or phone…" />
        {isFiltered && (
          <Button variant="ghost" onClick={() => reactTable.resetColumnFilters(true)}>
            Reset filters
          </Button>
        )}
        <BulkActions table={reactTable} />
      </div>
      <DataTable
        table={table}
        label="Customers"
        empty={
          <div className="flex flex-col items-center gap-2">
            <p className="font-medium">No customers found</p>
            <p className="text-muted-foreground text-sm">
              {isFiltered
                ? 'Try another search or clear the filters.'
                : 'Create the first one to get started.'}
            </p>
            {isFiltered && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => reactTable.resetColumnFilters(true)}
              >
                Clear filters
              </Button>
            )}
          </div>
        }
      />
    </div>
  );
}

function BulkActions({ table }: { table: Table<Customer> }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { mutate: deleteMany, mutation } = useDeleteMany();
  const ids = Object.keys(table.getState().rowSelection).map(Number);
  if (ids.length === 0) return null;

  return (
    <>
      <Button
        variant="destructive"
        className="ml-auto"
        disabled={mutation.isPending}
        onClick={() => setConfirmOpen(true)}
      >
        <Trash2Icon />
        Delete selected ({ids.length})
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Delete ${ids.length} ${ids.length === 1 ? 'customer' : 'customers'}?`}
        description="This cannot be undone. Customers that still have orders cannot be deleted."
        onConfirm={() =>
          deleteMany(
            {
              resource: CUSTOMERS,
              ids,
              successNotification: () => ({
                type: 'success',
                message: `Deleted ${ids.length} ${ids.length === 1 ? 'customer' : 'customers'}`,
              }),
              errorNotification: (error) => ({
                type: 'error',
                message: 'Could not delete the selected customers',
                description: error?.message,
              }),
            },
            { onSuccess: () => table.resetRowSelection() },
          )
        }
      />
    </>
  );
}

function RowActions({ row }: { row: Row<Customer> }) {
  const customer = row.original;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { show, edit } = useNavigation();
  const { mutate: deleteOne } = useDelete();

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${customer.name}`} />
          }
        >
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => show(CUSTOMERS, customer.id)}>
            <EyeIcon />
            View
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => edit(CUSTOMERS, customer.id)}>
            <PencilIcon />
            Edit
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Delete ${customer.name}?`}
        description="This cannot be undone."
        onConfirm={() =>
          deleteOne(
            {
              resource: CUSTOMERS,
              id: customer.id,
              successNotification: () => ({
                type: 'success',
                message: `Deleted ${customer.name}`,
              }),
              errorNotification: (error) => ({
                type: 'error',
                message: `Could not delete ${customer.name}`,
                description: error?.message,
              }),
            },
            { onSuccess: () => row.toggleSelected(false) },
          )
        }
      />
    </>
  );
}
