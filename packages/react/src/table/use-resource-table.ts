'use client';

import {
  type AnyResource,
  deriveWhitelist,
  type Filter,
  normalizeFilters,
  type RecordId,
  type ResourceWhitelist,
  SEARCH_FILTER_FIELD,
  type Sort,
  TRASHED_MODES,
  type TrashedMode,
} from '@fila-ts/core';
import { type BaseRecord, type CrudFilter, useParsed, useTable } from '@refinedev/core';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { listPathMeta } from '../data/data-provider.ts';
import type { FilaHttpError } from '../data/errors.ts';
import { TRASHED_FILTER_FIELD } from '../data/list-query.ts';
import { FilaPanelContext, useFilaUrls } from '../panel/context.ts';
import { splitTableAndQueryBuilderFilters } from './query-builder-model.ts';
import {
  defaultTableQuery,
  readTableQuery,
  TABLE_QUERY_PARAMS,
  type TableQueryState,
  tableQueryKey,
  toCrudFilters,
  toCrudSorters,
  writeTableQuery,
} from './table-query.ts';

const whitelists = new WeakMap<AnyResource, Map<number | undefined, ResourceWhitelist>>();

/**
 * The resource's whitelist as the client can derive it (no Prisma metadata), cached per resource
 * and panel page cap (`maxPerPage`, docs/protocol.md §20.10: it bounds `whitelist.perPage`).
 */
export function clientWhitelist(resource: AnyResource, maxPerPage?: number): ResourceWhitelist {
  let byCap = whitelists.get(resource);
  if (!byCap) {
    byCap = new Map();
    whitelists.set(resource, byCap);
  }
  let whitelist = byCap.get(maxPerPage);
  if (!whitelist) {
    whitelist = deriveWhitelist(resource, undefined, { maxPerPage });
    byCap.set(maxPerPage, whitelist);
  }
  return whitelist;
}

/**
 * Refine merges every query parameter of the page into `meta` (`useMeta`), and `meta` is part of
 * the list's React Query key: without this, the key would depend on the URL as well as on the
 * table state. `undefined` values are left out of the key.
 */
const NEUTRAL_META = Object.fromEntries(TABLE_QUERY_PARAMS.map((param) => [param, undefined]));

/** Row ids are keyed by their string form (TanStack's row ids); the values keep their type. */
export type RowSelection = Readonly<Record<string, boolean>>;

export function rowKey(id: RecordId): string {
  return String(id);
}

function sameListPath(pathname: string, listPath: string): boolean {
  const trim = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path);
  return trim(pathname) === trim(listPath);
}

function currentState(
  resource: AnyResource,
  whitelist: ResourceWhitelist,
  page: number,
  perPage: number,
  sorters: readonly { field: string; order: string }[],
  filters: readonly CrudFilter[],
): TableQueryState {
  let search = '';
  let trashed: TrashedMode | undefined;
  const nodes: Filter[] = [];
  for (const filter of filters) {
    if ('field' in filter && filter.field === SEARCH_FILTER_FIELD) {
      search = typeof filter.value === 'string' ? filter.value : '';
    } else if ('field' in filter && filter.field === TRASHED_FILTER_FIELD) {
      if (
        resource.softDeletes &&
        typeof filter.value === 'string' &&
        (TRASHED_MODES as readonly string[]).includes(filter.value) &&
        filter.value !== 'without'
      ) {
        trashed = filter.value as TrashedMode;
      }
    } else {
      nodes.push(filter as Filter);
    }
  }
  // Drops Refine's dummy `value` of `null`/`nnull` and the query builder's UI `key`.
  const split = splitTableAndQueryBuilderFilters(resource, whitelist, normalizeFilters(nodes));
  const sort: Sort[] = sorters
    .filter((s) => s.order === 'asc' || s.order === 'desc')
    .map((s) => ({ field: s.field, order: s.order as Sort['order'] }));
  return {
    page,
    perPage,
    sort,
    search,
    filters: split.filters,
    ...(split.queryBuilder ? { queryBuilder: split.queryBuilder } : {}),
    ...(trashed ? { trashed } : {}),
  };
}

export interface UseResourceTableOptions {
  /**
   * Alternative API list endpoint relative to the panel API (e.g. `customers/12/relations/orders`,
   * WP2.5). Disables URL query syncing by default so embedded tables keep independent state.
   */
  readonly listPath?: string;
  /**
   * Sync pagination, sort, search and filters with the page's URL query string. Defaults to `true`
   * for standalone tables and `false` when `listPath` is set.
   */
  readonly syncWithUrl?: boolean;
}

/**
 * State and data of a resource table: Refine's `useTable` (with the resource named explicitly,
 * never `useResourceParams()`), synced with the URL in the protocol's query format (unless
 * `syncWithUrl` is `false` / `listPath` is set), and the row selection, which is reset whenever
 * the query changes (docs/protocol.md §10.3, F0 gate I5).
 */
export function useResourceTable(resource: AnyResource, options: UseResourceTableOptions = {}) {
  const { listPath, syncWithUrl = listPath === undefined } = options;
  const whitelist = clientWhitelist(resource, useContext(FilaPanelContext)?.maxPerPage);
  const urls = useFilaUrls();
  const routeListPath = urls.list(resource);

  // The URL's table state. In a page that Next keeps mounted but hidden, the router reports
  // another page's URL: it is only used on mount and by effects, which do not run while hidden.
  const { params } = useParsed();
  const rawUrlKey = TABLE_QUERY_PARAMS.map((name) => {
    const value = params?.[name];
    return typeof value === 'string' ? value : '';
  }).join('\u0000');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rawUrlKey` is the identity of `params`' table parameters.
  const urlState = useMemo(
    () => readTableQuery(params ?? {}, resource, whitelist),
    [rawUrlKey, resource, whitelist],
  );
  const urlKey = tableQueryKey(urlState, resource);
  const initialState = useMemo(
    () => (syncWithUrl ? urlState : defaultTableQuery(resource)),
    [syncWithUrl, urlState, resource],
  );
  const meta = useMemo(
    () =>
      listPath !== undefined
        ? { ...NEUTRAL_META, ...listPathMeta(listPath) }
        : { ...NEUTRAL_META, listPath: undefined },
    [listPath],
  );

  const table = useTable<BaseRecord, FilaHttpError>({
    resource: resource.name,
    // The URL is synced below (protocol format, `history.replaceState`); Refine's own sync writes
    // values unencoded (`&` in a search breaks the URL) and navigates on every change.
    syncWithLocation: false,
    pagination: { currentPage: initialState.page, pageSize: initialState.perPage, mode: 'server' },
    sorters: { initial: toCrudSorters(initialState.sort), mode: 'server' },
    filters: {
      initial: toCrudFilters(initialState, resource),
      defaultBehavior: 'replace',
      mode: 'server',
    },
    meta,
    errorNotification: false,
  });
  const {
    currentPage,
    pageSize,
    sorters,
    filters,
    setCurrentPage,
    setPageSize,
    setSorters,
    setFilters,
  } = table;

  const state = useMemo(
    () => currentState(resource, whitelist, currentPage, pageSize, sorters, filters),
    [resource, whitelist, currentPage, pageSize, sorters, filters],
  );
  const stateKey = tableQueryKey(state, resource);

  const setState = useCallback(
    (next: TableQueryState) => {
      setCurrentPage(next.page);
      setPageSize(next.perPage);
      setSorters(toCrudSorters(next.sort));
      setFilters(toCrudFilters(next, resource), 'replace');
    },
    [resource, setCurrentPage, setPageSize, setSorters, setFilters],
  );

  // State ↔ URL. `synced` is the key both last agreed on: a new state key is the user's change
  // (written to the URL), a new URL key with the same state is navigation (applied to the table).
  const synced = useRef<string | null>(null);
  const writeUrl = useCallback(
    (next: TableQueryState) => {
      if (!syncWithUrl || typeof window === 'undefined') return;
      const { location, history } = window;
      // Never rewrite another page's URL.
      if (!sameListPath(location.pathname, routeListPath)) return;
      const query = new URLSearchParams(location.search);
      for (const name of TABLE_QUERY_PARAMS) query.delete(name);
      for (const [name, value] of writeTableQuery(next, resource)) query.set(name, value);
      const search = query.toString();
      const target = `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
      if (target !== `${location.pathname}${location.search}${location.hash}`) {
        // Next's app router integrates `history.replaceState` (shallow: no server round trip, no
        // remount, `useSearchParams` follows), so typing in the search box keeps its focus.
        history.replaceState(history.state, '', target);
      }
    },
    [syncWithUrl, routeListPath, resource],
  );
  useEffect(() => {
    if (!syncWithUrl) return;
    if (synced.current === null || stateKey !== synced.current) {
      // Mount (canonicalizes a hand-edited URL: clamped page size, dropped filters) or a change
      // made in the table.
      synced.current = stateKey;
      writeUrl(state);
    } else if (urlKey !== synced.current) {
      // The router may still report a URL written before the latest change (fast typing): only a
      // URL that is the browser's current one is navigation.
      if (typeof window !== 'undefined') {
        // Another page's query parameters (a table reused outside its own route, or one that
        // is not hidden) are not this table's state (review WP1.5 I6).
        if (!sameListPath(window.location.pathname, routeListPath)) return;
        const live = readTableQuery(
          new URLSearchParams(window.location.search),
          resource,
          whitelist,
        );
        if (tableQueryKey(live, resource) !== urlKey) return;
      }
      synced.current = urlKey;
      setState(urlState);
      // A dirty link (page size past the maximum, unknown sort) shows the clamped state: rewrite it.
      writeUrl(urlState);
    }
  }, [
    syncWithUrl,
    stateKey,
    urlKey,
    state,
    urlState,
    writeUrl,
    setState,
    resource,
    whitelist,
    routeListPath,
  ]);

  // Selection: valid only for the query it was made in (page, size, sort, search, filters).
  const [selection, setSelectionState] = useState<{ key: string; rows: RowSelection }>({
    key: stateKey,
    rows: {},
  });
  if (selection.key !== stateKey) {
    // A new query discards the selection for good (going back to the previous page does not
    // bring it back). Adjusting state while rendering, as React recommends for derived resets.
    setSelectionState({ key: stateKey, rows: {} });
  }
  const rows = table.result.data;
  const rowSelection = useMemo<RowSelection>(() => {
    if (selection.key !== stateKey) return {};
    const visible = new Set(rows.map((row) => rowKey(row.id as RecordId)));
    const result: Record<string, boolean> = {};
    for (const [id, selected] of Object.entries(selection.rows)) {
      if (selected && visible.has(id)) result[id] = true;
    }
    return result;
  }, [selection, stateKey, rows]);
  const setRowSelection = useCallback(
    (next: RowSelection | ((previous: RowSelection) => RowSelection)) => {
      setSelectionState((previous) => {
        const base = previous.key === stateKey ? previous.rows : {};
        return { key: stateKey, rows: typeof next === 'function' ? next(base) : next };
      });
    },
    [stateKey],
  );
  const selectedIds = useMemo(
    () =>
      rows
        .map((row) => row.id as RecordId)
        .filter((id) => id !== undefined && rowSelection[rowKey(id)]),
    [rows, rowSelection],
  );

  // A page past the end (rows deleted, a stale link): go to the last page with rows.
  const total = table.result.total;
  useEffect(() => {
    if (total === undefined || table.tableQuery.isFetching) return;
    const last = Math.max(1, Math.ceil(total / pageSize));
    if (currentPage > last) setCurrentPage(last);
  }, [total, pageSize, currentPage, setCurrentPage, table.tableQuery.isFetching]);

  return {
    table,
    whitelist,
    state,
    stateKey,
    setState,
    rowSelection,
    setRowSelection,
    selectedIds,
    // Keeps the key: an empty selection of the current query, not a reset of the render.
    clearSelection: useCallback(
      () => setSelectionState((previous) => ({ key: previous.key, rows: {} })),
      [],
    ),
  };
}

export type ResourceTableController = ReturnType<typeof useResourceTable>;
