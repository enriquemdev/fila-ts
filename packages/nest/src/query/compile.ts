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
  type FieldMeta,
  getFieldMeta,
  getModelMeta,
  isParsedGroup,
  MAX_IN_VALUES,
  MAX_OPTIONS,
  MAX_PAGE,
  MAX_PER_PAGE,
  MAX_STRING_LENGTH,
  type ModelMeta,
  type ModelMetadata,
  type ParsedCondition,
  type ParsedFilter,
  type ParsedListQuery,
  type ParsedOptionsQuery,
  parseTemporal,
  protocolDate,
  protocolString,
  type RecordId,
  type RelationOption,
  ResourceDefinitionError,
  type ResourceWhitelist,
  type ScalarValue,
  type Sort,
  type TemporalValue,
  TRASHED_MODES,
  type TrashedMode,
  type WhitelistField,
  type WhitelistRelation,
  type WhitelistSoftDeletes,
} from '@fila-ts/core';
import { isDecimalLike } from '../prisma/serialize.ts';
import type {
  CompiledGlobalSearchQuery,
  CompiledListQuery,
  CompiledOptionsQuery,
  OrderByInput,
  SelectInput,
  WhereInput,
} from './types.ts';

/**
 * The input broke an invariant `parseListQuery` guarantees: a bug, answer 500 (never sent to the
 * client). Startup problems are `ResourceDefinitionError`s instead (WP1.1 review I7).
 */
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
 * the whitelist with the Prisma metadata and throws one `ResourceDefinitionError` listing every
 * mismatch (unknown or non-scalar fields, nullability, `select` keys that are not columns, string
 * operators on non-text native types…).
 */
export interface ListQueryCompiler {
  readonly whitelist: ResourceWhitelist;
  /** The `select` of every record the resource returns (list, get, create, update, delete). */
  readonly select: SelectInput;
  /** `findMany` + `count` arguments for `GET /:resource`. */
  list(query: ParsedListQuery, options?: ListQueryOptions): CompiledListQuery;
  /** `findMany` arguments for `GET /_search` (docs/protocol.md §17); excludes trashed records. */
  globalSearch(terms: readonly string[], options?: ListQueryOptions): CompiledGlobalSearchQuery;
  /** Filters (ANDed) and search terms → `where`, without scope. */
  where(filters: readonly ParsedFilter[], searchTerms?: readonly string[]): WhereInput;
  /** `sort` (or `defaultSort` when empty) + the `id` tie-breaker. */
  orderBy(sort: readonly Sort[]): OrderByInput[];
  /** The keys of `orderBy(sort)`, in order: `sort` (or `defaultSort`) + the `id` tie-breaker. */
  sortKeys(sort: readonly Sort[]): Sort[];
  /**
   * Keyset ("seek") condition of the CSV export (docs/protocol.md §20.5): the rows strictly after
   * the one whose raw database values `cursor(path)` returns, in `orderBy(sort)` order, with the
   * protocol's NULL order (last in `asc`, first in `desc`; a missing relation is NULL). Booleans
   * compare as `false < true` and enums by `options.enumOrder(path)`, which MUST be the database's
   * order (`pg_enum`, see export/keyset-safety.ts); the schema's declaration order is only the
   * fallback (Prisma has no `gt` for them). Only exact cursors give exact batches: the caller
   * checks the keys first (review WP2.10 S1/S2).
   */
  after(
    sort: readonly Sort[],
    cursor: (path: string) => unknown,
    options?: AfterOptions,
  ): WhereInput;
}

export interface AfterOptions {
  /** The database's order of an enum key (by sort path); default: the schema's order. */
  readonly enumOrder?: (path: string) => readonly string[] | undefined;
}

/** Matches no row (`in: []` compiles to `1=0`). */
const MATCH_NOTHING: WhereInput = Object.freeze({ id: Object.freeze({ in: Object.freeze([]) }) });

export function createListQueryCompiler(
  whitelist: ResourceWhitelist,
  metadata: ModelMetadata,
): ListQueryCompiler {
  const issues: string[] = [];
  const paths = resolvePaths(whitelist, metadata, issues);
  const select = selectFor(whitelist, metadata, issues);
  if (issues.length > 0)
    throw new ResourceDefinitionError(whitelist.resource, [...new Set(issues)]);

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

  const sortKeys = (sort: readonly Sort[]): Sort[] => {
    const keys = [...(sort.length > 0 ? sort : whitelist.defaultSort)];
    if (!keys.some((key) => key.field === whitelist.id.field)) {
      keys.push({ field: whitelist.id.field, order: 'asc' });
    }
    return keys;
  };

  const after = (
    sort: readonly Sort[],
    cursor: (path: string) => unknown,
    options: AfterOptions = {},
  ): WhereInput => {
    const branches: WhereInput[] = [];
    const equal: WhereInput[] = [];
    for (const { field, order } of sortKeys(sort)) {
      const path = info(field);
      const raw = cursor(field);
      const value = raw === undefined ? null : raw;
      if (value === null && !path.field.nullable) {
        throw new QueryCompileError(`The cursor has no value for "${field}"`);
      }
      const strictly = strictlyAfter(path, order, value, options.enumOrder?.(field));
      if (strictly) branches.push(and([...equal, strictly]));
      equal.push(value === null ? isNull(path) : positive(path, { equals: value }));
    }
    return branches.length > 0 ? or(branches) : MATCH_NOTHING;
  };

  return Object.freeze({
    whitelist,
    select,
    where,
    orderBy,
    sortKeys,
    after,
    list(query: ParsedListQuery, options: ListQueryOptions = {}): CompiledListQuery {
      checkPagination(query.page, query.perPage, whitelist.perPage.max);
      if (options.scope !== undefined) assertWhere(options.scope, 'scope');
      const trash = compileTrashed(whitelist, query.trashed);
      const scoped = and([
        ...(options.scope ? [options.scope] : []),
        ...(trash ? [trash] : []),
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
    globalSearch(
      terms: readonly string[],
      options: ListQueryOptions = {},
    ): CompiledGlobalSearchQuery {
      const searchSpec = whitelist.globalSearch;
      if (!searchSpec) {
        throw new QueryCompileError(
          `"${whitelist.resource}" does not participate in global search`,
        );
      }
      if (terms.length === 0) {
        throw new QueryCompileError('Global search requires at least one search term');
      }
      if (options.scope !== undefined) assertWhere(options.scope, 'scope');
      const active = activeWhere(whitelist);
      const match = compileSearchPaths(terms, searchSpec.fields, info);
      const title = searchSpec.titleAttribute;
      const searchOrderBy: OrderByInput[] =
        title === whitelist.id.field
          ? [{ [whitelist.id.field]: 'asc' }]
          : [{ [title]: 'asc' }, { [whitelist.id.field]: 'asc' }];
      return {
        where: and([
          ...(options.scope ? [options.scope] : []),
          ...(active ? [active] : []),
          ...(match ? [match] : []),
        ]),
        orderBy: searchOrderBy,
        take: searchSpec.limit,
        select,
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
 * attributes columns show). Every key is checked against the metadata (WP1.1 review I4): a record
 * key must be a column of the model and a relation key a column of the target, never a relation
 * (which would select a whole to-many relation) nor `_count`. Throws `ResourceDefinitionError`.
 */
export function compileSelect(whitelist: ResourceWhitelist, metadata: ModelMetadata): SelectInput {
  const issues: string[] = [];
  const select = selectFor(whitelist, metadata, issues);
  if (issues.length > 0)
    throw new ResourceDefinitionError(whitelist.resource, [...new Set(issues)]);
  return select;
}

function selectFor(
  whitelist: ResourceWhitelist,
  metadata: ModelMetadata,
  issues: string[],
): SelectInput {
  const model = getModelMeta(metadata, whitelist.model);
  const select: Record<string, true | { select: SelectInput }> = {};
  for (const key of whitelist.select) {
    if (model) checkColumn(model, key, `select: "${key}"`, issues);
    define(select, key, true);
  }
  for (const [name, relation] of whitelist.relations) {
    if (Object.hasOwn(select, name)) {
      issues.push(`relation "${name}" collides with a record field`);
      continue;
    }
    const target = getModelMeta(metadata, relation.model);
    if (!target) issues.push(`relation "${name}": model ${relation.model} is not in the metadata`);
    const nested: Record<string, true> = {};
    for (const key of relation.select) {
      if (target) checkColumn(target, key, `relation "${name}" select: "${key}"`, issues);
      define(nested, key, true);
    }
    define(select, name, { select: nested });
  }
  return select;
}

/** A selectable key: a scalar or enum column (lists of scalars too), never a relation. */
function checkColumn(model: ModelMeta, key: string, where: string, issues: string[]): void {
  const meta = getFieldMeta(model, key);
  if (!meta) issues.push(`${where} is not a field of model ${model.name}`);
  else if (meta.kind !== 'scalar' && meta.kind !== 'enum') {
    issues.push(
      `${where} is a ${meta.kind === 'object' ? 'relation' : meta.kind} field of ${model.name}, not a column`,
    );
  }
}

/**
 * Unique `where` for `update`/`delete`/`findUnique` of one record inside a scope (WP1.1 review I1):
 * `{ id, AND: [scope] }`. Prisma rejects a plain `andWhere(scope, { id })` there (it needs a unique
 * input: 500), and with this form a record outside the scope is P2025 → 404 (docs/protocol.md
 * §11.2). The scope is checked with `assertWhere`, so a bad scope fails closed.
 */
export function uniqueWhere(
  scope: WhereInput | undefined,
  id: RecordId,
  idField = 'id',
): WhereInput {
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new QueryCompileError('A record id must be a string or a number');
  }
  const where: Record<string, unknown> = {};
  define(where, idField, id);
  if (scope === undefined) return where;
  assertWhere(scope, 'scope');
  if (Object.keys(scope).length > 0) where.AND = [scope];
  return where;
}

export interface CompileOptionsQueryOptions {
  /** Target resource soft deletes (§18.2): `?search=` excludes trashed rows; `?ids=` includes them. */
  readonly softDeletes?: WhitelistSoftDeletes | undefined;
}

/**
 * `GET /:resource/options/:relation` (docs/protocol.md §10.4, §18.2, WP1.1 review I7) on the target
 * model: `search` with §6 semantics on `relation.searchFields`, or the records of `ids`, ANDed with
 * the target's scope; ordered by `titleAttribute` then `id`; at most `MAX_OPTIONS` (all the `ids`).
 * When the target uses soft deletes, default/search queries exclude trashed records while `?ids=`
 * includes them so labels of existing foreign keys still resolve.
 * `query` comes from core's `parseOptionsQuery`; anything it cannot produce throws
 * `QueryCompileError`. Map each row with `toOption(relation, row)`.
 */
export function compileOptionsQuery(
  relation: WhitelistRelation,
  query: ParsedOptionsQuery,
  scope?: WhereInput,
  options?: CompileOptionsQueryOptions,
): CompiledOptionsQuery {
  if (scope !== undefined) assertWhere(scope, 'scope');
  const parts: WhereInput[] = scope ? [scope] : [];
  let take = MAX_OPTIONS;
  if (query.ids !== undefined) {
    if (query.searchTerms.length > 0) {
      throw new QueryCompileError('`search` and `ids` cannot be combined');
    }
    if (query.ids.length > MAX_IN_VALUES) throw new QueryCompileError('Too many ids');
    for (const id of query.ids) {
      if (!relation.idCodec.schema.safeParse(id).success) {
        throw new QueryCompileError(`Invalid id for relation "${relation.name}"`);
      }
    }
    parts.push({ id: { in: [...query.ids] } });
    take = Math.max(query.ids.length, 1);
  } else {
    const active = activeWhere(options?.softDeletes);
    if (active) parts.push(active);
    const search = compileSearchWhere(query.searchTerms, relation.searchFields);
    if (search) parts.push(search);
  }
  const title = relation.titleAttribute;
  const orderBy: OrderByInput[] =
    title === 'id' ? [{ id: 'asc' }] : [{ [title]: 'asc' }, { id: 'asc' }];
  const select: Record<string, true> = { id: true };
  define(select, title, true);
  return { where: and(parts), orderBy, take, select };
}

/** `where` matching only active (non-trashed) rows, or `undefined` without soft deletes (§18). */
export function activeWhere(
  source: Pick<ResourceWhitelist, 'softDeletes'> | WhitelistSoftDeletes | undefined,
): WhereInput | undefined {
  const field = softDeleteFieldOf(source);
  return field === undefined ? undefined : { [field]: null };
}

/** `where` matching only trashed rows, or `undefined` without soft deletes (§18). */
export function trashedWhere(
  source: Pick<ResourceWhitelist, 'softDeletes'> | WhitelistSoftDeletes | undefined,
): WhereInput | undefined {
  const field = softDeleteFieldOf(source);
  return field === undefined ? undefined : { [field]: { not: null } };
}

/** `where` for `trashed=without|with|only` on a soft-delete resource (§18.2). */
export function softDeleteWhere(
  source: Pick<ResourceWhitelist, 'softDeletes'> | WhitelistSoftDeletes | undefined,
  mode: TrashedMode,
): WhereInput | undefined {
  const field = softDeleteFieldOf(source);
  if (field === undefined) {
    throw new QueryCompileError('This resource has no soft deletes');
  }
  switch (mode) {
    case 'without':
      return { [field]: null };
    case 'with':
      return undefined;
    case 'only':
      return { [field]: { not: null } };
    default:
      throw new QueryCompileError(`Invalid trashed mode "${String(mode)}"`);
  }
}

function softDeleteFieldOf(
  source: Pick<ResourceWhitelist, 'softDeletes'> | WhitelistSoftDeletes | undefined,
): string | undefined {
  if (!source) return undefined;
  return 'field' in source ? source.field : source.softDeletes?.field;
}

function compileTrashed(
  whitelist: ResourceWhitelist,
  trashed: TrashedMode | undefined,
): WhereInput | undefined {
  if (!whitelist.softDeletes) {
    if (trashed !== undefined) {
      throw new QueryCompileError('This resource has no soft deletes');
    }
    return undefined;
  }
  const mode = trashed ?? 'without';
  if (!(TRASHED_MODES as readonly string[]).includes(mode)) {
    throw new QueryCompileError(`Invalid trashed mode "${String(mode)}"`);
  }
  return softDeleteWhere(whitelist, mode);
}

/**
 * A row of `compileOptionsQuery` → `{ value, label }`. The label is `String(title)`; a `null` or
 * empty title reads `#<id>` (WP1.0 review N8), so an option is never labelled "null".
 */
export function toOption(relation: WhitelistRelation, row: unknown): RelationOption {
  if (typeof row !== 'object' || row === null) throw new QueryCompileError('Expected a row');
  const record = row as Record<string, unknown>;
  const id = record.id;
  const value = typeof id === 'bigint' ? id.toString() : id;
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new QueryCompileError('An option row has no id');
  }
  const title = Object.hasOwn(record, relation.titleAttribute)
    ? record[relation.titleAttribute]
    : undefined;
  const label = title === null || title === undefined ? '' : String(title);
  return { value, label: label === '' ? `#${value}` : label };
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
 * - anything but a plain object at the top or as a nested object: a Promise (a forgotten `await`),
 *   a `Map`, a `Set` or a class instance has no enumerable keys and would match everything
 *   (WP1.2 review I2);
 * - functions and symbols.
 * Leaves may be strings, numbers, booleans, `null`, bigints and the value objects Prisma accepts
 * (`Date`, `Decimal`, `Uint8Array`) and nothing else; arrays are checked element by element.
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
  if (!isPlainObject(value)) {
    if (isPrismaScalar(value)) return;
    throw new QueryCompileError(
      `${path} is ${describeValue(value)}, not a plain object (Prisma would read it as {} and widen the query)`,
    );
  }
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') throw new QueryCompileError(`${path} has a symbol key`);
    checkWhereValue((value as Record<string, unknown>)[key], `${path}.${key}`, seen);
  }
  seen.delete(value);
}

/** The non-primitive values Prisma takes as scalars: `Date`, `Uint8Array` (Bytes) and `Decimal`. */
function isPrismaScalar(value: object): boolean {
  return value instanceof Date || value instanceof Uint8Array || isDecimalLike(value);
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

/**
 * `@db.*` types a `string` field may have: Prisma compiles string operators and search to
 * `ILIKE`/`LOWER(…)`, which Postgres only defines on text types. `@db.Uuid`, `@db.Inet`… would fail
 * at runtime (500), so they are a startup error (WP1.1 review I3).
 */
const TEXT_NATIVE_TYPES = new Set(['Text', 'VarChar', 'Char', 'Citext']);
/** `@db.*` types where a `date`/`datetime` filter (whole UTC days, instants) has no meaning. */
const NON_TEMPORAL_NATIVE_TYPES = new Set(['Time', 'Timetz']);

function nativeTypeIssue(
  field: WhitelistField,
  meta: FieldMeta,
  where: string,
): string | undefined {
  const native = meta.nativeType?.[0];
  if (native === undefined) return undefined;
  const filtered = field.filterable || field.searchable;
  if (field.type === 'string' && filtered && !TEXT_NATIVE_TYPES.has(native)) {
    return `${where} is String @db.${native}: string filters and search compile to ILIKE, which fails on ${native} columns (use an id codec such as uuidId() for keys, or drop the filter/search)`;
  }
  if (
    (field.type === 'date' || field.type === 'datetime') &&
    field.filterable &&
    NON_TEMPORAL_NATIVE_TYPES.has(native)
  ) {
    return `${where} is DateTime @db.${native}: date filters work on whole days and instants, not on times of day (drop the filter)`;
  }
  return undefined;
}

function resolvePaths(
  whitelist: ResourceWhitelist,
  metadata: ModelMetadata,
  issues: string[],
): Map<string, PathInfo> {
  const paths = new Map<string, PathInfo>();
  const model = getModelMeta(metadata, whitelist.model);
  if (!model) {
    issues.push(`model ${whitelist.model} is not in the metadata`);
    return paths;
  }
  for (const [path, field] of whitelist.fields) {
    const where = `"${path}"`;
    if (field.path !== path) {
      issues.push(`whitelist key ${where} ≠ field path "${field.path}"`);
      continue;
    }
    const dot = path.indexOf('.');
    let info: PathInfo;
    let meta: FieldMeta | undefined;
    if (dot < 0) {
      meta = getFieldMeta(model, path);
      if (!meta || (meta.kind !== 'scalar' && meta.kind !== 'enum') || meta.isList) {
        issues.push(`${whitelist.model}.${path} is not a scalar field`);
        continue;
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
        issues.push(`${where} goes through an unknown relation`);
        continue;
      }
      const relationMeta = getFieldMeta(model, relationName);
      const target = getModelMeta(metadata, relation.model);
      meta = target ? getFieldMeta(target, attribute) : undefined;
      if (
        relationMeta?.kind !== 'object' ||
        relationMeta.isList ||
        relationMeta.type !== relation.model
      ) {
        issues.push(`${whitelist.model}.${relationName} is not a to-one relation`);
        continue;
      }
      if (!meta || (meta.kind !== 'scalar' && meta.kind !== 'enum') || meta.isList) {
        issues.push(`${relation.model}.${attribute} is not a scalar field`);
        continue;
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
      issues.push(
        `${where}: the whitelist says ${field.nullable ? '' : 'not '}nullable, the metadata disagrees`,
      );
    }
    const native = nativeTypeIssue(field, meta, where);
    if (native) issues.push(native);
    paths.set(path, info);
  }
  for (const path of whitelist.search.fields) {
    const info = paths.get(path);
    if (info && (!info.field.searchable || info.field.type !== 'string')) {
      issues.push(`search field "${path}" is not a searchable string`);
    } else if (!info && !whitelist.fields.has(path)) {
      issues.push(`search field "${path}" is not in the whitelist`);
    }
  }
  // `options/:relation` searches and sorts the target's own columns (compileOptionsQuery).
  for (const [name, relation] of whitelist.relations) {
    const target = getModelMeta(metadata, relation.model);
    if (!target) continue;
    for (const attribute of new Set([relation.titleAttribute, ...relation.searchFields])) {
      const where = `relation "${name}": "${relation.model}.${attribute}"`;
      const meta = getFieldMeta(target, attribute);
      if (meta?.kind !== 'scalar' || meta.isList || meta.type !== 'String') {
        issues.push(`${where} must be a String column (option title / search)`);
        continue;
      }
      const searched = relation.searchFields.includes(attribute);
      const native = meta.nativeType?.[0];
      if (searched && native !== undefined && !TEXT_NATIVE_TYPES.has(native)) {
        issues.push(
          `${where} is String @db.${native}: option search compiles to ILIKE, which fails on ${native} columns`,
        );
      }
    }
  }
  // Soft deletes (§18): the column must be a nullable DateTime scalar on the model.
  if (whitelist.softDeletes) {
    const fieldName = whitelist.softDeletes.field;
    const meta = getFieldMeta(model, fieldName);
    if (meta?.kind !== 'scalar' || meta.isList || meta.type !== 'DateTime' || meta.isRequired) {
      issues.push(
        `softDeletes: "${whitelist.model}.${fieldName}" must be a nullable DateTime column`,
      );
    }
  }
  // Global search (§17): fields are compiled to ILIKE and titleAttribute is used for ordering.
  if (whitelist.globalSearch) {
    const { fields, titleAttribute } = whitelist.globalSearch;
    if (fields.length === 0) {
      issues.push('globalSearch: no fields to search');
    }
    for (const path of fields) {
      const info = paths.get(path);
      if (info && info.field.type !== 'string') {
        issues.push(`globalSearch field "${path}" is not a string`);
      } else if (!info && !whitelist.fields.has(path)) {
        issues.push(`globalSearch field "${path}" is not in the whitelist`);
      } else if (info) {
        const targetModel = info.relation
          ? getModelMeta(metadata, whitelist.relations.get(info.relation)?.model ?? '')
          : model;
        const meta = targetModel ? getFieldMeta(targetModel, info.attribute) : undefined;
        const native = meta?.nativeType?.[0];
        if (native !== undefined && !TEXT_NATIVE_TYPES.has(native)) {
          issues.push(
            `globalSearch field "${path}" is String @db.${native}: global search compiles to ILIKE, which fails on ${native} columns`,
          );
        }
      }
    }
    const titleMeta = getFieldMeta(model, titleAttribute);
    if (
      !titleMeta ||
      (titleMeta.kind !== 'scalar' && titleMeta.kind !== 'enum') ||
      titleMeta.isList
    ) {
      issues.push(
        `globalSearch: titleAttribute "${whitelist.model}.${titleAttribute}" must be a scalar column`,
      );
    }
  }
  return paths;
}

function checkPagination(page: number, perPage: number, max = MAX_PER_PAGE): void {
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    throw new QueryCompileError(`Invalid page ${page}`);
  }
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > max) {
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

/**
 * Rows strictly after `value` on one sort key (keyset, docs/protocol.md §20.5), or `undefined` when
 * none can be. NULLs sort last in `asc` and first in `desc` (Postgres' default, protocol §4).
 */
function strictlyAfter(
  path: PathInfo,
  order: 'asc' | 'desc',
  value: unknown,
  enumOrder: readonly string[] | undefined,
): WhereInput | undefined {
  const nullable = path.field.nullable;
  if (value === null) return order === 'asc' ? undefined : isNotNull(path);
  const compared = compareAfter(path, order, value, enumOrder);
  if (order === 'desc') return compared;
  if (!nullable) return compared;
  return compared ? or([compared, isNull(path)]) : isNull(path);
}

function compareAfter(
  path: PathInfo,
  order: 'asc' | 'desc',
  value: unknown,
  enumOrder: readonly string[] | undefined,
): WhereInput | undefined {
  const { field } = path;
  if (field.type === 'enum') {
    const values = enumOrder ?? field.values ?? [];
    const index = values.indexOf(value as string);
    if (index < 0) throw new QueryCompileError(`Unknown enum value for "${field.path}"`);
    const later = order === 'asc' ? values.slice(index + 1) : values.slice(0, index);
    return later.length > 0 ? positive(path, { in: later }) : undefined;
  }
  if (field.type === 'boolean') {
    if (order === 'asc') return value === false ? positive(path, { equals: true }) : undefined;
    return value === true ? positive(path, { equals: false }) : undefined;
  }
  return positive(path, { [order === 'asc' ? 'gt' : 'lt']: value });
}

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
  return compileSearchPaths(terms, whitelist.search.fields, info);
}

function compileSearchPaths(
  terms: readonly string[],
  fieldPaths: readonly string[],
  info: (path: string) => PathInfo,
): WhereInput | undefined {
  if (terms.length === 0) return undefined;
  const fields = fieldPaths.map(info);
  if (fields.length === 0) throw new QueryCompileError('This resource has no searchable fields');
  // Every term must match some searchable field (AND of ORs, protocol §6, §17).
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
