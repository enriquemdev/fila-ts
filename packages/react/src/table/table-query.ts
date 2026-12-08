/**
 * The state of a resource table (page, page size, sort, search, filter values) and its URL form.
 *
 * The URL uses the protocol's own list query (`?page=2&perPage=25&sort=-createdAt&search=ada&
 * filters=[…]`, docs/protocol.md §4): readable, encoded with `URLSearchParams`, and checked with
 * core's `parseListQuery` against the resource's whitelist, as the server would. Reading is
 * tolerant (a hand-edited or stale link never leaves the table stuck on a 400): each part that is
 * invalid falls back to its default, `perPage` is clamped to the page cap (`whitelist.perPage.max`,
 * else `MAX_PER_PAGE`; review WP1.3 I2, docs/protocol.md §20.10) and
 * filters that no declared table filter produces are dropped.
 */
import {
  type AnyResource,
  type ConditionalFilter,
  type Filter,
  MAX_FILTERS,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_PAGE,
  MAX_PER_PAGE,
  MAX_SORTERS,
  parseListQuery,
  type ResourceWhitelist,
  SEARCH_FILTER_FIELD,
  type Sort,
  serializeListQuery,
  type TrashedMode,
} from '@fila-ts/core';
import type { CrudFilter, CrudSort } from '@refinedev/core';
import { boundSearch, TRASHED_FILTER_FIELD } from '../data/list-query.ts';
import { type FilterCondition, type TableFilterValues, toFilterConditions } from './filters.ts';
import {
  boundCombinedFilters,
  splitTableAndQueryBuilderFilters,
  toRefineQueryBuilderFilter,
} from './query-builder-model.ts';

export { boundSearchInput } from './bound-input.ts';

export interface TableQueryState {
  /** 1-based. */
  readonly page: number;
  readonly perPage: number;
  /** Explicit sort; empty = the resource's `defaultSort` (applied by the server). */
  readonly sort: readonly Sort[];
  /** What the search box holds (trimmed when sent). */
  readonly search: string;
  /** Values of the active filters, by filter key. */
  readonly filters: TableFilterValues;
  /**
   * The query builder's tree (`table.queryBuilder`, WP2.8): one root `and`/`or` group sent as a
   * top-level filter next to the declared filters' conditions. Absent = not filtering.
   */
  readonly queryBuilder?: ConditionalFilter | undefined;
  /**
   * Soft-delete trash mode (`without` | `with` | `only`, WP2.6, docs/protocol.md §18.2). Absent =
   * `without` (default: active records only). Only meaningful when `resource.softDeletes` is set.
   */
  readonly trashed?: TrashedMode | undefined;
}

/** The URL parameters a table owns; any other query parameter is left alone. */
export const TABLE_QUERY_PARAMS = [
  'page',
  'perPage',
  'sort',
  'search',
  'filters',
  'trashed',
] as const;

/** Query parameters as Refine's router parses them (`useParsed().params`) or `URLSearchParams`. */
export type TableQueryParams = URLSearchParams | Readonly<Record<string, unknown>>;

function readParam(params: TableQueryParams, name: string): string | undefined {
  const value = params instanceof URLSearchParams ? params.get(name) : params[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function readInt(raw: string | undefined, max: number): number | undefined {
  if (raw === undefined || !/^\d{1,15}$/.test(raw)) return undefined;
  const value = Number(raw);
  return value >= 1 ? Math.min(value, max) : undefined;
}

/**
 * The search as the server accepts it (docs/protocol.md §6) and the data provider sends it:
 * trimmed, no NUL, at most `MAX_STRING_LENGTH` code points and `MAX_SEARCH_TERMS` terms. The URL
 * and the request are written from this, so they never disagree (review WP1.5 I2).
 */
export function boundTableSearch(value: string, splitTerms: boolean): string {
  return boundSearch(value, splitTerms) ?? '';
}

export function defaultTableQuery(resource: AnyResource): TableQueryState {
  return { page: 1, perPage: resource.table.defaultPerPage, sort: [], search: '', filters: {} };
}

/** Reads the table state from the URL, falling back to defaults part by part (never throws). */
export function readTableQuery(
  params: TableQueryParams,
  resource: AnyResource,
  whitelist: ResourceWhitelist,
): TableQueryState {
  const defaults = defaultTableQuery(resource);
  const page = readInt(readParam(params, 'page'), MAX_PAGE) ?? defaults.page;
  const perPage =
    readInt(readParam(params, 'perPage'), whitelist.perPage.max ?? MAX_PER_PAGE) ??
    defaults.perPage;

  const sort: Sort[] = [];
  for (const part of (readParam(params, 'sort') ?? '').split(',')) {
    if (!part || sort.length >= MAX_SORTERS) continue;
    const parsed = parseListQuery({ sort: part }, whitelist);
    const first = parsed.ok ? parsed.value.sort[0] : undefined;
    if (first && !sort.some((s) => s.field === first.field)) sort.push(first);
  }

  const rawSearch = readParam(params, 'search');
  const search =
    rawSearch !== undefined && resource.table.search.length > 0
      ? boundTableSearch(rawSearch, resource.table.splitSearchTerms)
      : '';

  const conditions: Filter[] = [];
  const rawFilters = readParam(params, 'filters');
  if (rawFilters !== undefined && rawFilters.length <= MAX_FILTERS_PARAM_LENGTH) {
    let list: unknown;
    try {
      list = JSON.parse(rawFilters);
    } catch {
      list = undefined;
    }
    if (Array.isArray(list)) {
      for (const item of list) {
        if (conditions.length >= MAX_FILTERS) break;
        if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
        const parsed = parseListQuery({ filters: JSON.stringify([item]) }, whitelist);
        if (parsed.ok) conditions.push(...(parsed.value.filters as Filter[]));
      }
    }
  }

  let trashed: TrashedMode | undefined;
  const rawTrashed = readParam(params, 'trashed');
  if (rawTrashed !== undefined && whitelist.softDeletes) {
    const parsedTrashed = parseListQuery({ trashed: rawTrashed }, whitelist);
    if (
      parsedTrashed.ok &&
      parsedTrashed.value.trashed &&
      parsedTrashed.value.trashed !== 'without'
    ) {
      trashed = parsedTrashed.value.trashed;
    }
  }

  const split = splitTableAndQueryBuilderFilters(resource, whitelist, conditions);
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

/**
 * The declared filters' conditions plus the query builder's group, bounded together so the
 * request never passes the protocol's limits (docs/protocol.md §7, Gate F1 Gemini I4).
 */
function boundedFilterState(
  state: TableQueryState,
  resource: AnyResource,
): { conditions: FilterCondition[]; queryBuilder: ConditionalFilter | undefined } {
  const bounded = boundCombinedFilters(resource.table.filters, state.filters, state.queryBuilder);
  return {
    conditions: toFilterConditions(resource.table.filters, bounded.filters),
    queryBuilder: resource.table.queryBuilder.length > 0 ? bounded.queryBuilder : undefined,
  };
}

/**
 * The URL parameters of a table state, in the protocol's order, without the defaults (page 1, the
 * resource's page size, no sort, no search, no filters): a table in its default state has no query.
 */
export function writeTableQuery(state: TableQueryState, resource: AnyResource): URLSearchParams {
  const search = boundTableSearch(state.search, resource.table.splitSearchTerms);
  const { conditions, queryBuilder } = boundedFilterState(state, resource);
  const filters: Filter[] = [...(conditions as Filter[]), ...(queryBuilder ? [queryBuilder] : [])];
  const trashed =
    resource.softDeletes && state.trashed && state.trashed !== 'without'
      ? state.trashed
      : undefined;
  return serializeListQuery({
    ...(state.page !== 1 ? { page: state.page } : {}),
    ...(state.perPage !== resource.table.defaultPerPage ? { perPage: state.perPage } : {}),
    ...(state.sort.length ? { sort: state.sort } : {}),
    ...(search ? { search } : {}),
    ...(filters.length ? { filters } : {}),
    ...(trashed ? { trashed } : {}),
  });
}

/** A stable string for a table state: equal states, equal keys. */
export function tableQueryKey(state: TableQueryState, resource: AnyResource): string {
  return writeTableQuery(state, resource).toString();
}

/**
 * Refine's filter state for a table state: the declared filters' conditions plus the `$search` and
 * `$trashed` pseudo-filters. `null`/`nnull` carry a dummy `value: true`: Refine's `setFilters`
 * drops conditions without a value, and the protocol ignores the value of those operators (§5.2).
 */
export function toCrudFilters(state: TableQueryState, resource: AnyResource): CrudFilter[] {
  const { conditions, queryBuilder } = boundedFilterState(state, resource);
  const filters: CrudFilter[] = conditions.map(
    (condition: FilterCondition) =>
      (condition.operator === 'null' || condition.operator === 'nnull'
        ? { ...condition, value: true }
        : condition) as CrudFilter,
  );
  if (queryBuilder) filters.push(toRefineQueryBuilderFilter(queryBuilder) as CrudFilter);
  const search = boundTableSearch(state.search, resource.table.splitSearchTerms);
  if (search) filters.push({ field: SEARCH_FILTER_FIELD, operator: 'contains', value: search });
  if (resource.softDeletes && state.trashed && state.trashed !== 'without') {
    filters.push({ field: TRASHED_FILTER_FIELD, operator: 'eq', value: state.trashed });
  }
  return filters;
}

export function toCrudSorters(sort: readonly Sort[]): CrudSort[] {
  return sort.map(({ field, order }) => ({ field, order }));
}

function sameSort(a: readonly Sort[], b: readonly Sort[]): boolean {
  return (
    a.length === b.length && a.every((s, i) => s.field === b[i]?.field && s.order === b[i]?.order)
  );
}

/**
 * Next sort when a column header is clicked: asc → desc → back to the resource's default (a column
 * that sorts descending by default goes asc → default). Landing on the default sort is no explicit
 * sort: a `?sort=` equal to the default would look the same and refetch for nothing.
 */
export function nextSort(
  field: string,
  explicit: readonly Sort[],
  defaults: readonly Sort[],
): Sort[] {
  // A sort that is the default one (hand-written link) is "no explicit sort".
  const current = sameSort(explicit, defaults) ? [] : explicit;
  const own = current.find((sort) => sort.field === field);
  let next: Sort[];
  if (own) {
    next = own.order === 'asc' ? [{ field, order: 'desc' }] : [];
  } else if (current.length === 0) {
    const byDefault = defaults.find((sort) => sort.field === field);
    next = [{ field, order: byDefault && byDefault.order === 'asc' ? 'desc' : 'asc' }];
  } else {
    next = [{ field, order: 'asc' }];
  }
  return sameSort(next, defaults) ? [] : next;
}
