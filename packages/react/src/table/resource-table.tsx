'use client';

import {
  type ActionDescriptor,
  type Column,
  type ConditionalFilter,
  getRecordAbilities,
  type RecordId,
  resolveActions,
} from '@fila-ts/core';
import type { BaseRecord } from '@refinedev/core';
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  type RowSelectionState,
  type Updater,
  useReactTable,
} from '@tanstack/react-table';
import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  EyeIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isBulkActionAllowed, isRecordActionAllowed, isTrashed } from '../actions/action-access.ts';
import { ActionButton, ResourceListActions, useCanCreate } from '../actions/action-buttons.tsx';
import { useActionHost } from '../actions/action-dialog.tsx';
import { isFilaHttpError } from '../data/errors.ts';
import { PageHeader } from '../layout/page-header.tsx';
import { EmptyState, ErrorState } from '../layout/states.tsx';
import { useAbilities } from '../panel/abilities.tsx';
import { recordTitleOf } from '../panel/breadcrumbs.ts';
import { useFilaUrls } from '../panel/context.ts';
import { PanelLink } from '../panel/panel-link.tsx';
import type { FilaResourceViewProps } from '../panel/views.ts';
import { SchemaIcon } from '../schema/schema-icon.tsx';
import { buttonVariants } from '../ui/button-variants.ts';
import { Checkbox } from '../ui/checkbox.tsx';
import { Skeleton } from '../ui/skeleton.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table.tsx';
import { ColumnCell } from './column-cell.tsx';
import {
  BulkActionsBar,
  DeleteRecordDialog,
  DeleteRowButton,
  type DeleteTarget,
} from './delete-actions.tsx';
import { ExportCsvButton } from './export-button.tsx';
import { isEmptyFilterUiValue, setFilterValue, type TableFilterValue } from './filters.ts';
import { columnAlignment, columnLabel, DEFAULT_TABLE_LOCALE } from './format.ts';
import { fitsCombinedFilterLimits } from './query-builder-model.ts';
import { RowActionsMenu, type RowMenuEntry } from './row-actions-menu.tsx';
import { TablePagination } from './table-pagination.tsx';
import { defaultTableQuery, nextSort } from './table-query.ts';
import { TableToolbar } from './table-toolbar.tsx';
import { rowKey, useResourceTable } from './use-resource-table.ts';
import { useElementWidth } from './use-responsive.ts';

export interface ResourceTableProps extends FilaResourceViewProps {
  /**
   * Locale of numbers, money and dates (`Intl`). Default `en-US`, fixed so every viewer of a panel
   * sees the same format; dates and times are shown in the viewer's time zone.
   */
  locale?: string;
  /**
   * Rendered instead of the default page header (title, "New …" and the custom header actions);
   * `null` for none.
   */
  header?: ReactNode;
  /**
   * Alternative list endpoint relative to the panel API (e.g. `customers/12/relations/orders`,
   * WP2.5). Disables URL query syncing by default.
   */
  listPath?: string;
  /** Whether to sync table state with the URL query string (default: `true` unless `listPath`). */
  syncWithUrl?: boolean;
  /**
   * Hide create, header actions, bulk selection/actions and write row actions (edit, delete,
   * custom actions). View navigation links stay enabled unless `disableRecordLinks` is also set
   * (docs/protocol.md §16: `readOnlyOnView` vs `controller: false`).
   */
  readOnly?: boolean;
  /**
   * Also hide row View buttons and title-column links to the record's show page (used when a
   * relation manager target has `controller: false` and exposes no routes of its own, §16).
   */
  disableRecordLinks?: boolean;
  /** Override for the "New …" create link href (e.g. `/admin/orders/create?customerId=12`). */
  createHref?: string;
  /** Accessible `aria-label` of the `<table>` element. Default `resource.pluralLabel`. */
  tableLabel?: string;
}

/**
 * Below this table width (56rem) a row with more than one action shows them in one "⋮" menu
 * instead of inline buttons (WP2.11). A container width, not the viewport's: the same table is
 * narrower beside the sidebar or inside a relation manager.
 */
export const ROW_ACTIONS_INLINE_MIN_WIDTH = 896;

/** The actions column stays visible while the table scrolls sideways (WP2.11). */
const PINNED_ACTIONS =
  'sticky right-0 z-[1] bg-fila-background shadow-[inset_1px_0_0_var(--fila-border)]';

const ALIGN: Record<'start' | 'center' | 'end', string> = {
  start: 'text-left',
  center: 'text-center',
  end: 'text-right',
};

function SortableHeader({
  label,
  order,
  onSort,
  align,
}: {
  label: string;
  order: 'asc' | 'desc' | undefined;
  onSort: () => void;
  align: 'start' | 'center' | 'end';
}) {
  const Icon = order === 'asc' ? ArrowUpIcon : order === 'desc' ? ArrowDownIcon : ArrowUpDownIcon;
  return (
    <button
      data-slot="table-sort-button"
      type="button"
      onClick={onSort}
      className={cn(
        '-mx-2 inline-flex h-8 items-center gap-1.5 rounded-fila-md px-2 font-medium outline-none hover:bg-fila-muted focus-visible:ring-3 focus-visible:ring-fila-ring/50',
        align === 'end' && 'flex-row-reverse',
      )}
    >
      {label}
      <Icon aria-hidden className={cn('size-3.5', !order && 'text-fila-muted-foreground/70')} />
    </button>
  );
}

function errorDescription(error: unknown): string {
  if (!isFilaHttpError(error)) return 'Unexpected error.';
  if (error.statusCode === 0 && error.code === 'network') {
    return 'The server could not be reached. Check your connection and try again.';
  }
  return error.message;
}

/**
 * The list page of a resource, generated from `resource.table`: columns, search, sort, filters,
 * pagination, and the actions of `resolveActions` (header, row and bulk; built-in and custom,
 * WP2.2), each shown only when the user's abilities allow it (`_me`, `$abilities`), with the state
 * in the URL. Registered as the default `list` view of `FilaPanel`.
 */
export function ResourceTable({
  resource,
  locale = DEFAULT_TABLE_LOCALE,
  header,
  listPath,
  syncWithUrl,
  readOnly = false,
  disableRecordLinks = false,
  createHref,
  tableLabel,
}: ResourceTableProps) {
  const urls = useFilaUrls();
  const controller = useResourceTable(resource, { listPath, syncWithUrl });
  const { table, whitelist, state, setState, rowSelection, setRowSelection, selectedIds } =
    controller;
  const query = table.tableQuery;
  const rows = table.result.data;
  const total = table.result.total ?? 0;

  const numberFormat = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const formatNumber = useCallback((value: number) => numberFormat.format(value), [numberFormat]);

  const effectiveSortNow = state.sort.length ? state.sort : resource.table.defaultSort;
  // A new array on every state change: keyed by its content so `columns` only follows real sorts.
  const sortKey = effectiveSortNow.map((sort) => `${sort.field}:${sort.order}`).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sortKey` is the identity of `effectiveSortNow`.
  const effectiveSort = useMemo(() => effectiveSortNow, [sortKey]);
  const titleColumn =
    resource.table.columns.find((column) => column.field === resource.recordTitle) ??
    resource.table.columns[0];

  // Callbacks read the latest state through a ref, so they (and `columns`) keep their identity
  // while the state changes (review WP1.5 I7).
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  });
  const update = useCallback(
    (patch: Partial<typeof state>, resetPage = true) =>
      setState({ ...stateRef.current, ...patch, ...(resetPage ? { page: 1 } : {}) }),
    [setState],
  );
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const [tableBox, setTableBox] = useState<HTMLDivElement | null>(null);
  const tableWidth = useElementWidth(tableBox);
  const compactRowActions = tableWidth !== undefined && tableWidth < ROW_ACTIONS_INLINE_MIN_WIDTH;
  const abilities = useAbilities().forResource(resource.name);
  const canCreate = useCanCreate(resource);
  // One action host for the whole table (dialogs are not mounted per row, review WP1.5 I7).
  const host = useActionHost(resource, {
    onSuccess: (_result, request) => {
      if (request.target.kind === 'bulk') controller.clearSelection();
    },
  });
  const requestRef = useRef(host.request);
  requestRef.current = host.request;
  // Row buttons are busy while their action runs on their row (no double submit, review WP2.2 M1).
  const isRowActionRunning = host.isRunning;
  const effectiveReadOnly = readOnly || disableRecordLinks;
  const rowActions = useMemo(() => {
    const all = resolveActions(resource, 'table');
    if (disableRecordLinks) return effectiveReadOnly ? [] : all.filter((d) => d.builtin !== 'view');
    return effectiveReadOnly ? all.filter((d) => d.builtin === 'view') : all;
  }, [resource, effectiveReadOnly, disableRecordLinks]);
  const bulkActions = useMemo(
    () =>
      effectiveReadOnly
        ? []
        : resolveActions(resource, 'bulk').filter((descriptor) =>
            isBulkActionAllowed(descriptor, abilities),
          ),
    [resource, abilities, effectiveReadOnly],
  );
  // Filter bulk actions by `appliesTo` against the currently selected rows (active vs trashed).
  const visibleBulkActions = useMemo(() => {
    if (!resource.softDeletes) return bulkActions;
    const selectedRows = rows.filter(
      (row) => row.id !== undefined && rowSelection[rowKey(row.id as RecordId)],
    );
    const hasActive = selectedRows.some((row) => !isTrashed(resource, row));
    const hasTrashed = selectedRows.some((row) => isTrashed(resource, row));
    return bulkActions.filter((descriptor) => {
      if (descriptor.appliesTo === 'active') return hasActive;
      if (descriptor.appliesTo === 'trashed') return hasTrashed;
      return true;
    });
  }, [resource, bulkActions, rows, rowSelection]);
  const canBulkDelete = visibleBulkActions.some((descriptor) => descriptor.builtin === 'delete');
  const actionBulkButtons = visibleBulkActions.filter(
    (descriptor) => descriptor.builtin !== 'delete',
  );
  // Without any bulk action there is nothing to select for (e.g. a read-only role or manager).
  const selectable = !effectiveReadOnly && bulkActions.length > 0;
  const showActionsColumn = rowActions.length > 0;
  const setFilter = useCallback(
    (key: string, value: TableFilterValue | undefined) => {
      const filters = { ...stateRef.current.filters };
      if (value === undefined || isEmptyFilterUiValue(value)) {
        delete filters[key];
      } else {
        setFilterValue(filters, key, value);
        const { queryBuilder } = stateRef.current;
        if (!fitsCombinedFilterLimits(resource.table.filters, filters, queryBuilder)) return;
      }
      update({ filters });
    },
    [resource.table.filters, update],
  );
  const setQueryBuilder = useCallback(
    (queryBuilder: ConditionalFilter | undefined) => update({ queryBuilder }),
    [update],
  );
  const filtering =
    state.search.trim() !== '' ||
    state.queryBuilder !== undefined ||
    (state.trashed !== undefined && state.trashed !== 'without') ||
    Object.values(state.filters).some((value) => !isEmptyFilterUiValue(value));
  const reset = useCallback(
    () => setState({ ...defaultTableQuery(resource), perPage: state.perPage, sort: state.sort }),
    [resource, setState, state.perPage, state.sort],
  );

  const columns = useMemo<ColumnDef<BaseRecord>[]>(() => {
    const titleOf = (record: BaseRecord) => recordTitleOf(resource, record) ?? String(record.id);
    const dataColumns: ColumnDef<BaseRecord>[] = resource.table.columns.map((column: Column) => {
      const align = columnAlignment(column);
      const order = effectiveSort.find((sort) => sort.field === column.field)?.order;
      return {
        id: column.field,
        header: () =>
          column.sortable ? (
            <SortableHeader
              label={columnLabel(column)}
              order={order}
              align={align}
              onSort={() =>
                update({
                  sort: nextSort(column.field, stateRef.current.sort, resource.table.defaultSort),
                })
              }
            />
          ) : (
            columnLabel(column)
          ),
        cell: ({ row }) => {
          const content = <ColumnCell column={column} record={row.original} locale={locale} />;
          const id = row.original.id as RecordId | undefined;
          // A row the policy does not let the user view (or a `controller: false` target) links
          // nowhere (§12.5, §16).
          const viewable = !disableRecordLinks && getRecordAbilities(row.original)?.view !== false;
          return column === titleColumn && id !== undefined && viewable ? (
            <PanelLink
              href={urls.show(resource, id)}
              className="font-medium text-fila-foreground underline-offset-4 hover:underline"
            >
              {content}
            </PanelLink>
          ) : (
            content
          );
        },
        meta: { align, sortOrder: column.sortable ? (order ?? 'none') : undefined },
      };
    });
    const selectColumn: ColumnDef<BaseRecord>[] = selectable
      ? [
          {
            id: '$select',
            header: ({ table: t }) => (
              <Checkbox
                aria-label="Select all rows on this page"
                checked={t.getIsAllPageRowsSelected()}
                indeterminate={t.getIsSomePageRowsSelected()}
                disabled={t.getRowModel().rows.length === 0}
                onCheckedChange={(checked) => t.toggleAllPageRowsSelected(checked === true)}
              />
            ),
            cell: ({ row }) => (
              <Checkbox
                aria-label={`Select ${titleOf(row.original)}`}
                checked={row.getIsSelected()}
                onCheckedChange={(checked) => row.toggleSelected(checked === true)}
              />
            ),
            meta: { align: 'start' },
          },
        ]
      : [];
    const rowButton = (descriptor: ActionDescriptor, record: BaseRecord, id: RecordId) => {
      const title = titleOf(record);
      switch (descriptor.builtin) {
        case 'view':
          return (
            <PanelLink
              key="view"
              href={urls.show(resource, id)}
              aria-label={`View ${title}`}
              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
            >
              <EyeIcon data-icon="inline-start" aria-hidden />
              View
            </PanelLink>
          );
        case 'edit':
          return (
            <PanelLink
              key="edit"
              href={urls.edit(resource, id)}
              aria-label={`Edit ${title}`}
              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
            >
              <PencilIcon data-icon="inline-start" aria-hidden />
              Edit
            </PanelLink>
          );
        case 'delete':
          return (
            <DeleteRowButton
              key="delete"
              title={title}
              onRequest={() => setDeleting({ id, title })}
            />
          );
        case 'restore':
        case 'forceDelete':
        case undefined:
          return (
            <ActionButton
              key={descriptor.name}
              descriptor={descriptor}
              variant="ghost"
              ariaLabel={`${descriptor.label} ${title}`}
              busy={isRowActionRunning(descriptor.name, { kind: 'row', id })}
              onClick={() => requestRef.current(descriptor, { kind: 'row', id, record: record })}
            />
          );
        default:
          return null;
      }
    };
    const rowEntry = (
      descriptor: ActionDescriptor,
      record: BaseRecord,
      id: RecordId,
    ): RowMenuEntry | null => {
      const title = titleOf(record);
      switch (descriptor.builtin) {
        case 'view':
          return {
            key: 'view',
            label: 'View',
            icon: <EyeIcon aria-hidden />,
            href: urls.show(resource, id),
          };
        case 'edit':
          return {
            key: 'edit',
            label: 'Edit',
            icon: <PencilIcon aria-hidden />,
            href: urls.edit(resource, id),
          };
        case 'delete':
          return {
            key: 'delete',
            label: 'Delete',
            icon: <Trash2Icon aria-hidden />,
            destructive: true,
            onSelect: () => setDeleting({ id, title }),
          };
        case 'restore':
        case 'forceDelete':
        case undefined:
          return {
            key: descriptor.name,
            label: descriptor.label,
            icon: descriptor.icon ? (
              <SchemaIcon name={descriptor.icon} />
            ) : descriptor.builtin === 'restore' ? (
              <RotateCcwIcon aria-hidden />
            ) : descriptor.builtin === 'forceDelete' ? (
              <Trash2Icon aria-hidden />
            ) : undefined,
            destructive: descriptor.color === 'danger' || descriptor.builtin === 'forceDelete',
            onSelect: () => requestRef.current(descriptor, { kind: 'row', id, record }),
          };
        default:
          return null;
      }
    };
    const actionsColumn: ColumnDef<BaseRecord>[] = showActionsColumn
      ? [
          {
            id: '$actions',
            header: () => <span className="sr-only">Actions</span>,
            cell: ({ row }) => {
              const id = row.original.id as RecordId | undefined;
              if (id === undefined) return null;
              const allowed = rowActions.filter((descriptor) =>
                isRecordActionAllowed(descriptor, resource, row.original, abilities),
              );
              if (compactRowActions && allowed.length > 1) {
                return (
                  <div className="flex justify-end">
                    <RowActionsMenu
                      title={titleOf(row.original)}
                      entries={allowed.flatMap(
                        (descriptor) => rowEntry(descriptor, row.original, id) ?? [],
                      )}
                    />
                  </div>
                );
              }
              return (
                <div className="flex justify-end gap-1">
                  {allowed.map((descriptor) => rowButton(descriptor, row.original, id))}
                </div>
              );
            },
            meta: { align: 'end' },
          },
        ]
      : [];
    return [...selectColumn, ...dataColumns, ...actionsColumn];
  }, [
    resource,
    effectiveSort,
    update,
    locale,
    titleColumn,
    urls,
    selectable,
    showActionsColumn,
    disableRecordLinks,
    rowActions,
    abilities,
    isRowActionRunning,
    compactRowActions,
  ]);

  const onRowSelectionChange = useCallback(
    (updater: Updater<RowSelectionState>) =>
      setRowSelection((previous) =>
        typeof updater === 'function' ? updater({ ...previous }) : updater,
      ),
    [setRowSelection],
  );
  const reactTable = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => rowKey(row.id as RecordId),
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    enableRowSelection: selectable,
    rowCount: total,
    state: { rowSelection: rowSelection as RowSelectionState },
    onRowSelectionChange,
  });

  const createButton =
    !effectiveReadOnly && canCreate ? (
      <PanelLink href={createHref ?? urls.create(resource)} className={buttonVariants()}>
        <PlusIcon data-icon="inline-start" aria-hidden />
        New {resource.label.toLowerCase()}
      </PanelLink>
    ) : undefined;

  const columnCount = columns.length;
  const initialLoading = query.isLoading && rows.length === 0;
  let body: ReactNode;
  if (initialLoading) {
    body = Array.from({ length: Math.min(state.perPage, 5) }, (_, index) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows.
      <TableRow key={index} aria-hidden>
        {Array.from({ length: columnCount }, (_, cell) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder cells.
          <TableCell key={cell}>
            <Skeleton className="h-5 w-full min-w-6" />
          </TableCell>
        ))}
      </TableRow>
    ));
  } else {
    body = reactTable.getRowModel().rows.map((row) => {
      const trashed = isTrashed(resource, row.original);
      return (
        <TableRow
          key={row.id}
          data-state={row.getIsSelected() ? 'selected' : undefined}
          data-trashed={trashed ? 'true' : undefined}
          className={cn(trashed && 'opacity-70')}
        >
          {row.getVisibleCells().map((cell) => {
            const meta = cell.column.columnDef.meta as
              | { align?: 'start' | 'center' | 'end' }
              | undefined;
            return (
              <TableCell
                key={cell.id}
                className={cn(
                  ALIGN[meta?.align ?? 'start'],
                  cell.column.id === '$select' && 'w-8',
                  cell.column.id === '$actions' && PINNED_ACTIONS,
                )}
              >
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </TableCell>
            );
          })}
        </TableRow>
      );
    });
  }

  const empty = !initialLoading && !query.isError && rows.length === 0 && total === 0;

  return (
    <div className="flex flex-col gap-4">
      {header === undefined ? (
        <PageHeader
          title={resource.pluralLabel}
          actions={
            // The CSV export reads, it never writes: offered even when the table is read-only,
            // but not for embedded tables (relation managers list another endpoint).
            listPath === undefined || !effectiveReadOnly ? (
              <>
                {listPath === undefined ? (
                  <ExportCsvButton
                    resource={resource}
                    sorters={controller.table.sorters}
                    filters={controller.table.filters}
                  />
                ) : null}
                {effectiveReadOnly ? null : (
                  <ResourceListActions resource={resource} createHref={createHref} />
                )}
              </>
            ) : undefined
          }
        />
      ) : (
        header
      )}
      <TableToolbar
        resource={resource}
        whitelist={whitelist}
        search={state.search}
        onSearchChange={(search) => update({ search })}
        filters={state.filters}
        onFilterChange={setFilter}
        queryBuilder={state.queryBuilder}
        onQueryBuilderChange={setQueryBuilder}
        trashed={state.trashed ?? 'without'}
        onTrashedChange={(trashed) =>
          update({ trashed: trashed === 'without' ? undefined : trashed })
        }
        onReset={reset}
        locale={locale}
      />
      {selectable && selectedIds.length > 0 && (
        <BulkActionsBar
          resource={resource}
          ids={selectedIds}
          onClear={controller.clearSelection}
          onDeleted={controller.clearSelection}
          canDelete={canBulkDelete}
        >
          {actionBulkButtons.map((descriptor) => (
            <ActionButton
              key={descriptor.name}
              descriptor={descriptor}
              busy={host.isRunning(descriptor.name, { kind: 'bulk', ids: selectedIds })}
              onClick={() => host.request(descriptor, { kind: 'bulk', ids: selectedIds })}
            />
          ))}
        </BulkActionsBar>
      )}
      {host.dialog}
      <DeleteRecordDialog
        resource={resource}
        target={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={controller.clearSelection}
      />
      {initialLoading && (
        <span role="status" className="sr-only">
          Loading {resource.pluralLabel.toLowerCase()}…
        </span>
      )}
      {query.isError ? (
        <ErrorState
          title={`Could not load ${resource.pluralLabel.toLowerCase()}`}
          description={errorDescription(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : empty ? (
        filtering ? (
          <EmptyState
            title={`No ${resource.pluralLabel.toLowerCase()} found`}
            description="Nothing matches the search and filters."
            action={
              <button
                data-slot="table-reset-button"
                type="button"
                className={buttonVariants({ variant: 'outline' })}
                onClick={reset}
              >
                Reset filters
              </button>
            }
          />
        ) : (
          <EmptyState
            title={`No ${resource.pluralLabel.toLowerCase()} yet`}
            description={
              effectiveReadOnly
                ? `There are no ${resource.pluralLabel.toLowerCase()} yet.`
                : `Create the first ${resource.label.toLowerCase()} to see it here.`
            }
            action={createButton}
          />
        )
      ) : (
        <>
          <div
            ref={setTableBox}
            className={cn(
              'min-w-0 overflow-hidden rounded-fila-lg border border-fila-border transition-opacity',
              query.isFetching && !initialLoading && 'opacity-60',
            )}
          >
            <Table
              aria-label={tableLabel ?? resource.pluralLabel}
              aria-busy={query.isFetching || undefined}
            >
              <TableHeader>
                {reactTable.getHeaderGroups().map((group) => (
                  <TableRow key={group.id} className="hover:bg-transparent">
                    {group.headers.map((headerCell) => {
                      const meta = headerCell.column.columnDef.meta as
                        | {
                            align?: 'start' | 'center' | 'end';
                            sortOrder?: 'asc' | 'desc' | 'none';
                          }
                        | undefined;
                      const sortOrder = meta?.sortOrder;
                      return (
                        <TableHead
                          key={headerCell.id}
                          scope="col"
                          aria-sort={
                            sortOrder === 'asc'
                              ? 'ascending'
                              : sortOrder === 'desc'
                                ? 'descending'
                                : sortOrder === 'none'
                                  ? 'none'
                                  : undefined
                          }
                          className={cn(
                            ALIGN[meta?.align ?? 'start'],
                            headerCell.column.id === '$select' && 'w-8',
                            headerCell.column.id === '$actions' && PINNED_ACTIONS,
                          )}
                        >
                          {flexRender(headerCell.column.columnDef.header, headerCell.getContext())}
                        </TableHead>
                      );
                    })}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>{body}</TableBody>
            </Table>
          </div>
          <TablePagination
            page={state.page}
            perPage={state.perPage}
            total={total}
            perPageOptions={whitelist.perPage.options}
            formatNumber={formatNumber}
            onPageChange={(page) => update({ page }, false)}
            onPerPageChange={(perPage) => update({ perPage })}
          />
        </>
      )}
    </div>
  );
}
