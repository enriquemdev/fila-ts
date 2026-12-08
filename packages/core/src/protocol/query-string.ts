/**
 * List query string (docs/protocol.md §4):
 *
 *   ?page=2&perPage=25&sort=-createdAt,name&search=ada&filters=<JSON array of Filter>&trashed=with
 *
 * `serializeListQuery` builds it on the client; `parseListQuery` validates it on the server (and on
 * the client, to check a query before sending it) against a resource's whitelist. The parser never
 * throws: every problem is reported in a 400 `invalid_query` body.
 */
import type { z } from 'zod';
import { err, ok, type Result } from '../result.ts';
import {
  addFieldError,
  type FieldErrors,
  type FilaErrorBody,
  invalidQueryError,
} from './errors.ts';
import { isEmptyFilterValue, normalizeFilters, SEARCH_FILTER_FIELD } from './filters.ts';
import {
  MAX_FILTER_DEPTH,
  MAX_FILTERS,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_IN_VALUES,
  MAX_PAGE,
  MAX_PER_PAGE,
  MAX_SEARCH_TERMS,
  MAX_SORTERS,
} from './limits.ts';
import {
  type FilterOperator,
  isFilterOperator,
  isLogicalOperator,
  type NumberKind,
} from './operators.ts';
import {
  type ListQuery,
  type ParsedCondition,
  type ParsedFilter,
  type ParsedListQuery,
  type ScalarValue,
  type Sort,
  TRASHED_MODES,
  type TrashedMode,
} from './types.ts';
import {
  protocolBoolean,
  protocolDate,
  protocolDateTime,
  protocolDecimal,
  protocolNumber,
  protocolString,
  splitSearchTerms,
} from './values.ts';
import type { ResourceWhitelist, WhitelistField } from './whitelist.ts';

/** The only query parameters of `GET /:resource`. Anything else is rejected. */
export const LIST_QUERY_PARAMS = [
  'page',
  'perPage',
  'sort',
  'search',
  'filters',
  'trashed',
] as const;
export type ListQueryParam = (typeof LIST_QUERY_PARAMS)[number];

/** `[{ field: 'createdAt', order: 'desc' }, { field: 'name', order: 'asc' }]` → `-createdAt,name`. */
export function formatSort(sort: readonly Sort[]): string {
  return sort.map(({ field, order }) => (order === 'desc' ? `-${field}` : field)).join(',');
}

/**
 * Builds the query string of a list request. Omitted parts are omitted from the URL (the server
 * applies its defaults). Filters are normalized with `normalizeFilters`, `search` is trimmed.
 * Parameters always come in the order page, perPage, sort, search, filters.
 */
export function serializeListQuery(query: ListQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.perPage !== undefined) params.set('perPage', String(query.perPage));
  if (query.sort?.length) params.set('sort', formatSort(query.sort));
  const search = query.search?.trim();
  if (search) params.set('search', search);
  const filters = normalizeFilters(query.filters ?? []);
  if (filters.length) params.set('filters', JSON.stringify(filters));
  if (query.trashed !== undefined && query.trashed !== 'without')
    params.set('trashed', query.trashed);
  return params;
}

/** A query string as `URLSearchParams`, or as the object a server framework parsed it into. */
export type QueryParams = URLSearchParams | Readonly<Record<string, unknown>>;

/** At most this many problems are reported for one request. */
const MAX_ISSUES = 20;

class Issues {
  readonly errors: FieldErrors = {};
  count = 0;
  first: string | undefined;

  add(key: string, message: string): void {
    this.count++;
    if (this.count > MAX_ISSUES) return;
    this.first ??= message;
    addFieldError(this.errors, key, message);
  }
}

/** Quotes a client-provided string for an error message, truncated. */
function quote(value: string): string {
  return JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}…` : value);
}

/**
 * Validates a list query string against a resource's whitelist (docs/protocol.md §4–§7): known
 * parameters only, each at most once; canonical `page`/`perPage` within limits; sortable fields;
 * filterable fields with operators and values valid for their type. Returns the normalized query
 * with defaults applied, or a 400 `invalid_query` body whose `errors` are keyed by parameter
 * (`sort`) or by path inside `filters` (`filters.0.value`).
 */
export function parseListQuery(
  params: QueryParams,
  whitelist: ResourceWhitelist,
): Result<ParsedListQuery, FilaErrorBody> {
  const issues = new Issues();
  const raw = readParams(params, issues);

  const page = raw.page === undefined ? 1 : parsePositiveInt(raw.page, MAX_PAGE, 'page', issues);
  const perPage =
    raw.perPage === undefined
      ? whitelist.perPage.default
      : parsePositiveInt(raw.perPage, whitelist.perPage.max ?? MAX_PER_PAGE, 'perPage', issues);
  const sort = raw.sort === undefined ? [] : parseSort(raw.sort, whitelist, issues);
  const search = raw.search === undefined ? undefined : parseSearch(raw.search, whitelist, issues);
  const filters = raw.filters === undefined ? [] : parseFilters(raw.filters, whitelist, issues);
  const trashed = parseTrashed(raw.trashed, whitelist, issues);

  if (issues.count > 0) {
    const more =
      issues.count > MAX_ISSUES ? ` (and ${issues.count - MAX_ISSUES} more problems)` : '';
    return err(invalidQueryError(issues.errors, `Invalid query: ${issues.first}${more}`));
  }
  return ok({
    page: page ?? 1,
    perPage: perPage ?? whitelist.perPage.default,
    sort,
    filters,
    ...(search ? { search: search.text } : {}),
    searchTerms: search?.terms ?? [],
    ...(whitelist.softDeletes ? { trashed: trashed ?? 'without' } : {}),
  });
}

/**
 * `trashed` (docs/protocol.md §18.2): `without` (default), `with` or `only`; only on resources
 * with soft deletes (elsewhere → 400, like any unknown parameter).
 */
function parseTrashed(
  raw: string | undefined,
  whitelist: ResourceWhitelist,
  issues: Issues,
): TrashedMode | undefined {
  if (raw === undefined) return undefined;
  if (!whitelist.softDeletes) {
    issues.add('trashed', 'This resource has no soft deletes');
    return undefined;
  }
  if (!(TRASHED_MODES as readonly string[]).includes(raw)) {
    issues.add('trashed', `Must be one of ${TRASHED_MODES.join(', ')}`);
    return undefined;
  }
  return raw as TrashedMode;
}

// ── parameters ──────────────────────────────────────────────────────────────────────────────────

type RawParams = Partial<Record<ListQueryParam, string>>;

function isListQueryParam(key: string): key is ListQueryParam {
  return (LIST_QUERY_PARAMS as readonly string[]).includes(key);
}

/** Known, single-valued, non-empty parameters. An empty value counts as absent. */
function readParams(params: QueryParams, issues: Issues): RawParams {
  const raw: RawParams = {};
  const accept = (key: string, values: readonly unknown[]) => {
    if (!isListQueryParam(key)) {
      issues.add(key, `Unknown query parameter. Allowed: ${LIST_QUERY_PARAMS.join(', ')}`);
      return;
    }
    if (values.length !== 1) {
      issues.add(key, 'Must appear at most once');
      return;
    }
    const [value] = values;
    if (typeof value !== 'string') {
      issues.add(key, 'Must be a single string value');
      return;
    }
    if (value !== '') raw[key] = value;
  };
  if (params instanceof URLSearchParams) {
    for (const key of new Set(params.keys())) accept(key, params.getAll(key));
  } else {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      accept(key, Array.isArray(value) ? value : [value]);
    }
  }
  return raw;
}

function parsePositiveInt(
  raw: string,
  max: number,
  key: string,
  issues: Issues,
): number | undefined {
  const value = /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : Number.NaN;
  if (value >= 1 && value <= max) return value;
  issues.add(key, `Must be an integer between 1 and ${max}`);
  return undefined;
}

const SORT_TOKEN = /^(-?)([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)$/;

function sortableFields(whitelist: ResourceWhitelist): string {
  const paths = [...whitelist.fields.values()].filter((f) => f.sortable).map((f) => f.path);
  return paths.length ? paths.join(', ') : '(none)';
}

function parseSort(raw: string, whitelist: ResourceWhitelist, issues: Issues): Sort[] {
  const tokens = raw.split(',');
  if (tokens.length > MAX_SORTERS) {
    issues.add('sort', `At most ${MAX_SORTERS} sort fields are allowed`);
    return [];
  }
  const sort: Sort[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const match = SORT_TOKEN.exec(token);
    if (!match) {
      issues.add('sort', `Invalid sort key ${quote(token)}: expected "field" or "-field"`);
      continue;
    }
    const field = match[2] ?? '';
    if (!whitelist.fields.get(field)?.sortable) {
      issues.add(
        'sort',
        `Sorting by ${quote(field)} is not allowed. Sortable fields: ${sortableFields(whitelist)}`,
      );
      continue;
    }
    if (seen.has(field)) {
      issues.add('sort', `Duplicate sort field ${quote(field)}`);
      continue;
    }
    seen.add(field);
    sort.push({ field, order: match[1] ? 'desc' : 'asc' });
  }
  return sort;
}

const searchSchema = protocolString();

function parseSearch(
  raw: string,
  whitelist: ResourceWhitelist,
  issues: Issues,
): { text: string; terms: string[] } | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (whitelist.search.fields.length === 0) {
    issues.add('search', 'This resource does not support search');
    return undefined;
  }
  const checked = searchSchema.safeParse(text);
  if (!checked.success) {
    issues.add('search', firstMessage(checked.error));
    return undefined;
  }
  const terms = splitSearchTerms(text, whitelist.search.splitTerms);
  if (terms.length > MAX_SEARCH_TERMS) {
    issues.add('search', `At most ${MAX_SEARCH_TERMS} search terms are allowed`);
    return undefined;
  }
  return { text, terms };
}

// ── filters ─────────────────────────────────────────────────────────────────────────────────────

interface FilterWalk {
  readonly whitelist: ResourceWhitelist;
  readonly issues: Issues;
  nodes: number;
  aborted: boolean;
}

function parseFilters(raw: string, whitelist: ResourceWhitelist, issues: Issues): ParsedFilter[] {
  if (raw.length > MAX_FILTERS_PARAM_LENGTH) {
    issues.add('filters', `Must have at most ${MAX_FILTERS_PARAM_LENGTH} characters`);
    return [];
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    issues.add('filters', 'Must be valid JSON');
    return [];
  }
  if (!Array.isArray(json)) {
    issues.add('filters', 'Must be a JSON array of filters');
    return [];
  }
  const walk: FilterWalk = { whitelist, issues, nodes: 0, aborted: false };
  return parseFilterList(json, 'filters', 1, walk);
}

function parseFilterList(
  nodes: readonly unknown[],
  path: string,
  depth: number,
  walk: FilterWalk,
): ParsedFilter[] {
  const result: ParsedFilter[] = [];
  for (const [index, node] of nodes.entries()) {
    if (walk.aborted) break;
    const parsed = parseFilterNode(node, `${path}.${index}`, depth, walk);
    if (parsed) result.push(parsed);
  }
  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkKeys(
  node: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  issues: Issues,
): boolean {
  const unknown = Object.keys(node).filter((key) => !allowed.includes(key));
  if (unknown.length === 0) return true;
  issues.add(path, `Unknown keys ${unknown.map(quote).join(', ')}. Allowed: ${allowed.join(', ')}`);
  return false;
}

function filterableFields(whitelist: ResourceWhitelist): string {
  const paths = [...whitelist.fields.values()].filter((f) => f.filterable).map((f) => f.path);
  return paths.length ? paths.join(', ') : '(none)';
}

function parseFilterNode(
  node: unknown,
  path: string,
  depth: number,
  walk: FilterWalk,
): ParsedFilter | undefined {
  const { issues, whitelist } = walk;
  if (depth > MAX_FILTER_DEPTH) {
    issues.add(path, `Filters can be nested at most ${MAX_FILTER_DEPTH} levels deep`);
    walk.aborted = true;
    return undefined;
  }
  if (++walk.nodes > MAX_FILTERS) {
    issues.add('filters', `At most ${MAX_FILTERS} conditions and groups are allowed`);
    walk.aborted = true;
    return undefined;
  }
  if (!isPlainObject(node)) {
    issues.add(path, 'Must be a filter object');
    return undefined;
  }
  const operator = node.operator;

  if (isLogicalOperator(operator)) {
    if (!checkKeys(node, ['operator', 'value', 'key'], path, issues)) return undefined;
    if (node.key !== undefined && typeof node.key !== 'string') {
      issues.add(`${path}.key`, 'Must be a string');
      return undefined;
    }
    if (!Array.isArray(node.value)) {
      issues.add(`${path}.value`, `An "${operator}" group needs an array of filters`);
      return undefined;
    }
    const children = parseFilterList(node.value, `${path}.value`, depth + 1, walk);
    return children.length ? { operator, value: children } : undefined;
  }

  if (!checkKeys(node, ['field', 'operator', 'value'], path, issues)) return undefined;
  const { field } = node;
  if (typeof field !== 'string') {
    issues.add(`${path}.field`, 'Must be a field name');
    return undefined;
  }
  if (field === SEARCH_FILTER_FIELD) {
    issues.add(
      `${path}.field`,
      `${quote(field)} is the search pseudo-field: send it as the "search" parameter`,
    );
    return undefined;
  }
  const spec = whitelist.fields.get(field);
  if (!spec?.filterable) {
    issues.add(
      `${path}.field`,
      `Filtering by ${quote(field)} is not allowed. Filterable fields: ${filterableFields(whitelist)}`,
    );
    return undefined;
  }
  if (!isFilterOperator(operator) || !spec.operators.includes(operator)) {
    const shown = typeof operator === 'string' ? quote(operator) : String(operator);
    issues.add(
      `${path}.operator`,
      `Operator ${shown} is not supported for ${quote(field)} (${spec.type}${spec.nullable ? ', nullable' : ''}). Supported operators: ${spec.operators.join(', ')}`,
    );
    return undefined;
  }
  return parseCondition(spec, operator, node.value, `${path}.value`, issues);
}

function parseCondition(
  spec: WhitelistField,
  operator: FilterOperator,
  value: unknown,
  path: string,
  issues: Issues,
): ParsedCondition | undefined {
  const field = spec.path;
  switch (operator) {
    case 'null':
    case 'nnull':
      return { field, operator };
    case 'in':
    case 'nin': {
      if (isEmptyFilterValue(value)) return undefined;
      if (!Array.isArray(value)) {
        issues.add(path, `"${operator}" needs an array of values`);
        return undefined;
      }
      if (value.length > MAX_IN_VALUES) {
        issues.add(path, `"${operator}" accepts at most ${MAX_IN_VALUES} values`);
        return undefined;
      }
      const values: ScalarValue[] = [];
      let valid = true;
      for (const [index, item] of value.entries()) {
        if (isEmptyFilterValue(item)) {
          issues.add(`${path}.${index}`, 'Empty values are not allowed in a list');
          valid = false;
          continue;
        }
        const parsed = parseScalar(spec, item, `${path}.${index}`, issues);
        if (parsed === undefined) valid = false;
        else values.push(parsed);
      }
      return valid ? { field, operator, value: values } : undefined;
    }
    case 'between': {
      if (isEmptyFilterValue(value)) return undefined;
      if (!Array.isArray(value) || value.length !== 2) {
        issues.add(path, '"between" needs a [from, to] array (use null for an open side)');
        return undefined;
      }
      const [from, to] = value.map((item, index) =>
        isEmptyFilterValue(item) ? null : parseScalar(spec, item, `${path}.${index}`, issues),
      );
      if (from === undefined || to === undefined) return undefined;
      if (from === null && to === null) return undefined;
      return { field, operator, value: [from ?? null, to ?? null] };
    }
    case 'contains':
    case 'ncontains':
    case 'startswith':
    case 'endswith': {
      if (isEmptyFilterValue(value)) return undefined;
      const parsed = stringValue.safeParse(value);
      if (!parsed.success) {
        issues.add(path, firstMessage(parsed.error));
        return undefined;
      }
      return { field, operator, value: parsed.data };
    }
    default: {
      if (isEmptyFilterValue(value)) return undefined;
      const parsed = parseScalar(spec, value, path, issues);
      return parsed === undefined ? undefined : { field, operator, value: parsed };
    }
  }
}

const stringValue = protocolString();
const dateValue = protocolDate();
const dateTimeValue = protocolDateTime();
const booleanValue = protocolBoolean();
const numberValues: Record<NumberKind, z.ZodType<number | string, unknown>> = {
  int: protocolNumber('int'),
  bigint: protocolNumber('bigint'),
  float: protocolNumber('float'),
  // Canonical string, never a JS number: Decimal filters must not lose precision (WP1.0 review I4).
  decimal: protocolDecimal(),
};

function firstMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Invalid value';
}

/** One non-empty value of the field's type, normalized (see `ParsedCondition`). */
function parseScalar(
  spec: WhitelistField,
  value: unknown,
  path: string,
  issues: Issues,
): ScalarValue | undefined {
  const fail = (message: string) => {
    issues.add(path, message);
    return undefined;
  };
  switch (spec.type) {
    case 'string': {
      if (typeof value !== 'string') return fail('Expected a string');
      const parsed = stringValue.safeParse(value);
      return parsed.success ? parsed.data : fail(firstMessage(parsed.error));
    }
    case 'number': {
      const parsed = numberValues[spec.numberKind ?? 'float'].safeParse(value);
      return parsed.success ? parsed.data : fail(firstMessage(parsed.error));
    }
    case 'boolean': {
      const parsed = booleanValue.safeParse(value);
      return parsed.success ? parsed.data : fail(firstMessage(parsed.error));
    }
    case 'date': {
      const parsed = dateValue.safeParse(value);
      return parsed.success ? parsed.data : fail(firstMessage(parsed.error));
    }
    case 'datetime': {
      if (dateValue.safeParse(value).success) return value as string;
      const parsed = dateTimeValue.safeParse(value);
      if (parsed.success) return new Date(parsed.data).toISOString();
      return fail(
        `Expected a date (YYYY-MM-DD, the whole UTC day) or ${firstMessage(parsed.error).replace(/^Expected an? /, 'a ')}`,
      );
    }
    case 'enum': {
      const values = spec.values ?? [];
      if (typeof value === 'string' && values.includes(value)) return value;
      return fail(`Expected one of: ${values.join(', ')}`);
    }
    case 'id': {
      const codec = spec.idCodec;
      if (!codec) return fail('This field cannot be filtered');
      const parsed = codec.filterSchema.safeParse(value);
      return parsed.success ? parsed.data : fail(firstMessage(parsed.error));
    }
  }
}
