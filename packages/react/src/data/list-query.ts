/**
 * Refine list parameters → the protocol's `ListQuery` (docs/protocol.md §4, §6, §10.1).
 * Pure functions, shared by `getList`, `getMany` and `custom`.
 */
import {
  type AnyResource,
  extractSearchFilter,
  type Filter,
  isFilterOperator,
  isLogicalOperator,
  type ListQuery,
  MAX_PAGE,
  MAX_PER_PAGE,
  MAX_SEARCH_TERMS,
  MAX_STRING_LENGTH,
  type Sort,
  splitSearchTerms,
} from '@fila-ts/core';
import type { CrudFilter, CrudSort, Pagination } from '@refinedev/core';
import { clientError } from './errors.ts';

export interface ToListQueryParams {
  pagination?: Pagination;
  sorters?: readonly CrudSort[];
  filters?: readonly CrudFilter[];
}

export interface ResolvedListQuery {
  query: ListQuery;
  /**
   * Refine asked for every record (`pagination.mode` `off` or `client`). The protocol has no
   * unpaginated mode: the provider asks for one page of `MAX_PER_PAGE` and fails if `total` is
   * larger (N7).
   */
  unpaginated: boolean;
}

/**
 * Builds the protocol query for a Refine list request:
 * - `server` pagination → `page`/`perPage`, clamped to `1…MAX_PAGE` / `1…MAX_PER_PAGE`;
 *   `off`/`client` → `page=1&perPage=MAX_PER_PAGE` (`unpaginated`);
 * - sorters de-duplicated by field (the server rejects repeated keys);
 * - the `$search` pseudo-filter moved to `search`, trimmed and bounded to `MAX_STRING_LENGTH`
 *   characters and `MAX_SEARCH_TERMS` terms (when the resource splits terms, the default);
 * - filters checked to use only protocol operators (anything else is an `invalid_request` error
 *   instead of a server 400), then normalized by `serializeListQuery`.
 */
export function toListQuery(
  { pagination, sorters, filters }: ToListQueryParams,
  resource?: AnyResource,
): ResolvedListQuery {
  const unpaginated = pagination?.mode === 'off' || pagination?.mode === 'client';
  const page = unpaginated ? 1 : clampInt(pagination?.currentPage, 1, MAX_PAGE, 1);
  const perPage = unpaginated
    ? MAX_PER_PAGE
    : pagination?.pageSize === undefined
      ? undefined
      : clampInt(pagination.pageSize, 1, MAX_PER_PAGE, MAX_PER_PAGE);

  const sort = toSort(sorters ?? []);
  const extracted = extractSearchFilter(toFilters(filters ?? []));
  const search =
    extracted.search === undefined
      ? undefined
      : boundSearch(extracted.search, resource?.table.splitSearchTerms ?? true);

  const query: ListQuery = {
    page,
    ...(perPage === undefined ? {} : { perPage }),
    ...(sort.length ? { sort } : {}),
    ...(search ? { search } : {}),
    ...(extracted.filters.length ? { filters: extracted.filters } : {}),
  };
  return { query, unpaginated };
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function toSort(sorters: readonly CrudSort[]): Sort[] {
  const seen = new Set<string>();
  const sort: Sort[] = [];
  for (const { field, order } of sorters) {
    if (seen.has(field)) continue;
    seen.add(field);
    sort.push({ field, order: order === 'desc' ? 'desc' : 'asc' });
  }
  return sort;
}

/** Refine `CrudFilter`s → protocol `Filter`s, rejecting operators the protocol does not have. */
export function toFilters(filters: readonly CrudFilter[], path = 'filters'): Filter[] {
  return filters.map((filter, index): Filter => {
    const at = `${path}.${index}`;
    if (isLogicalOperator(filter.operator)) {
      const children = Array.isArray(filter.value) ? (filter.value as CrudFilter[]) : [];
      return {
        operator: filter.operator,
        value: toFilters(children, `${at}.value`),
        ...('key' in filter && filter.key !== undefined ? { key: filter.key } : {}),
      };
    }
    if (!isFilterOperator(filter.operator)) {
      throw clientError(
        'invalid_request',
        `Filter operator "${String(filter.operator)}" (${at}) is not part of the fila-ts protocol`,
      );
    }
    const field = 'field' in filter ? filter.field : undefined;
    return { field: String(field), operator: filter.operator, value: filter.value };
  });
}

/**
 * Bounds a search string the way the server checks it (docs/protocol.md §6): at most
 * `MAX_STRING_LENGTH` characters (never splitting a surrogate pair) and, when terms are split, at
 * most `MAX_SEARCH_TERMS` terms (the first ones win). Returns `undefined` when nothing is left.
 */
export function boundSearch(raw: string, splitTerms: boolean): string | undefined {
  let text = raw.trim();
  if (text.length > MAX_STRING_LENGTH) {
    text = text.slice(0, MAX_STRING_LENGTH);
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    text = text.trim();
  }
  if (splitTerms) {
    const terms = splitSearchTerms(text, true);
    if (terms.length > MAX_SEARCH_TERMS) text = terms.slice(0, MAX_SEARCH_TERMS).join(' ');
  }
  return text || undefined;
}
