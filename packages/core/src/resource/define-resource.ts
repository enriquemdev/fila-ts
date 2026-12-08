import { z } from 'zod';
import { type IdCodec, intId } from '../protocol/ids.ts';
import {
  DEFAULT_GLOBAL_SEARCH_LIMIT,
  DEFAULT_PER_PAGE,
  DEFAULT_PER_PAGE_OPTIONS,
  HARD_MAX_PER_PAGE,
  MAX_GLOBAL_SEARCH_LIMIT,
} from '../protocol/limits.ts';
import { fieldLabel } from '../strings.ts';
import {
  type ActionDefinition,
  type ActionKind,
  type AnyActionDefinition,
  actionHelpers,
  checkActions,
  defaultTableActions,
} from './actions.ts';
import { isValidMimePattern } from './file-upload.ts';
import { checkInfolist, type InfolistDefinition, resolveInfolist } from './infolist.ts';
import { describeZodField } from './introspect.ts';
import { checkRelationManagers, type RelationManagerMap } from './relation-managers.ts';
import { checkSchemaLayout, type FormRootNode, flattenSchema, walkSchema } from './schema.ts';
import type {
  AnyResource,
  BelongsToRelation,
  DerivedUpdateSchema,
  EmptyRelations,
  FormDefinition,
  FormField,
  GlobalSearchDefinition,
  NormalizeActions,
  ObjectSchema,
  RecordOf,
  RecordType,
  RelationMap,
  ResolvedGlobalSearch,
  ResolvedSoftDeletes,
  Resource,
  ResourceDefinition,
  SchemaTarget,
  SoftDeletesDefinition,
  StringKeysOf,
  TableDefinition,
} from './types.ts';
import { checkPasswordFields, checkVirtual } from './virtual.ts';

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

/** Default soft-delete column (Laravel and Prisma convention). */
export const DEFAULT_SOFT_DELETE_FIELD = 'deletedAt';

/**
 * Defines a resource: the record and input schemas, how its table, form and view page look, its
 * relations, actions and relation managers. Shared by the server (endpoints, validation, whitelist)
 * and the client (table, form, infolist). Checks the definition and throws
 * `ResourceDefinitionError` if it references unknown fields or relations;
 * `deriveWhitelist(resource, metadata)` checks it against the database on top of that.
 *
 * Custom actions are declared through a builder so their closures see the record type:
 *
 * ```ts
 * actions: ({ action }) => ({
 *   markPaid: action({ kind: 'row', visible: ({ record }) => record?.status === 'pending' }),
 * }),
 * ```
 */
export function defineResource<
  const Name extends string,
  S extends ObjectSchema,
  I extends ObjectSchema,
  const Rel extends RelationMap = EmptyRelations,
  Id extends IdCodec = IdCodec<'int', number>,
  U extends ObjectSchema = DerivedUpdateSchema<I>,
  // No `const`: inferred from the builder's return type. Without `actions` it stays the
  // constraint, which `NormalizeActions` turns into "no custom actions".
  Act extends Readonly<
    Record<string, ActionDefinition<ActionKind, ObjectSchema | undefined, RecordType<S, Rel>>>
  > = Readonly<
    Record<string, ActionDefinition<ActionKind, ObjectSchema | undefined, RecordType<S, Rel>>>
  >,
  // Virtual (non-column) input keys (WP2.9): literals from `virtual`, checked against `input`.
  const V extends Extract<keyof I['shape'], string> = never,
>(
  name: Name,
  definition: ResourceDefinition<S, I, Rel, Id, U, Act, V>,
): Resource<Name, S, I, Rel, Id, U, NormalizeActions<Act>, V> {
  const issues: string[] = [];
  const relations = (definition.relations ?? {}) as Rel;
  const softDeletes = resolveSoftDeletes(definition.softDeletes);
  // The builder is what the types accept; an object of actions (a resolved resource spread into a
  // new definition) is accepted too, so `defineResource(name, { ...resource, … })` works.
  let actions: Readonly<Record<string, AnyActionDefinition>> = {};
  const built: unknown =
    typeof definition.actions === 'function'
      ? definition.actions(actionHelpers)
      : (definition.actions as unknown);
  if (built !== undefined) {
    if (typeof built !== 'object' || built === null || Array.isArray(built)) {
      issues.push('actions must return an object of actions by name');
    } else {
      actions = built as Readonly<Record<string, AnyActionDefinition>>;
    }
  }
  checkDefinition(name, definition as LooseDefinition, relations, softDeletes, actions, issues);

  let update = definition.update;
  if (!update) {
    try {
      update = deriveUpdateSchema(definition.input) as unknown as U;
    } catch (error) {
      issues.push((error as Error).message);
    }
  }
  const formNodes: readonly unknown[] = definition.form?.schema ?? definition.form?.fields ?? [];
  issues.push(
    ...checkVirtual({
      virtual: definition.virtual,
      schema: definition.schema,
      input: definition.input,
      update,
      relations,
      formFields: walkSchema(formNodes as readonly FormRootNode<FormField, unknown>[]).map(
        ({ leaf }) => leaf,
      ),
    }),
  );
  if (issues.length > 0 || !update) throw new ResourceDefinitionError(name, issues);

  const table = definition.table;
  const perPageOptions = Object.freeze([...(table.perPageOptions ?? DEFAULT_PER_PAGE_OPTIONS)]);
  const defaultPerPage =
    table.defaultPerPage ??
    (perPageOptions.includes(DEFAULT_PER_PAGE)
      ? DEFAULT_PER_PAGE
      : (perPageOptions[0] ?? DEFAULT_PER_PAGE));
  const tableActions = defaultTableActions(softDeletes !== undefined);
  const formSchema: readonly unknown[] = definition.form?.schema ?? definition.form?.fields ?? [];
  const formFields = walkSchema(formSchema as readonly FormRootNode<FormField, unknown>[]).map(
    ({ leaf }) => leaf,
  );
  type Out = Resource<Name, S, I, Rel, Id, U, NormalizeActions<Act>, V>;

  const resource: Out = {
    name,
    model: definition.model,
    label: definition.label ?? fieldLabel(definition.model),
    pluralLabel: definition.pluralLabel ?? fieldLabel(name),
    recordTitle: definition.recordTitle,
    id: (definition.id ?? intId()) as Id,
    schema: definition.schema,
    input: definition.input,
    update,
    virtual: Object.freeze([...(definition.virtual ?? [])]),
    relations: Object.freeze({ ...relations }),
    table: Object.freeze({
      columns: Object.freeze([...table.columns]),
      filters: Object.freeze([...(table.filters ?? [])]),
      search: Object.freeze([...(table.search ?? [])]),
      splitSearchTerms: table.splitSearchTerms ?? true,
      defaultSort: Object.freeze([...(table.defaultSort ?? [])]),
      perPageOptions,
      defaultPerPage,
      ...(table.maxPerPage !== undefined ? { maxPerPage: table.maxPerPage } : {}),
      headerActions: Object.freeze([...(table.headerActions ?? tableActions.headerActions)]),
      actions: Object.freeze([...(table.actions ?? tableActions.actions)]),
      bulkActions: Object.freeze([...(table.bulkActions ?? tableActions.bulkActions)]),
      queryBuilder: Object.freeze([...(table.queryBuilder ?? [])]),
    }),
    form: Object.freeze({
      fields: Object.freeze(formFields),
      schema: Object.freeze([...formSchema]),
    }) as Out['form'],
    infolist: resolveInfolist(definition.infolist, table.columns) as Out['infolist'],
    actions: Object.freeze({ ...actions }) as NormalizeActions<Act>,
    relationManagers: Object.freeze({ ...(definition.relationManagers ?? {}) }),
    globalSearch: resolveGlobalSearch(
      definition.globalSearch as boolean | GlobalSearchDefinition | undefined,
      table.search ?? [],
      definition.recordTitle,
    ) as Out['globalSearch'],
    softDeletes,
    navigation: Object.freeze({ ...definition.navigation }),
  };
  warnRequiredButHideable(
    name,
    formSchema as readonly FormRootNode<FormField, unknown>[],
    definition.input,
  );
  return Object.freeze(resource);
}

/**
 * Whether a record (as the API returns it) is in the trash: the resource has soft deletes and the
 * record's soft-delete column is set (docs/protocol.md §18.1). Always `false` without soft deletes.
 */
export function isTrashedRecord(
  resource: { readonly softDeletes?: ResolvedSoftDeletes | undefined },
  record: unknown,
): boolean {
  const field = resource.softDeletes?.field;
  if (field === undefined || typeof record !== 'object' || record === null) return false;
  const value = (record as Record<string, unknown>)[field];
  return value !== null && value !== undefined;
}

function resolveSoftDeletes(
  definition: boolean | SoftDeletesDefinition | undefined,
): ResolvedSoftDeletes | undefined {
  if (definition === undefined || definition === false) return undefined;
  return Object.freeze({
    field: definition === true ? DEFAULT_SOFT_DELETE_FIELD : definition.field,
  });
}

function resolveGlobalSearch(
  definition: boolean | GlobalSearchDefinition | undefined,
  tableSearch: readonly string[],
  recordTitle: string | undefined,
): ResolvedGlobalSearch | undefined {
  if (definition === undefined || definition === false) return undefined;
  const options = definition === true ? {} : definition;
  const fields =
    options.fields ?? (tableSearch.length > 0 ? tableSearch : recordTitle ? [recordTitle] : []);
  return Object.freeze({
    fields: Object.freeze([...fields]),
    details: Object.freeze([...(options.details ?? [])]),
    limit: options.limit ?? DEFAULT_GLOBAL_SEARCH_LIMIT,
  });
}

type DevGlobal = {
  readonly process?: { readonly env?: { readonly NODE_ENV?: string } };
  readonly console?: { warn?(message: string): void };
};

/**
 * Whether a field's `visible` (or a container's) may hide it, or its `disabled` may disable it, on
 * **create**: a static `false`/`true`, or a closure that reads the form values or abilities, throws,
 * or does not answer the permissive value for `operation: 'create'`. Closures are pure (§14.3), so
 * probing them here is safe; `({ operation }) => operation === 'edit'` is not reported.
 */
function mayBlockOnCreate(value: unknown, permissive: boolean): boolean {
  if (value === undefined || value === permissive) return false;
  if (typeof value !== 'function') return true;
  let dynamic = false;
  const context = Object.freeze({
    operation: 'create',
    get: () => {
      dynamic = true;
      return undefined;
    },
    record: undefined,
    can: () => {
      dynamic = true;
      return false;
    },
  });
  try {
    const result = (value as (context: unknown) => unknown)(context);
    return dynamic || result !== permissive;
  } catch {
    return true;
  }
}

function isRequiredIn(schema: z.core.$ZodType | undefined): boolean {
  if (!schema) return false;
  try {
    return !(schema as z.ZodType).safeParse(undefined).success;
  } catch {
    return false;
  }
}

/**
 * The server drops a field that is not writable (hidden by itself or a container, or disabled)
 * before validating (docs/protocol.md §14.2), so a create where it is not writable sends no value
 * for it. If `input` requires that key (no `.default()`, not optional), such a create always fails
 * with 422 on a field the user cannot see or change. In development, warn about each one: the key
 * belongs in `input` as optional (`.nullish()` or a `.default()`), with the condition in `required`.
 */
function warnRequiredButHideable(
  name: string,
  nodes: readonly FormRootNode<FormField, unknown>[],
  input: ObjectSchema,
): void {
  const env = globalThis as DevGlobal;
  if (env.process?.env?.NODE_ENV === 'production') return;
  for (const { leaf, containers } of walkSchema(nodes)) {
    const field = leaf as {
      readonly name: string;
      readonly visible?: unknown;
      readonly disabled?: unknown;
    };
    const hideable =
      mayBlockOnCreate(field.visible, true) ||
      containers.some((container) => mayBlockOnCreate(container.visible, true));
    const disableable = mayBlockOnCreate(field.disabled, false);
    if (!hideable && !disableable) continue;
    const shape = input.shape as Readonly<Record<string, z.core.$ZodType | undefined>>;
    if (!Object.hasOwn(shape, field.name) || !isRequiredIn(shape[field.name])) continue;
    const how = hideable ? 'can be hidden' : 'can be disabled';
    env.console?.warn?.(
      `[fila-ts] resource "${name}": form field "${field.name}" ${how} on create, but input requires it: ` +
        'the server drops a field that is not writable (docs/protocol.md §14.2), so that create fails with 422. ' +
        'Make it optional in input (.nullish() or a .default()) and use `required` for the condition.',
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
  readonly infolist?: InfolistDefinition;
  readonly relationManagers?: RelationManagerMap;
  readonly globalSearch?: boolean | GlobalSearchDefinition;
  readonly softDeletes?: boolean | SoftDeletesDefinition;
}

/**
 * Structural checks that need nothing but the definition itself (relation targets are thunks and
 * are only resolved by `deriveWhitelist`).
 */
function checkDefinition(
  name: string,
  definition: LooseDefinition,
  relations: RelationMap,
  softDeletes: ResolvedSoftDeletes | undefined,
  actions: Readonly<Record<string, AnyActionDefinition>>,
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
  // docs/protocol.md §20.10: the resource's own cap, else the absolute bound; the module/panel cap
  // is checked by `deriveWhitelist`, which knows it.
  const { maxPerPage } = table;
  if (
    maxPerPage !== undefined &&
    (!Number.isInteger(maxPerPage) || maxPerPage < 1 || maxPerPage > HARD_MAX_PER_PAGE)
  ) {
    issues.push(`table.maxPerPage must be an integer between 1 and ${HARD_MAX_PER_PAGE}`);
  }
  const optionCap = maxPerPage ?? HARD_MAX_PER_PAGE;
  for (const option of options) {
    if (!Number.isInteger(option) || option < 1 || option > optionCap) {
      issues.push(`table.perPageOptions: ${option} must be an integer between 1 and ${optionCap}`);
    }
  }
  if (new Set(options).size !== options.length) issues.push('table.perPageOptions has duplicates');
  if (table.defaultPerPage !== undefined && !options.includes(table.defaultPerPage)) {
    issues.push(`table.defaultPerPage ${table.defaultPerPage} is not one of perPageOptions`);
  }

  checkForm(definition.form, inputKeys, relations, issues);
  checkTableF2(table, checkPath, issues);
  issues.push(...checkInfolist(definition.infolist, isPath));
  issues.push(...checkActions(actions, table, softDeletes !== undefined));
  issues.push(
    ...checkRelationManagers(definition.relationManagers ?? {}, {
      relations: new Set(Object.keys(relations)),
      recordKeys,
    }),
  );
  checkGlobalSearch(definition, checkPath, issues);
  checkSoftDeletes(definition, softDeletes, recordKeys, issues);
}

/** Form: flat `fields` or a `schema` (never both), layout rules, field names and relations. */
function checkForm(
  definition: FormDefinition | undefined,
  inputKeys: ReadonlySet<string>,
  relations: RelationMap,
  issues: string[],
): void {
  if (definition === undefined) return;
  const form = definition as {
    readonly fields?: readonly FormField[];
    readonly schema?: readonly FormRootNode<FormField, unknown>[];
  };
  if (form.fields !== undefined && form.schema !== undefined) {
    // A resolved form (`resource.form`) has both: its fields are exactly the schema's leaves.
    const leaves = flattenSchema(form.schema);
    const resolved =
      leaves.length === form.fields.length && leaves.every((leaf, i) => leaf === form.fields?.[i]);
    if (!resolved) {
      issues.push('form: use either fields (flat) or schema (with layouts), not both');
      return;
    }
  }
  const nodes = form.schema ?? form.fields ?? [];
  const where = form.schema !== undefined ? 'form.schema' : 'form.fields';
  if (form.schema === undefined && form.fields !== undefined) {
    // v0 flat list: no layout nodes allowed.
    if (!Array.isArray(form.fields)) {
      issues.push('form.fields: must be an array of fields');
      return;
    }
    for (const [index, node] of form.fields.entries()) {
      if (typeof node !== 'object' || node === null || typeof node.type !== 'string') {
        issues.push(`form.fields[${index}]: not a form field`);
        continue;
      }
      if (['section', 'grid', 'fieldset', 'tabs', 'wizard'].includes(node.type as string)) {
        issues.push(`form.fields[${index}]: layout nodes need form.schema`);
      }
    }
    issues.push(...checkSchemaLayout(where, form.fields, { allowWizard: false }));
  } else {
    issues.push(...checkSchemaLayout(where, nodes, { allowWizard: true }));
  }
  const fieldNames = new Set<string>();
  walkSchema(nodes).forEach(({ leaf: field }, index) => {
    const at =
      form.schema === undefined
        ? `form.fields[${index}]`
        : `form field ${index} (${JSON.stringify(field.name)})`;
    if (!inputKeys.has(field.name)) issues.push(`${at}: "${field.name}" is not a key of input`);
    if (fieldNames.has(field.name)) issues.push(`${where}: "${field.name}" appears twice`);
    fieldNames.add(field.name);
    if (field.type === 'belongsTo') {
      const relation = Object.hasOwn(relations, field.relation)
        ? relations[field.relation]
        : undefined;
      if (!relation) issues.push(`${at}: unknown relation "${field.relation}"`);
      else if (relation.foreignKey !== field.name) {
        issues.push(
          `${at}: a belongsTo field must be named after the foreign key "${relation.foreignKey}"`,
        );
      }
    }
    if (field.type === 'file') {
      if (!Array.isArray(field.accept) || field.accept.length === 0) {
        issues.push(`${at}: a file field must declare a non-empty accept list of MIME types`);
      } else {
        for (const pattern of field.accept) {
          if (!isValidMimePattern(pattern)) {
            issues.push(
              `${at}: accept entry ${JSON.stringify(pattern)} must be a valid MIME type (e.g. "image/png" or "image/*")`,
            );
          }
        }
      }
      if (
        typeof field.maxSize !== 'number' ||
        !Number.isSafeInteger(field.maxSize) ||
        field.maxSize <= 0
      ) {
        issues.push(`${at}: maxSize must be a positive integer (bytes)`);
      }
      if (field.multiple !== undefined && typeof field.multiple !== 'boolean') {
        issues.push(`${at}: multiple must be a boolean`);
      }
    }
  });
  const leaves = walkSchema(nodes).map(({ leaf }) => leaf);
  issues.push(
    ...checkPasswordFields(leaves, (index) =>
      form.schema === undefined
        ? `form.fields[${index}]`
        : `form field ${index} (${JSON.stringify(leaves[index]?.name)})`,
    ),
  );
}

/** Table keys added in WP2.0 (`queryBuilder`; the action lists are checked by `checkActions`). */
function checkTableF2(
  table: TableDefinition,
  checkPath: (where: string, path: unknown) => void,
  issues: string[],
): void {
  const seen = new Set<string>();
  for (const [index, path] of (table.queryBuilder ?? []).entries()) {
    checkPath(`table.queryBuilder[${index}]`, path);
    if (seen.has(path)) issues.push(`table.queryBuilder: "${path}" appears twice`);
    seen.add(path);
  }
}

function checkGlobalSearch(
  definition: LooseDefinition,
  checkPath: (where: string, path: unknown) => void,
  issues: string[],
): void {
  const globalSearch = definition.globalSearch;
  if (globalSearch === undefined || globalSearch === false) return;
  if (definition.recordTitle === undefined) {
    issues.push('globalSearch: needs a recordTitle (the title of each result)');
  }
  if (globalSearch === true) return;
  if (typeof globalSearch !== 'object' || globalSearch === null) {
    issues.push('globalSearch: must be true or { fields?, details?, limit? }');
    return;
  }
  if (globalSearch.fields !== undefined && globalSearch.fields.length === 0) {
    issues.push('globalSearch.fields: must not be empty');
  }
  for (const [index, path] of (globalSearch.fields ?? []).entries()) {
    checkPath(`globalSearch.fields[${index}]`, path);
  }
  for (const [index, path] of (globalSearch.details ?? []).entries()) {
    checkPath(`globalSearch.details[${index}]`, path);
  }
  const limit = globalSearch.limit;
  if (
    limit !== undefined &&
    (!Number.isInteger(limit) || limit < 1 || limit > MAX_GLOBAL_SEARCH_LIMIT)
  ) {
    issues.push(`globalSearch.limit: must be an integer between 1 and ${MAX_GLOBAL_SEARCH_LIMIT}`);
  }
}

/**
 * Soft deletes: the field is a nullable date-time of the record schema, and never writable through
 * `input`/`update` (only delete and restore change it, docs/protocol.md §18).
 */
function checkSoftDeletes(
  definition: LooseDefinition,
  softDeletes: ResolvedSoftDeletes | undefined,
  recordKeys: ReadonlySet<string>,
  issues: string[],
): void {
  if (definition.softDeletes !== undefined && typeof definition.softDeletes !== 'boolean') {
    if (typeof definition.softDeletes !== 'object' || definition.softDeletes === null) {
      issues.push('softDeletes: must be true or { field }');
      return;
    }
  }
  if (!softDeletes) return;
  const field = softDeletes.field;
  if (!recordKeys.has(field)) {
    issues.push(`softDeletes: "${field}" is not a key of schema (the record must select it)`);
  } else {
    const info = describeZodField(definition.schema.shape[field] as z.core.$ZodType);
    if (info.type !== 'datetime' || !info.nullable) {
      issues.push(
        `softDeletes: "${field}" must be a nullable date-time (z.iso.datetime().nullable())`,
      );
    }
  }
  for (const [label, schema] of [
    ['input', definition.input],
    ['update', definition.update],
  ] as const) {
    if (schema && Object.hasOwn(schema.shape, field)) {
      issues.push(`${label}: "${field}" is the soft-delete column; only delete/restore write it`);
    }
  }
}
