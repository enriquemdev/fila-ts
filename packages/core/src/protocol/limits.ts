/**
 * Hard limits of the admin protocol (docs/protocol.md §7). The server rejects anything beyond them
 * with 400 `invalid_query` (query string) or 422 `validation` (body); clients use the same constants
 * to bound their UI (page-size selector, multi-selects, bulk selection) and to validate before sending.
 */

/** Rows per page when a list request has no `perPage`. */
export const DEFAULT_PER_PAGE = 10;
/** Page sizes offered by a table unless its resource overrides `table.perPageOptions`. */
export const DEFAULT_PER_PAGE_OPTIONS: readonly number[] = Object.freeze([10, 25, 50, 100]);
/** Largest `perPage` a list request may ask for. There is no "all records" mode. */
export const MAX_PER_PAGE = 100;
/** Largest `page` (bounds the SQL offset to `(MAX_PAGE - 1) * MAX_PER_PAGE` rows). */
export const MAX_PAGE = 100_000;
/** Sort fields per request (`sort=a,-b,c`). */
export const MAX_SORTERS = 3;
/** Nodes (conditions + `and`/`or` groups) in one `filters` tree. */
export const MAX_FILTERS = 50;
/** Nesting depth of `filters`: top-level entries are depth 1, each enclosing group adds 1. */
export const MAX_FILTER_DEPTH = 3;
/** Values in one `in` / `nin` condition. */
export const MAX_IN_VALUES = 100;
/** Ids in one bulk request. Equal to `MAX_PER_PAGE`: a bulk selection is one page at most. */
export const MAX_BULK_IDS = MAX_PER_PAGE;
/** Characters in a string filter value and in `search`. */
export const MAX_STRING_LENGTH = 255;
/** Words in `search` when the resource splits search terms. */
export const MAX_SEARCH_TERMS = 8;
/** Characters of the raw `filters` JSON parameter (checked before parsing it). */
export const MAX_FILTERS_PARAM_LENGTH = 10_000;
/** Options returned by one `options/:relation` request. */
export const MAX_OPTIONS = 50;
/** Characters of a `string` id (see `stringId()`). */
export const MAX_ID_LENGTH = 255;

/** Prisma `Int` / Postgres `integer` range: `int` ids and integer filter values must fit in it. */
export const INT32_MIN = -2_147_483_648;
export const INT32_MAX = 2_147_483_647;

/**
 * Calendar range accepted for dates and date-times (UTC). Postgres has no year 0, and values outside
 * this range would fail in the database (a 500) instead of being rejected as a bad request.
 */
export const MIN_DATE = '0001-01-01';
export const MAX_DATE = '9999-12-31';

/** Results per resource in a global search (docs/protocol.md §17), unless the resource sets one. */
export const DEFAULT_GLOBAL_SEARCH_LIMIT = 5;
/** Upper bound of a resource's `globalSearch.limit`. */
export const MAX_GLOBAL_SEARCH_LIMIT = 20;
/** Maximum character length of a global search result's `title` and each `details` value (server truncates). */
export const MAX_GLOBAL_SEARCH_DETAIL_LENGTH = MAX_STRING_LENGTH * 4;
/** Ids in one bulk action request (same as bulk delete). */
export const MAX_ACTION_IDS = MAX_BULK_IDS;
