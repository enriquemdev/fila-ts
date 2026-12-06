import { z } from 'zod';
import { type IdCodec, intId } from '../protocol/ids.ts';
import { DEFAULT_PER_PAGE, DEFAULT_PER_PAGE_OPTIONS, MAX_PER_PAGE } from '../protocol/limits.ts';
import { fieldLabel } from '../strings.ts';
import type {
  AnyResource,
  BelongsToRelation,
  DerivedUpdateSchema,
  EmptyRelations,
  FormDefinition,
  ObjectSchema,
  RecordOf,
  RelationMap,
  Resource,
  ResourceDefinition,
  SchemaTarget,
  StringKeysOf,
  TableDefinition,
} from './types.ts';

/** A resource definition that cannot work. Thrown at startup, listing every problem found. */
export class ResourceDefinitionError extends Error {
  readonly resource: string;
  readonly issues: readonly string[];

  constructor(resource: string, issues: readonly string[]) {
    super(`Invalid resource "${resource}":\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ResourceDefinitionError';
    this.resource = resource;
    this.issues = issues;
  }
}

/** Resource names travel in URLs (`/admin/order-items`): lower-case kebab, no leading `_`. */
const RESOURCE_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** Field, relation and model names: Prisma identifiers (so `$search` can never be one). */
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const RESERVED_FIELDS = new Set(['_form']);

interface CoreObjectDef {
  readonly catchall?: z.core.$ZodType;
  readonly checks?: readonly unknown[];
}

function objectDef(schema: ObjectSchema): CoreObjectDef {
  return schema._zod.def as unknown as CoreObjectDef;
}

function catchallType(schema: ObjectSchema): string | undefined {
  return objectDef(schema).catchall?._zod.def.type;
}

function stripDefault(schema: z.core.$ZodType): z.ZodType {
  let current = schema;
  for (let guard = 0; guard < 32; guard++) {
    const def = current._zod.def as unknown as { type: string; innerType?: z.core.$ZodType };
    if ((def.type === 'default' || def.type === 'prefault') && def.innerType) {
      current = def.innerType;
      continue;
    }
    break;
  }
  return current as z.ZodType;
}

/**
 * PATCH schema from a create schema: every key optional and **without its default** (zod's own
 * `.partial()` keeps defaults, so `{}` would reset `status` to `'pending'`), and **without `id`**:
 * the primary key is never written by a PATCH (protocol.md §2), even when it is a natural key that
 * `input` may set. Keeps the unknown-key policy (strip or strict).
 *
 * Only defaults at the root of a key are removed. A default nested inside another wrapper
 * (`.default(x).nullable()`, `.transform()`, `.pipe()`, `.readonly()`) would still fire on `{}`, so
 * those inputs, and inputs with object-level refinements, need an explicit `update` schema; this
 * function throws for them (see `updateSchemaResets`).
 */
export function deriveUpdateSchema<I extends ObjectSchema>(input: I): DerivedUpdateSchema<I> {
  if (objectDef(input).checks?.length) {
    throw new Error(
      'The input schema has object-level refinements (.refine/.superRefine); define `update` explicitly',
    );
  }
  const shape: Record<string, z.ZodType> = {};
  for (const [key, schema] of Object.entries(input.shape)) {
    if (key === 'id') continue;
    shape[key] = stripDefault(schema).optional();
  }
  const derived = catchallType(input) === 'never' ? z.strictObject(shape) : z.object(shape);
  const resets = updateSchemaResets(derived);
  if (resets.length > 0) {
    throw new Error(
      `The input schema has defaults nested inside other wrappers (${resets.join(', ')}); a PATCH {} would reset them; define \`update\` explicitly`,
    );
  }
  return derived as unknown as DerivedUpdateSchema<I>;
}

/**
 * Keys an update schema fills in when the body is `{}` (a nested default, a transform that invents
 * a value…). A PATCH must only change the keys it sends, so a valid update schema returns none.
 */
export function updateSchemaResets(update: ObjectSchema): string[] {
  const result = update.safeParse({});
  if (!result.success) return [];
  return Object.keys(result.data as Record<string, unknown>).filter(
    (key) => (result.data as Record<string, unknown>)[key] !== undefined,
  );
}

/** String attributes of a target schema; nothing until the type argument is given explicitly. */
type SchemaStringKeys<S extends ObjectSchema> = [S] extends [never]
  ? never
  : StringKeysOf<z.output<S>>;

/**
 * Declares a `belongsTo` relation (Filament: `Select::relationship()` / `BelongsTo`). The target is
 * a thunk, so the target module may be evaluated later.
 *
 * ```ts
 * relations: { customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }) }
 * ```
 *
 * **Cyclic relations** (a self relation such as `Category.parent`, or `users.team` ↔ `teams.owner`):
 * TypeScript cannot infer a resource whose type depends on itself (TS7022). Pass the target's
 * record *schema* as the type argument and annotate the thunk; paths (`parent.name`) and
 * `InferRecord` are still checked against that schema (WP1.0 review I1):
 *
 * ```ts
 * const categorySchema = z.object({ id: z.number().int(), name: z.string(), parentId: z.number().int().nullable() });
 * export const categories = defineResource('categories', {
 *   schema: categorySchema,
 *   relations: {
 *     parent: belongsTo<typeof categorySchema>((): AnyResource => categories, { foreignKey: 'parentId', titleAttribute: 'name' }),
 *   },
 *   …
 * });
 * ```
 */
export function belongsTo<T extends AnyResource, const FK extends string>(
  resource: () => T,
  options: {
    readonly foreignKey: FK;
    readonly titleAttribute?: StringKeysOf<RecordOf<T>>;
    readonly searchable?: readonly StringKeysOf<RecordOf<T>>[];
  },
): BelongsToRelation<T, FK>;
export function belongsTo<S extends ObjectSchema = never, const FK extends string = string>(
  resource: () => AnyResource,
  options: {
    readonly foreignKey: FK;
    readonly titleAttribute?: SchemaStringKeys<S>;
    readonly searchable?: readonly SchemaStringKeys<S>[];
  },
): BelongsToRelation<SchemaTarget<S>, FK>;
export function belongsTo(
  resource: () => AnyResource,
  options: {
    readonly foreignKey: string;
    readonly titleAttribute?: string;
    readonly searchable?: readonly string[];
  },
): BelongsToRelation {
  return Object.freeze({
    type: 'belongsTo',
    resource,
    foreignKey: options.foreignKey,
    ...(options.titleAttribute === undefined ? {} : { titleAttribute: options.titleAttribute }),
    ...(options.searchable === undefined
      ? {}
      : { searchable: Object.freeze([...options.searchable]) }),
  });
}

/**
 * Defines a resource: the record and input schemas, how its table and form look, and its relations.
 * Shared by the server (endpoints, validation, whitelist) and the client (table, form). Checks the
 * definition and throws `ResourceDefinitionError` if it references unknown fields or relations;
 * `deriveWhitelist(resource, metadata)` checks it against the database on top of that.
 */
export function defineResource<
  const Name extends string,
  S extends ObjectSchema,
  I extends ObjectSchema,
  const Rel extends RelationMap = EmptyRelations,
  Id extends IdCodec = IdCodec<'int', number>,
  U extends ObjectSchema = DerivedUpdateSchema<I>,
>(name: Name, definition: ResourceDefinition<S, I, Rel, Id, U>): Resource<Name, S, I, Rel, Id, U> {
  const issues: string[] = [];
  const relations = (definition.relations ?? {}) as Rel;
  checkDefinition(name, definition, relations, issues);

  let update = definition.update;
  if (!update) {
    try {
      update = deriveUpdateSchema(definition.input) as unknown as U;
    } catch (error) {
      issues.push((error as Error).message);
    }
  }
  if (issues.length > 0 || !update) throw new ResourceDefinitionError(name, issues);

  const table = definition.table;
  const perPageOptions = Object.freeze([...(table.perPageOptions ?? DEFAULT_PER_PAGE_OPTIONS)]);
  const defaultPerPage =
    table.defaultPerPage ??
    (perPageOptions.includes(DEFAULT_PER_PAGE)
      ? DEFAULT_PER_PAGE
      : (perPageOptions[0] ?? DEFAULT_PER_PAGE));

  const resource: Resource<Name, S, I, Rel, Id, U> = {
    name,
    model: definition.model,
    label: definition.label ?? fieldLabel(definition.model),
    pluralLabel: definition.pluralLabel ?? fieldLabel(name),
    recordTitle: definition.recordTitle,
    id: (definition.id ?? intId()) as Id,
    schema: definition.schema,
    input: definition.input,
    update,
    relations: Object.freeze({ ...relations }),
    table: Object.freeze({
      columns: Object.freeze([...table.columns]),
      filters: Object.freeze([...(table.filters ?? [])]),
      search: Object.freeze([...(table.search ?? [])]),
      splitSearchTerms: table.splitSearchTerms ?? true,
      defaultSort: Object.freeze([...(table.defaultSort ?? [])]),
      perPageOptions,
      defaultPerPage,
    }),
    form: Object.freeze({ fields: Object.freeze([...(definition.form?.fields ?? [])]) }),
    navigation: Object.freeze({ ...definition.navigation }),
  };
  warnDisabledWritable(name, definition.form?.fields ?? [], definition.input, update);
  return Object.freeze(resource);
}

type DevGlobal = {
  readonly process?: { readonly env?: { readonly NODE_ENV?: string } };
  readonly console?: { warn?(message: string): void };
};

/**
 * `FormField.disabled` only disables the control in the browser; the server still accepts the key
 * in `POST`/`PATCH` as long as `input`/`update` has it (Gate F1, Gemini I5). In development, warn
 * about each disabled field that is still writable, so it is not mistaken for a read-only column.
 * To make a field read-only, leave it out of `input`/`update` (or reject it in a hook).
 */
function warnDisabledWritable(
  name: string,
  fields: readonly { readonly name: string; readonly disabled?: boolean }[],
  input: ObjectSchema,
  update: ObjectSchema,
): void {
  const env = globalThis as DevGlobal;
  if (env.process?.env?.NODE_ENV === 'production') return;
  for (const field of fields) {
    if (!field.disabled) continue;
    const where = [
      Object.hasOwn(input.shape, field.name) ? 'input' : undefined,
      Object.hasOwn(update.shape, field.name) ? 'update' : undefined,
    ].filter(Boolean);
    if (where.length === 0) continue;
    env.console?.warn?.(
      `[fila-ts] resource "${name}": form field "${field.name}" is \`disabled\`, which is visual only: ` +
        `the server still accepts it (it is in ${where.join(' and ')}). To make it read-only, remove it from ` +
        `${where.join('/')} or reject it in a beforeCreate/beforeUpdate hook.`,
    );
  }
}

/** The parts of a definition `checkDefinition` reads, without the generic constraints. */
interface LooseDefinition {
  readonly model: string;
  readonly recordTitle?: string;
  readonly schema: ObjectSchema;
  readonly input: ObjectSchema;
  readonly update?: ObjectSchema;
  readonly table: TableDefinition;
  readonly form?: FormDefinition;
}

/**
 * Structural checks that need nothing but the definition itself (relation targets are thunks and
 * are only resolved by `deriveWhitelist`).
 */
function checkDefinition(
  name: string,
  definition: LooseDefinition,
  relations: RelationMap,
  issues: string[],
): void {
  if (!RESOURCE_NAME.test(name)) {
    issues.push(`name ${JSON.stringify(name)} must be lower-case kebab-case (it is a URL segment)`);
  }
  if (!IDENTIFIER.test(definition.model ?? '')) {
    issues.push(`model ${JSON.stringify(definition.model)} is not a valid Prisma model name`);
  }
  const recordKeys = new Set(Object.keys(definition.schema.shape));
  const inputKeys = new Set(Object.keys(definition.input.shape));
  for (const [label, keys] of [
    ['schema', recordKeys],
    ['input', inputKeys],
  ] as const) {
    for (const key of keys) {
      if (!IDENTIFIER.test(key) || RESERVED_FIELDS.has(key)) {
        issues.push(`${label} key ${JSON.stringify(key)} is not a valid field name`);
      }
    }
  }
  if (!recordKeys.has('id')) issues.push('schema must include the primary key `id`');
  for (const [label, schema] of [
    ['input', definition.input],
    ['update', definition.update],
  ] as const) {
    if (schema && catchallType(schema) !== undefined && catchallType(schema) !== 'never') {
      issues.push(`${label} must not pass unknown keys through (use z.object or z.strictObject)`);
    }
  }
  if (definition.update) {
    if (Object.hasOwn(definition.update.shape, 'id')) {
      issues.push('update must not include `id`: the primary key is never written by a PATCH');
    }
    const resets = updateSchemaResets(definition.update);
    if (resets.length > 0) {
      issues.push(
        `update fills in ${resets.join(', ')} when the body is {}; a PATCH must only change the keys it sends`,
      );
    }
  }
  if (definition.recordTitle !== undefined && !recordKeys.has(definition.recordTitle)) {
    issues.push(`recordTitle ${JSON.stringify(definition.recordTitle)} is not a key of schema`);
  }

  for (const [relationName, relation] of Object.entries(relations)) {
    if (!IDENTIFIER.test(relationName))
      issues.push(`relation name ${JSON.stringify(relationName)} is not valid`);
    if (recordKeys.has(relationName)) {
      issues.push(`relation "${relationName}" has the same name as a schema key`);
    }
    if (relation?.type !== 'belongsTo' || typeof relation.resource !== 'function') {
      issues.push(`relation "${relationName}" must be created with belongsTo()`);
      continue;
    }
    if (!recordKeys.has(relation.foreignKey)) {
      issues.push(
        `relation "${relationName}": foreign key "${relation.foreignKey}" is not a key of schema`,
      );
    }
  }

  const isPath = (path: string) => {
    if (recordKeys.has(path)) return true;
    const [relationName, attribute, ...rest] = path.split('.');
    return (
      rest.length === 0 &&
      attribute !== undefined &&
      IDENTIFIER.test(attribute) &&
      relationName !== undefined &&
      Object.hasOwn(relations, relationName)
    );
  };
  const checkPath = (where: string, path: unknown) => {
    if (typeof path !== 'string' || !isPath(path)) {
      issues.push(`${where}: ${JSON.stringify(path)} is not a schema key or a relation path`);
    }
  };

  const { table } = definition;
  const columnFields = new Set<string>();
  for (const [index, column] of table.columns.entries()) {
    checkPath(`table.columns[${index}]`, column.field);
    if (columnFields.has(column.field))
      issues.push(`table.columns: "${column.field}" appears twice`);
    columnFields.add(column.field);
  }
  const filterNames = new Set<string>();
  for (const [index, filter] of (table.filters ?? []).entries()) {
    checkPath(`table.filters[${index}]`, filter.field);
    const filterName = filter.name ?? filter.field;
    if (filterNames.has(filterName))
      issues.push(`table.filters: two filters are named "${filterName}"`);
    filterNames.add(filterName);
    if (filter.type === 'select' && filter.relation !== undefined) {
      const relation = Object.hasOwn(relations, filter.relation)
        ? relations[filter.relation]
        : undefined;
      if (!relation) {
        issues.push(`table.filters[${index}]: unknown relation "${filter.relation}"`);
      } else if (relation.foreignKey !== filter.field) {
        issues.push(
          `table.filters[${index}]: a relation select filter must use the foreign key "${relation.foreignKey}" as field`,
        );
      }
    }
  }
  for (const [index, path] of (table.search ?? []).entries())
    checkPath(`table.search[${index}]`, path);
  for (const [index, sort] of (table.defaultSort ?? []).entries()) {
    checkPath(`table.defaultSort[${index}]`, sort.field);
    if (sort.order !== 'asc' && sort.order !== 'desc') {
      issues.push(`table.defaultSort[${index}]: order must be "asc" or "desc"`);
    }
  }
  const options = table.perPageOptions ?? DEFAULT_PER_PAGE_OPTIONS;
  if (options.length === 0) issues.push('table.perPageOptions must not be empty');
  for (const option of options) {
    if (!Number.isInteger(option) || option < 1 || option > MAX_PER_PAGE) {
      issues.push(
        `table.perPageOptions: ${option} must be an integer between 1 and ${MAX_PER_PAGE}`,
      );
    }
  }
  if (new Set(options).size !== options.length) issues.push('table.perPageOptions has duplicates');
  if (table.defaultPerPage !== undefined && !options.includes(table.defaultPerPage)) {
    issues.push(`table.defaultPerPage ${table.defaultPerPage} is not one of perPageOptions`);
  }

  const fieldNames = new Set<string>();
  for (const [index, field] of (definition.form?.fields ?? []).entries()) {
    const where = `form.fields[${index}]`;
    if (!inputKeys.has(field.name)) issues.push(`${where}: "${field.name}" is not a key of input`);
    if (fieldNames.has(field.name)) issues.push(`form.fields: "${field.name}" appears twice`);
    fieldNames.add(field.name);
    if (field.type === 'belongsTo') {
      const relation = Object.hasOwn(relations, field.relation)
        ? relations[field.relation]
        : undefined;
      if (!relation) issues.push(`${where}: unknown relation "${field.relation}"`);
      else if (relation.foreignKey !== field.name) {
        issues.push(
          `${where}: a belongsTo field must be named after the foreign key "${relation.foreignKey}"`,
        );
      }
    }
  }
}
