/**
 * Query compiler (WP1.1): a `ParsedListQuery` (already validated by core's `parseListQuery`) →
 * Prisma arguments, following docs/protocol.md §4–§6 exactly. Pure: no database, no Nest.
 *
 * Defense in depth: the compiler never trusts its input either. Every path is looked up in the
 * whitelist's `Map`s, every operator is checked against the field's operators and every value
 * against the field's type; anything unexpected throws `QueryCompileError` (a server bug, never a
 * client error: `parseListQuery` answers 400 before the compiler runs).
 */
import {
  escapeLike,
  getFieldMeta,
  getModelMeta,
  isParsedGroup,
  MAX_PAGE,
  MAX_PER_PAGE,
  MAX_STRING_LENGTH,
  type ModelMetadata,
  type ParsedCondition,
  type ParsedFilter,
  type ParsedListQuery,
  parseTemporal,
  protocolDate,
  protocolString,
  type ResourceWhitelist,
  type ScalarValue,
  type Sort,
  type TemporalValue,
  type WhitelistField,
} from '@fila-ts/core';
import type { CompiledListQuery, OrderByInput, SelectInput, WhereInput } from './types.ts';

/** The input broke an invariant `parseListQuery` guarantees: a bug, answer 500. */
export class QueryCompileError extends Error {
  override readonly name = 'QueryCompileError';
}

/** Where a whitelisted path lives in the database. */
interface PathInfo {
  readonly field: WhitelistField;
  /** Relation field (`customer` in `customer.name`); absent for the resource's own fields. */
  readonly relation?: string;
  /** Scalar field: the path itself, or the part after the relation. */
  readonly attribute: string;
  /** The relation is optional (nullable foreign key): no related record reads as NULL. */
  readonly relationOptional: boolean;
  /** The scalar column itself is nullable. */
  readonly attributeNullable: boolean;
}

export interface ListQueryOptions {
  /**
   * The resource's `scope` for the current user (docs/protocol.md §11.2), ANDed with everything
   * else. `undefined` = no restriction.
   */
  readonly scope?: WhereInput | undefined;
}

/**
 * Compiles list queries for one resource. Create it once per resource at startup: it cross-checks
 * the whitelist with the Prisma metadata and throws `QueryCompileError` on any mismatch.
 */
export interface ListQueryCompiler {
  readonly whitelist: ResourceWhitelist;
  /** The `select` of every record the resource returns (list, get, create, update, delete). */
  readonly select: SelectInput;
  /** `findMany` + `count` arguments for `GET /:resource`. */
  list(query: ParsedListQuery, options?: ListQueryOptions): CompiledListQuery;
  /** Filters (ANDed) and search terms → `where`, without scope. */
  where(filters: readonly ParsedFilter[], searchTerms?: readonly string[]): WhereInput;
  /** `sort` (or `defaultSort` when empty) + the `id` tie-breaker. */
  orderBy(sort: readonly Sort[]): OrderByInput[];
}

/** Matches no row (`in: []` compiles to `1=0`). */
const MATCH_NOTHING: WhereInput = Object.freeze({ id: Object.freeze({ in: Object.freeze([]) }) });

export function createListQueryCompiler(
  whitelist: ResourceWhitelist,
  metadata: ModelMetadata,
): ListQueryCompiler {
  const paths = resolvePaths(whitelist, metadata);
  const select = compileSelect(whitelist);

  const info = (path: string): PathInfo => {
    const found = paths.get(path);
    if (!found) throw new QueryCompileError(`"${path}" is not in the whitelist`);
    return found;
  };

  const where = (filters: readonly ParsedFilter[], searchTerms: readonly string[] = []) => {
    const parts: WhereInput[] = [];
    for (const filter of filters) {
      const compiled = compileFilter(filter, info, 1);
      if (compiled) parts.push(compiled);
    }
    const search = compileSearch(searchTerms, whitelist, info);
    if (search) parts.push(search);
    return and(parts);
  };

  const orderBy = (sort: readonly Sort[]): OrderByInput[] => {
    const keys = sort.length > 0 ? sort : whitelist.defaultSort;
    const result: OrderByInput[] = [];
    const seen = new Set<string>();
    for (const { field, order } of keys) {
      const path = info(field);
      if (!path.field.sortable) throw new QueryCompileError(`"${field}" is not sortable`);
      if (order !== 'asc' && order !== 'desc') {
        throw new QueryCompileError(`Invalid sort order for "${field}"`);
      }
      if (seen.has(field)) throw new QueryCompileError(`Duplicate sort key "${field}"`);
      seen.add(field);
      result.push(
        path.relation
          ? { [path.relation]: { [path.attribute]: order } }
          : { [path.attribute]: order },
      );
    }
    // Stable pagination (protocol §4): `id asc` breaks ties unless the client already sorts by id.
    if (!seen.has(whitelist.id.field)) result.push({ [whitelist.id.field]: 'asc' });
    return result;
  };

  return Object.freeze({
    whitelist,
    select,
    where,
    orderBy,
    list(query: ParsedListQuery, options: ListQueryOptions = {}): CompiledListQuery {
      checkPagination(query.page, query.perPage);
      if (options.scope !== undefined) assertWhere(options.scope, 'scope');
      const scoped = and([
        ...(options.scope ? [options.scope] : []),
        where(query.filters, query.searchTerms),
      ]);
      return {
        findMany: {
          where: scoped,
          orderBy: orderBy(query.sort),
          skip: (query.page - 1) * query.perPage,
          take: query.perPage,
          select,
        },
        count: { where: scoped },
      };
    },
  });
}

/**
 * One-off form of `createListQueryCompiler(whitelist, metadata).list(query, { scope })`. Servers
 * should build the compiler once per resource instead.
 */
export function compileListQuery(
  query: ParsedListQuery,
  whitelist: ResourceWhitelist,
  options: ListQueryOptions & { readonly metadata: ModelMetadata },
): CompiledListQuery {
  return createListQueryCompiler(whitelist, options.metadata).list(query, options);
}

/**
 * `select` for a resource's records (docs/protocol.md §2): exactly the record schema's keys
 * (`whitelist.select`), plus each `belongsTo` relation with its `select` (`id`, title and the
 * attributes columns show).
 */
export function compileSelect(whitelist: ResourceWhitelist): SelectInput {
  const select: Record<string, true | { select: SelectInput }> = {};
  for (const key of whitelist.select) define(select, key, true);
  for (const [name, relation] of whitelist.relations) {
    if (Object.hasOwn(select, name)) {
      throw new QueryCompileError(`Relation "${name}" collides with a record field`);
    }
    const nested: Record<string, true> = {};
    for (const key of relation.select) define(nested, key, true);
    define(select, name, { select: nested });
  }
  return select;
}

/**
 * ANDs `where` fragments, skipping `undefined` and empty ones. `{}` matches everything. Each
 * fragment is checked like a scope (`assertWhere`), so a bad scope fails closed instead of being
 * dropped.
 */
export function andWhere(...parts: readonly (WhereInput | undefined)[]): WhereInput {
  const defined = parts.filter((part): part is WhereInput => part !== undefined);
  for (const part of defined) assertWhere(part, 'where fragment');
  return and(defined);
}

/**
 * Fails closed on a `where` built by server code (a resource's `scope`, docs/protocol.md §11.2)
 * that Prisma would silently widen (WP1.1 review B1):
 * - an `undefined` value at any depth: Prisma drops the key, so `{ tenantId: user.tenantId }` with
 *   no tenant matches every row;
 * - anything but a plain object at the top or as a nested object: a Promise (a forgotten `await`)
 *   or a class instance has no enumerable keys and would match everything;
 * - functions and symbols.
 * Leaves may be strings, numbers, booleans, `null`, bigints and value objects Prisma accepts
 * (`Date`, `Decimal`, `Uint8Array`); arrays are checked element by element.
 */
export function assertWhere(where: unknown, what = 'scope'): asserts where is WhereInput {
  if (!isPlainObject(where)) {
    throw new QueryCompileError(`${what} must be a plain object (got ${describeValue(where)})`);
  }
  checkWhereValue(where, what, new Set());
}

function checkWhereValue(value: unknown, path: string, seen: Set<object>): void {
  if (value === undefined) {
    throw new QueryCompileError(
      `${path} is undefined (Prisma would ignore it and widen the query)`,
    );
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new QueryCompileError(`${path} is a ${typeof value}`);
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) throw new QueryCompileError(`${path} is circular`);
  if (typeof (value as { then?: unknown }).then === 'function') {
    throw new QueryCompileError(`${path} is a Promise (missing await?)`);
  }
  if (Array.isArray(value)) {
    seen.add(value);
    for (const [index, item] of value.entries()) checkWhereValue(item, `${path}[${index}]`, seen);
    seen.delete(value);
    return;
  }
  if (!isPlainObject(value)) return; // Date, Decimal, Uint8Array…: a scalar for Prisma.
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') throw new QueryCompileError(`${path} has a symbol key`);
    checkWhereValue((value as Record<string, unknown>)[key], `${path}.${key}`, seen);
  }
  seen.delete(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value !== 'object') return typeof value;
  return Object.getPrototypeOf(value)?.constructor?.name ?? 'an object';
}

/**
 * `search` semantics (docs/protocol.md §6) on a model's own string fields: every term must match
 * some field (`contains`, literal, case-insensitive). For `options/:relation?search=` on the
 * target's `searchFields`. Returns `undefined` without terms. The caller guarantees the fields are
 * whitelisted string columns.
 */
export function compileSearchWhere(
  terms: readonly string[],
  fields: readonly string[],
): WhereInput | undefined {
  if (terms.length === 0) return undefined;
  if (fields.length === 0) throw new QueryCompileError('Search needs at least one field');
  return and(
    terms.map((term) => {
      checkString(term, 'search term');
      return or(
        fields.map((field) => ({
          [field]: { contains: escapeLike(term), mode: 'insensitive' },
        })),
      );
    }),
  );
}

// ── internals ──

function resolvePaths(
  whitelist: ResourceWhitelist,
  metadata: ModelMetadata,
): Map<string, PathInfo> {
  const model = getModelMeta(metadata, whitelist.model);
  if (!model) throw new QueryCompileError(`Model ${whitelist.model} is not in the metadata`);
  const paths = new Map<string, PathInfo>();
  for (const [path, field] of whitelist.fields) {
    if (field.path !== path) throw new QueryCompileError(`Whitelist key "${path}" ≠ field path`);
    const dot = path.indexOf('.');
    let info: PathInfo;
    if (dot < 0) {
      const meta = getFieldMeta(model, path);
      if (!meta || (meta.kind !== 'scalar' && meta.kind !== 'enum') || meta.isList) {
        throw new QueryCompileError(`${whitelist.model}.${path} is not a scalar field`);
      }
      info = {
        field,
        attribute: path,
        relationOptional: false,
        attributeNullable: !meta.isRequired,
      };
    } else {
      const relationName = path.slice(0, dot);
      const attribute = path.slice(dot + 1);
      const relation = whitelist.relations.get(relationName);
      if (!relation || field.relation !== relationName) {
        throw new QueryCompileError(`"${path}" goes through an unknown relation`);
      }
      const relationMeta = getFieldMeta(model, relationName);
      const target = getModelMeta(metadata, relation.model);
      const meta = target ? getFieldMeta(target, attribute) : undefined;
      if (
        relationMeta?.kind !== 'object' ||
        relationMeta.isList ||
        relationMeta.type !== relation.model
      ) {
        throw new QueryCompileError(`${whitelist.model}.${relationName} is not a to-one relation`);
      }
      if (!meta || (meta.kind !== 'scalar' && meta.kind !== 'enum') || meta.isList) {
        throw new QueryCompileError(`${relation.model}.${attribute} is not a scalar field`);
      }
      info = {
        field,
        relation: relationName,
        attribute,
        relationOptional: !relationMeta.isRequired,
        attributeNullable: !meta.isRequired,
      };
    }
    if (field.nullable !== (info.relationOptional || info.attributeNullable)) {
      throw new QueryCompileError(
        `"${path}": the whitelist says ${field.nullable ? '' : 'not '}nullable, the metadata disagrees`,
      );
    }
    paths.set(path, info);
  }
  for (const path of whitelist.search.fields) {
    const info = paths.get(path);
    if (!info?.field.searchable || info.field.type !== 'string') {
      throw new QueryCompileError(`Search field "${path}" is not a searchable string`);
    }
  }
  return paths;
}

function checkPagination(page: number, perPage: number): void {
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    throw new QueryCompileError(`Invalid page ${page}`);
  }
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > MAX_PER_PAGE) {
    throw new QueryCompileError(`Invalid perPage ${perPage}`);
  }
}

function compileFilter(
  filter: ParsedFilter,
  info: (path: string) => PathInfo,
  depth: number,
): WhereInput | undefined {
  if (isParsedGroup(filter)) {
    if (depth > 8) throw new QueryCompileError('Filter groups nested too deep');
    if (filter.value.length === 0) throw new QueryCompileError('Empty filter group');
    const children = filter.value.map((child) => compileFilter(child, info, depth + 1));
    if (filter.operator === 'and') {
      return and(children.filter((child): child is WhereInput => child !== undefined));
    }
    // `undefined` means "no restriction": an OR with one always-true branch matches everything.
    if (children.some((child) => child === undefined)) return undefined;
    return or(children as WhereInput[]);
  }
  return compileCondition(filter, info(filter.field));
}

/** One condition → `where`, or `undefined` when it matches every row (`nin: []`). */
function compileCondition(condition: ParsedCondition, path: PathInfo): WhereInput | undefined {
  const { field } = path;
  if (!field.filterable || !field.operators.includes(condition.operator)) {
    throw new QueryCompileError(
      `Operator "${condition.operator}" is not allowed on "${field.path}"`,
    );
  }
  switch (condition.operator) {
    case 'null':
      return isNull(path);
    case 'nnull':
      return isNotNull(path);
    case 'eq':
      return positive(path, equalsFilter(field, condition.value));
    case 'ne':
      return negative(path, equalsFilter(field, condition.value));
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte':
      return positive(path, rangeFilter(field, condition.operator, condition.value));
    case 'between': {
      const [from, to] = condition.value;
      if (from === null && to === null) throw new QueryCompileError('"between" with no bounds');
      return positive(path, betweenFilter(field, from, to));
    }
    case 'in':
      // protocol §5.2: `in: []` matches nothing.
      if (condition.value.length === 0) return MATCH_NOTHING;
      return positive(path, inFilter(field, condition.value));
    case 'nin':
      // `nin: []` matches everything (NULLs included).
      if (condition.value.length === 0) return undefined;
      return negative(path, inFilter(field, condition.value));
    case 'contains':
    case 'startswith':
    case 'endswith':
      return positive(path, textFilter(field, condition.operator, condition.value));
    case 'ncontains':
      return negative(path, textFilter(field, 'contains', condition.value));
    default:
      throw new QueryCompileError(
        `Unknown operator "${(condition as { operator: string }).operator}"`,
      );
  }
}

type ScalarFilter = Readonly<Record<string, unknown>>;

/** The condition on the column, wrapped in `{ relation: { is: … } }` for relation paths. */
function positive(path: PathInfo, filter: ScalarFilter): WhereInput {
  const own = { [path.attribute]: filter };
  return path.relation ? { [path.relation]: { is: own } } : own;
}

/**
 * Negative operators (`ne`, `nin`, `ncontains`) also match NULL (protocol §5.4): a NULL column or,
 * through an optional relation, no related record. `NOT` alone would drop those rows (SQL's
 * three-valued logic: `NOT (NULL ILIKE 'x')` is NULL), so the NULL cases are explicit branches.
 */
function negative(path: PathInfo, filter: ScalarFilter): WhereInput {
  const branches: WhereInput[] = [{ NOT: positive(path, filter) }, ...nullBranches(path)];
  return branches.length === 1 ? (branches[0] as WhereInput) : { OR: branches };
}

function isNull(path: PathInfo): WhereInput {
  const branches = nullBranches(path);
  if (branches.length === 0) throw new QueryCompileError(`"${path.field.path}" is not nullable`);
  return branches.length === 1 ? (branches[0] as WhereInput) : { OR: branches };
}

function isNotNull(path: PathInfo): WhereInput {
  if (!path.relationOptional && !path.attributeNullable) {
    throw new QueryCompileError(`"${path.field.path}" is not nullable`);
  }
  if (!path.relation) return { [path.attribute]: { not: null } };
  // A related record exists and, if the column is nullable, it is not NULL.
  return path.attributeNullable
    ? { [path.relation]: { is: { [path.attribute]: { not: null } } } }
    : { [path.relation]: { isNot: null } };
}

/** The ways a path reads as NULL. Prisma rejects `null` on required columns and relations. */
function nullBranches(path: PathInfo): WhereInput[] {
  const branches: WhereInput[] = [];
  if (path.attributeNullable) branches.push(positive(path, NULL_FILTER));
  if (path.relation && path.relationOptional) branches.push({ [path.relation]: { is: null } });
  return branches;
}

const NULL_FILTER: ScalarFilter = Object.freeze({ equals: null });

function insensitive(filter: Record<string, unknown>): ScalarFilter {
  return { ...filter, mode: 'insensitive' };
}

/** Last instant representable with a 4-digit year (MAX_DATE's end). */
const MAX_INSTANT = new Date('9999-12-31T23:59:59.999Z');

/**
 * Upper bound "before the end of day `d`": `lt end(d)`, except for MAX_DATE, whose end (year 10000)
 * does not fit in an ISO date: `lte` its last millisecond instead.
 */
function beforeDayEnd(temporal: Extract<TemporalValue, { kind: 'day' }>): ScalarFilter {
  return temporal.end > MAX_INSTANT ? { lte: MAX_INSTANT } : { lt: temporal.end };
}

/** Lower bound "after day `d`" (`≥ end(d)`), with the same MAX_DATE rule. */
function afterDayEnd(temporal: Extract<TemporalValue, { kind: 'day' }>): ScalarFilter {
  return temporal.end > MAX_INSTANT ? { gt: MAX_INSTANT } : { gte: temporal.end };
}

function equalsFilter(field: WhitelistField, value: ScalarValue): ScalarFilter {
  switch (field.type) {
    case 'string':
      // Prisma compiles a case-insensitive `equals` to ILIKE: escape it (protocol §5.6).
      return insensitive({ equals: escapeLike(checkString(value, field.path)) });
    case 'date':
    case 'datetime': {
      const temporal = checkTemporal(field, value);
      return temporal.kind === 'day'
        ? { gte: temporal.start, ...beforeDayEnd(temporal) }
        : { equals: temporal.at };
    }
    default:
      return { equals: checkScalar(field, value) };
  }
}

function rangeFilter(
  field: WhitelistField,
  operator: 'lt' | 'lte' | 'gt' | 'gte',
  value: ScalarValue,
): ScalarFilter {
  if (field.type === 'date' || field.type === 'datetime') {
    const temporal = checkTemporal(field, value);
    if (temporal.kind === 'instant') return { [operator]: temporal.at };
    // A day is [start, end) (protocol §5.3).
    switch (operator) {
      case 'lt':
        return { lt: temporal.start };
      case 'lte':
        return beforeDayEnd(temporal);
      case 'gt':
        return afterDayEnd(temporal);
      case 'gte':
        return { gte: temporal.start };
    }
  }
  if (field.type !== 'number') {
    throw new QueryCompileError(`"${operator}" needs a number or date field`);
  }
  return { [operator]: checkScalar(field, value) };
}

function betweenFilter(
  field: WhitelistField,
  from: ScalarValue | null,
  to: ScalarValue | null,
): ScalarFilter {
  const filter: Record<string, unknown> = {};
  if (field.type === 'date' || field.type === 'datetime') {
    if (from !== null) {
      const start = checkTemporal(field, from);
      filter.gte = start.kind === 'day' ? start.start : start.at;
    }
    if (to !== null) {
      const end = checkTemporal(field, to);
      if (end.kind === 'day') Object.assign(filter, beforeDayEnd(end));
      else filter.lte = end.at;
    }
    return filter;
  }
  if (field.type !== 'number')
    throw new QueryCompileError('"between" needs a number or date field');
  if (from !== null) filter.gte = checkScalar(field, from);
  if (to !== null) filter.lte = checkScalar(field, to);
  return filter;
}

function inFilter(field: WhitelistField, values: readonly ScalarValue[]): ScalarFilter {
  // No escaping: Prisma compiles it to `LOWER(col) IN (LOWER($1), …)`, without patterns (§5.6).
  if (field.type === 'string') {
    return insensitive({ in: values.map((value) => checkString(value, field.path)) });
  }
  return { in: values.map((value) => checkScalar(field, value)) };
}

const TEXT_KEYS = { contains: 'contains', startswith: 'startsWith', endswith: 'endsWith' } as const;

function textFilter(
  field: WhitelistField,
  operator: keyof typeof TEXT_KEYS,
  value: ScalarValue,
): ScalarFilter {
  if (field.type !== 'string') throw new QueryCompileError(`"${operator}" needs a string field`);
  return insensitive({ [TEXT_KEYS[operator]]: escapeLike(checkString(value, field.path)) });
}

function compileSearch(
  terms: readonly string[],
  whitelist: ResourceWhitelist,
  info: (path: string) => PathInfo,
): WhereInput | undefined {
  if (terms.length === 0) return undefined;
  const fields = whitelist.search.fields.map(info);
  if (fields.length === 0) throw new QueryCompileError('This resource has no searchable fields');
  // Every term must match some searchable field (AND of ORs, protocol §6).
  return and(
    terms.map((term) => {
      const pattern = escapeLike(checkString(term, 'search term'));
      return or(fields.map((path) => positive(path, insensitive({ contains: pattern }))));
    }),
  );
}

function and(parts: readonly WhereInput[]): WhereInput {
  // `{ AND: [...] }` fragments are flattened: same meaning, shallower queries.
  const nonEmpty = parts
    .flatMap((part) => {
      const keys = Object.keys(part);
      return keys.length === 1 && keys[0] === 'AND' && Array.isArray(part.AND)
        ? (part.AND as WhereInput[])
        : [part];
    })
    .filter((part) => Object.keys(part).length > 0);
  if (nonEmpty.length === 0) return {};
  if (nonEmpty.length === 1) return nonEmpty[0] as WhereInput;
  return { AND: nonEmpty };
}

function or(parts: readonly WhereInput[]): WhereInput {
  // An empty fragment matches everything, and so does an OR containing it.
  if (parts.some((part) => Object.keys(part).length === 0)) return {};
  return parts.length === 1 ? (parts[0] as WhereInput) : { OR: parts };
}

// ── value checks (defense in depth; `parseListQuery` already normalized them) ──

const DECIMAL = /^-?(?:0|[1-9]\d{0,19})(?:\.\d{0,19}[1-9])?$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const dateSchema = protocolDate();
// The same check as `parseListQuery` (zod counts code points, not UTF-16 units): a value the
// parser accepts must never make the compiler throw (WP1.1 review I2: 128 emoji → 500).
const stringSchema = protocolString({ max: MAX_STRING_LENGTH });

function checkString(value: unknown, what: string): string {
  if (typeof value !== 'string' || !stringSchema.safeParse(value).success) {
    throw new QueryCompileError(`Invalid string value for ${what}`);
  }
  return value;
}

function checkTemporal(field: WhitelistField, value: ScalarValue): TemporalValue {
  if (typeof value !== 'string') throw new QueryCompileError(`Invalid date for "${field.path}"`);
  if (dateSchema.safeParse(value).success) return parseTemporal(value);
  if (field.type === 'datetime' && ISO_INSTANT.test(value)) {
    const temporal = parseTemporal(value);
    if (temporal.kind === 'instant' && temporal.at.toISOString() === value) return temporal;
  }
  throw new QueryCompileError(`Invalid ${field.type} value for "${field.path}"`);
}

function checkScalar(field: WhitelistField, value: ScalarValue): ScalarValue {
  const fail = () => {
    throw new QueryCompileError(`Invalid ${field.type} value for "${field.path}"`);
  };
  switch (field.type) {
    case 'string':
      return checkString(value, field.path);
    case 'number':
      if (field.numberKind === 'decimal') {
        // Canonical decimal string, passed to Prisma as is (no float rounding, WP1.0 review I4).
        if (typeof value !== 'string' || !DECIMAL.test(value) || value === '-0') fail();
        return value;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) fail();
      if (field.numberKind !== 'float' && !Number.isSafeInteger(value)) fail();
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') fail();
      return value;
    case 'enum':
      if (typeof value !== 'string' || !field.values?.includes(value)) fail();
      return value;
    case 'id': {
      if (!field.idCodec?.schema.safeParse(value).success) fail();
      return value;
    }
    default:
      return fail();
  }
}

/** Assigns an own property, whatever the key. */
function define<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
