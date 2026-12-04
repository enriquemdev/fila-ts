import { isLogicalOperator } from './operators.ts';
import type { Filter, LogicalFilter } from './types.ts';

/**
 * Pseudo-field that carries the table's global search inside Refine's filter state (so it syncs to
 * the URL and resets the page like any filter). The data provider moves it to `search=` with
 * `extractSearchFilter`; in `filters` it is rejected. It starts with `$`, so it can never collide
 * with a field name (Prisma names match `[A-Za-z][A-Za-z0-9_]*`).
 */
export const SEARCH_FILTER_FIELD = '$search';

/** `undefined`, `null` and `''` mean "no value": the condition is ignored (docs/protocol.md §5.2). */
export function isEmptyFilterValue(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * Drops what the server would ignore anyway, so URLs stay short and both ends agree:
 * conditions with an empty value (except `null`/`nnull`, whose value is ignored), `between` with
 * both bounds empty, and `and`/`or` groups left empty. Groups lose their UI-only `key`; `null`/
 * `nnull` lose their value. `in: []` is kept: it means "match nothing" (and `nin: []` "everything").
 */
export function normalizeFilters(filters: readonly Filter[]): Filter[] {
  const result: Filter[] = [];
  for (const filter of filters) {
    const normalized = normalizeFilter(filter);
    if (normalized) result.push(normalized);
  }
  return result;
}

function normalizeFilter(filter: Filter): Filter | undefined {
  if (isLogicalOperator(filter.operator)) {
    const children = normalizeFilters(
      Array.isArray(filter.value) ? (filter.value as Filter[]) : [],
    );
    return children.length ? { operator: filter.operator, value: children } : undefined;
  }
  const { field, operator, value } = filter as LogicalFilter;
  if (operator === 'null' || operator === 'nnull') return { field, operator };
  if (isEmptyFilterValue(value)) return undefined;
  if (operator === 'between' && Array.isArray(value) && value.every(isEmptyFilterValue)) {
    return undefined;
  }
  return { field, operator, value };
}

/**
 * Takes the top-level `$search` condition(s) out of a filter list (Refine's table state) and returns
 * the search string (trimmed; the last non-empty one wins) and the remaining filters.
 */
export function extractSearchFilter(filters: readonly Filter[]): {
  search?: string;
  filters: Filter[];
} {
  let search: string | undefined;
  const rest: Filter[] = [];
  for (const filter of filters) {
    if ('field' in filter && filter.field === SEARCH_FILTER_FIELD) {
      const value = typeof filter.value === 'string' ? filter.value.trim() : '';
      if (value) search = value;
    } else {
      rest.push(filter);
    }
  }
  return search === undefined ? { filters: rest } : { search, filters: rest };
}
