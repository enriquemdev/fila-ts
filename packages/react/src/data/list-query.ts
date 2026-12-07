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
  MAX_SORTERS,
  MAX_STRING_LENGTH,
  resolveMaxPerPage,
  SEARCH_FILTER_FIELD,
  type Sort,
  splitSearchTerms,
  TRASHED_MODES,
  type TrashedMode,
} from '@fila-ts/core';
import type { CrudFilter, CrudSort, Pagination } from '@refinedev/core';
import { clientError } from './errors.ts';

/**
 * Refine pseudo-filter field carrying the soft-delete `trashed` mode (`without` | `with` | `only`,
 * docs/protocol.md §18.2). Starts with `$` so it never collides with a Prisma field name.
 */
export const TRASHED_FILTER_FIELD = '$trashed';

export interface ToListQueryParams {
  pagination?: Pagination;
  sorters?: readonly CrudSort[];
  filters?: readonly CrudFilter[];
}

export interface ListQueryWarning {
  /** Stable key used to deduplicate repeated warnings per provider instance. */
  readonly key: string;
  /** Human-readable development warning explaining what was dropped or bounded. */
  readonly message: string;
}

export interface ResolvedListQuery {
  query: ListQuery;
  /**
   * Refine asked for every record (`pagination.mode` `off` or `client`). The protocol has no
   * unpaginated mode: the provider asks for one page of the page cap and fails if `total` is
   * larger (N7).
   */
  unpaginated: boolean;
  /** Items dropped or sanitized on the client to stay within the protocol (dev warnings). */
  warnings: readonly ListQueryWarning[];
}

const SORT_FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/**
 * Builds the protocol query for a Refine list request:
 * - `server` pagination → `page`/`perPage`, clamped to `1…MAX_PAGE` / `1…` the page cap (the
 *   resource's `table.maxPerPage`, else `panelMaxPerPage`, else `MAX_PER_PAGE`, §20.10);
 *   `off`/`client` → `page=1&perPage=<cap>` (`unpaginated`). Note (WP1.3 review I2):
 *   clamping here is only a safety net so requests stay valid; views (e.g. `ResourceTable`) must
 *   also clamp their own `pageSize`/`currentPage` state so pagination counts stay in sync.
 * - sorters de-duplicated by field, filtered to the resource's sortable fields when `resource` is
 *   provided, and capped at `MAX_SORTERS` (first ones win);
 * - the `$search` pseudo-filter moved to `search`, NUL-stripped, omitted when `resource` has no
 *   searchable fields, and bounded to `MAX_STRING_LENGTH` Unicode code points and
 *   `MAX_SEARCH_TERMS` terms (when the resource splits terms, the default);
 * - filter conditions without a string `field` (and nested `$search` inside logical groups) are
 *   dropped; operators outside the protocol throw `invalid_request` instead of a server 400.
 */
export function toListQuery(
  { pagination, sorters, filters }: ToListQueryParams,
  resource?: AnyResource,
  /** The panel's page cap (docs/protocol.md §20.10); the resource's `table.maxPerPage` wins. */
  panelMaxPerPage?: number,
): ResolvedListQuery {
  const warnings: ListQueryWarning[] = [];
  const maxPerPage = resource
    ? resolveMaxPerPage(resource, panelMaxPerPage)
    : (panelMaxPerPage ?? MAX_PER_PAGE);
  const unpaginated = pagination?.mode === 'off' || pagination?.mode === 'client';
  const page = unpaginated ? 1 : clampInt(pagination?.currentPage, 1, MAX_PAGE, 1);
  const perPage = unpaginated
    ? maxPerPage
    : pagination?.pageSize === undefined
      ? undefined
      : clampInt(pagination.pageSize, 1, maxPerPage, maxPerPage);

  const sortableFields = resource ? sortableFieldsOf(resource) : undefined;
  const sort = toSort(sorters ?? [], { sortableFields, warnings });
  const rawFilters = toFilters(filters ?? [], 'filters', { depth: 1, warnings });

  let trashed: TrashedMode | undefined;
  const withoutTrashed: Filter[] = [];
  for (const filter of rawFilters) {
    if ('field' in filter && filter.field === TRASHED_FILTER_FIELD) {
      if (resource && !resource.softDeletes) {
        warnings.push({
          key: 'trashed-unsupported',
          message: `Resource "${resource.name}" has no soft deletes; dropped "${TRASHED_FILTER_FIELD}"`,
        });
      } else if (
        typeof filter.value === 'string' &&
        (TRASHED_MODES as readonly string[]).includes(filter.value)
      ) {
        trashed = filter.value as TrashedMode;
      } else {
        warnings.push({
          key: 'trashed-invalid',
          message: `Invalid "${TRASHED_FILTER_FIELD}" value "${String(filter.value)}"; expected ${TRASHED_MODES.join(', ')}`,
        });
      }
      continue;
    }
    withoutTrashed.push(filter);
  }

  const sanitizedForSearch = withoutTrashed.map((filter) => {
    if (
      'field' in filter &&
      filter.field === SEARCH_FILTER_FIELD &&
      typeof filter.value === 'string' &&
      filter.value.includes('\u0000')
    ) {
      warnings.push({
        key: 'search-nul',
        message: `Stripped NUL characters from "${SEARCH_FILTER_FIELD}"`,
      });
      return { ...filter, value: filter.value.replaceAll('\u0000', '') };
    }
    return filter;
  });

  const extracted = extractSearchFilter(sanitizedForSearch);
  let search: string | undefined;
  if (extracted.search !== undefined) {
    if (resource && resource.table.search.length === 0) {
      warnings.push({
        key: 'search-unsupported',
        message: `Resource "${resource.name}" has no searchable fields; dropped "${SEARCH_FILTER_FIELD}"`,
      });
    } else {
      search = boundSearchInternal(
        extracted.search,
        resource?.table.splitSearchTerms ?? true,
        warnings,
      );
    }
  }

  const query: ListQuery = {
    page,
    ...(perPage === undefined ? {} : { perPage }),
    ...(sort.length ? { sort } : {}),
    ...(search ? { search } : {}),
    ...(extracted.filters.length ? { filters: extracted.filters } : {}),
    ...(trashed && trashed !== 'without' ? { trashed } : {}),
  };
  return { query, unpaginated, warnings };
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function sortableFieldsOf(resource: AnyResource): ReadonlySet<string> {
  const fields = new Set<string>();
  for (const column of resource.table.columns) {
    if (column.sortable) fields.add(column.field);
  }
  for (const sort of resource.table.defaultSort) {
    fields.add(sort.field);
  }
  return fields;
}

export interface ToSortOptions {
  /** Allowed sortable field paths (when known from the resource definition). */
  sortableFields?: ReadonlySet<string>;
  /** Optional sink collecting dev warnings for dropped sorters. */
  warnings?: ListQueryWarning[];
}

export function toSort(sorters: readonly CrudSort[], options: ToSortOptions = {}): Sort[] {
  const { sortableFields, warnings } = options;
  const seen = new Set<string>();
  const sort: Sort[] = [];
  for (const item of sorters) {
    if (!item || typeof item !== 'object') {
      warnings?.push({ key: 'sort-invalid', message: 'Dropped invalid sorter entry' });
      continue;
    }
    const { field, order } = item;
    if (typeof field !== 'string' || !SORT_FIELD_PATTERN.test(field)) {
      warnings?.push({
        key: `sort-invalid:${String(field)}`,
        message: `Invalid sort field "${String(field)}"; dropped from sort`,
      });
      continue;
    }
    if (sortableFields && !sortableFields.has(field)) {
      warnings?.push({
        key: `sort-not-allowed:${field}`,
        message: `Sorting by "${field}" is not allowed; dropped from sort`,
      });
      continue;
    }
    if (seen.has(field)) {
      warnings?.push({
        key: `sort-duplicate:${field}`,
        message: `Duplicate sort field "${field}" dropped`,
      });
      continue;
    }
    if (sort.length >= MAX_SORTERS) {
      warnings?.push({
        key: 'sort-limit',
        message: `At most ${MAX_SORTERS} sort fields are allowed; extra sorters dropped`,
      });
      continue;
    }
    seen.add(field);
    sort.push({ field, order: order === 'desc' ? 'desc' : 'asc' });
  }
  return sort;
}

export interface ToFiltersOptions {
  depth?: number;
  warnings?: ListQueryWarning[];
}

/**
 * Refine `CrudFilter`s → protocol `Filter`s. Drops conditions missing a string `field` (and nested
 * `$search` inside logical groups); rejects operators outside the protocol with `invalid_request`.
 */
export function toFilters(
  filters: readonly CrudFilter[],
  path = 'filters',
  options: ToFiltersOptions = {},
): Filter[] {
  const depth = options.depth ?? 1;
  const { warnings } = options;
  const result: Filter[] = [];
  for (let index = 0; index < filters.length; index++) {
    const filter = filters[index];
    const at = `${path}.${index}`;
    if (!filter || typeof filter !== 'object') {
      warnings?.push({
        key: 'filter-invalid',
        message: `Dropped invalid filter entry (${at})`,
      });
      continue;
    }
    if (isLogicalOperator(filter.operator)) {
      const children = Array.isArray(filter.value) ? (filter.value as CrudFilter[]) : [];
      result.push({
        operator: filter.operator,
        value: toFilters(children, `${at}.value`, { depth: depth + 1, warnings }),
        ...('key' in filter && typeof filter.key === 'string' ? { key: filter.key } : {}),
      });
      continue;
    }
    if (!isFilterOperator(filter.operator)) {
      throw clientError(
        'invalid_request',
        `Filter operator "${String(filter.operator)}" (${at}) is not part of the fila-ts protocol`,
      );
    }
    const field = 'field' in filter ? filter.field : undefined;
    if (typeof field !== 'string' || field.trim() === '') {
      warnings?.push({
        key: 'filter-missing-field',
        message: `Dropped filter condition without a "field" (${at})`,
      });
      continue;
    }
    if ((field === SEARCH_FILTER_FIELD || field === TRASHED_FILTER_FIELD) && depth > 1) {
      warnings?.push({
        key: field === SEARCH_FILTER_FIELD ? 'filter-nested-search' : 'filter-nested-trashed',
        message: `Dropped "${field}" nested inside a logical group (${at})`,
      });
      continue;
    }
    result.push({ field, operator: filter.operator, value: filter.value });
  }
  return result;
}

/**
 * Truncates `text` to at most `max` Unicode code points (matching `protocolString()` in Zod 4),
 * never splitting a surrogate pair.
 */
export function truncateCodePoints(
  text: string,
  max: number,
): { value: string; truncated: boolean } {
  let count = 0;
  let index = 0;
  for (const char of text) {
    if (count === max) return { value: text.slice(0, index), truncated: true };
    count++;
    index += char.length;
  }
  return { value: text, truncated: false };
}

/**
 * Strips NUL (`\u0000`) characters, trims whitespace, and bounds `raw` to `MAX_STRING_LENGTH`
 * Unicode code points. Shared by list search and relation options search.
 */
export function sanitizeSearchText(raw: string): {
  text: string;
  hadNul: boolean;
  truncated: boolean;
} {
  const stripped = raw.replaceAll('\u0000', '');
  const hadNul = stripped.length !== raw.length;
  const trimmed = stripped.trim();
  const { value, truncated } = truncateCodePoints(trimmed, MAX_STRING_LENGTH);
  return { text: value.trim(), hadNul, truncated };
}

function boundSearchInternal(
  raw: string,
  splitTerms: boolean,
  warnings?: ListQueryWarning[],
): string | undefined {
  const { text: sanitized, hadNul, truncated } = sanitizeSearchText(raw);
  if (hadNul) {
    warnings?.push({
      key: 'search-nul',
      message: `Stripped NUL characters from "${SEARCH_FILTER_FIELD}"`,
    });
  }
  if (truncated) {
    warnings?.push({
      key: 'search-length',
      message: `Truncated "${SEARCH_FILTER_FIELD}" to ${MAX_STRING_LENGTH} characters`,
    });
  }
  let text = sanitized;
  if (splitTerms && text) {
    const terms = splitSearchTerms(text, true);
    if (terms.length > MAX_SEARCH_TERMS) {
      warnings?.push({
        key: 'search-terms',
        message: `Truncated "${SEARCH_FILTER_FIELD}" to ${MAX_SEARCH_TERMS} terms`,
      });
      text = terms.slice(0, MAX_SEARCH_TERMS).join(' ');
    }
  }
  return text || undefined;
}

/**
 * Bounds a search string the way the server checks it (docs/protocol.md §6): strips NUL characters,
 * caps at `MAX_STRING_LENGTH` Unicode code points and, when terms are split, at most
 * `MAX_SEARCH_TERMS` terms (the first ones win). Returns `undefined` when nothing is left.
 */
export function boundSearch(raw: string, splitTerms: boolean): string | undefined {
  return boundSearchInternal(raw, splitTerms);
}
