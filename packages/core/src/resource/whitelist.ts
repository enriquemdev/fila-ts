/**
 * `deriveWhitelist`: everything the protocol allows for a resource, derived from its definition
 * (never written by hand), optionally checked and completed with the Prisma metadata.
 */
import type { z } from 'zod';
import type { IdCodec } from '../protocol/ids.ts';
import { HARD_MAX_PER_PAGE, MAX_PER_PAGE } from '../protocol/limits.ts';
import { type FieldType, type NumberKind, operatorsFor } from '../protocol/operators.ts';
import type { Sort } from '../protocol/types.ts';
import type {
  ResourceWhitelist,
  WhitelistField,
  WhitelistRelation,
} from '../protocol/whitelist.ts';
import { ResourceDefinitionError } from './define-resource.ts';
import { deriveFase2 } from './derive-f2.ts';
import { describeZodField, type ZodFieldInfo } from './introspect.ts';
import {
  type FieldMeta,
  getFieldMeta,
  getModelMeta,
  type ModelMeta,
  type ModelMetadata,
} from './metadata.ts';
import type { AnyResource, BelongsToRelation, Column, TableFilter } from './types.ts';

interface Described {
  readonly type: FieldType | undefined;
  readonly nullable: boolean;
  readonly numberKind?: NumberKind;
  readonly values?: readonly string[];
  readonly idCodec?: IdCodec;
}

type MutableField = { -readonly [K in keyof WhitelistField]: WhitelistField[K] };

const ZOD_TYPES_FOR: Record<string, readonly (FieldType | undefined)[]> = {
  String: ['string', 'enum', 'id', undefined],
  Int: ['number', 'id', undefined],
  BigInt: ['number', 'string', 'id', undefined],
  Float: ['number', undefined],
  Decimal: ['number', 'string', undefined],
  Boolean: ['boolean', undefined],
  DateTime: ['datetime', 'date', undefined],
};

const NUMBER_KINDS: Record<string, NumberKind> = {
  Int: 'int',
  BigInt: 'bigint',
  Float: 'float',
  Decimal: 'decimal',
};

/** Codec kinds that fit each Prisma type of a primary or foreign key. */
const ID_KINDS: Record<string, readonly string[]> = {
  Int: ['int'],
  String: ['uuid', 'string'],
};

/** Options of `deriveWhitelist` that do not come from the resource (docs/protocol.md §20.10). */
export interface DeriveWhitelistOptions {
  /**
   * The module's (server) or panel's (client) page cap; `table.maxPerPage` wins over it. Default
   * `MAX_PER_PAGE`.
   */
  readonly maxPerPage?: number;
}

/**
 * Derives the whitelist of a resource (docs/protocol.md §3):
 * - `id` is always filterable (`eq`, `ne`, `in`, `nin`), so clients can fetch several records by id;
 * - fields of `table.filters` are filterable with every operator of their type (plus `null`/`nnull`
 *   when nullable); `sortable` columns are sortable; `table.search` fields are searchable;
 * - `relation.field` paths are allowed only through declared `belongsTo` relations.
 *
 * Types come from the zod schemas. With `metadata` (the server always passes it), the resource is
 * also checked against the database — model, fields, relations, enum values, writable keys — and the
 * database decides nullability and number kinds. Throws `ResourceDefinitionError` listing every
 * problem.
 */
export function deriveWhitelist(
  resource: AnyResource,
  metadata?: ModelMetadata,
  options: DeriveWhitelistOptions = {},
): ResourceWhitelist {
  const issues: string[] = [];
  const model = metadata ? getModelMeta(metadata, resource.model) : undefined;
  if (metadata && !model)
    issues.push(`model "${resource.model}" does not exist in the Prisma metadata`);

  // ── relations ──
  const targets = new Map<string, AnyResource>();
  const relationSpecs = new Map<string, Omit<WhitelistRelation, 'select'>>();
  for (const [name, relation] of Object.entries(resource.relations)) {
    const spec = deriveRelation(resource, name, relation, model, metadata, issues);
    if (spec) {
      targets.set(name, spec.target);
      relationSpecs.set(name, spec.relation);
    }
  }
  const foreignKeys = new Map<string, IdCodec>();
  for (const [name, relation] of Object.entries(resource.relations)) {
    const target = targets.get(name);
    if (target) foreignKeys.set(relation.foreignKey, target.id);
  }

  // ── field descriptions ──
  const describeOwn = (path: string, where: string): Described | undefined => {
    if (!Object.hasOwn(resource.schema.shape, path)) {
      issues.push(`${where}: "${path}" is not a key of schema`);
      return undefined;
    }
    const zod = describeZodField(resource.schema.shape[path] as z.core.$ZodType);
    const idCodec = path === 'id' ? resource.id : foreignKeys.get(path);
    const fieldMeta = model ? getFieldMeta(model, path) : undefined;
    if (model && !fieldMeta) {
      issues.push(`${where}: field "${path}" does not exist in model ${resource.model}`);
      return undefined;
    }
    return reconcile(path, zod, idCodec, fieldMeta, metadata, where, issues);
  };

  const describe = (path: string, where: string): Described | undefined => {
    const dot = path.indexOf('.');
    if (dot < 0) return describeOwn(path, where);
    const relationName = path.slice(0, dot);
    const attribute = path.slice(dot + 1);
    const target = targets.get(relationName);
    if (!target) {
      if (!Object.hasOwn(resource.relations, relationName)) {
        issues.push(`${where}: "${relationName}" is not a relation of this resource`);
      }
      return undefined;
    }
    const described = describeTargetField(
      target,
      attribute,
      metadata,
      `${where} (${path})`,
      issues,
    );
    // Without a related record the attribute reads as NULL, so an optional relation makes every
    // path through it nullable (docs/protocol.md §5.4).
    return described && { ...described, nullable: described.nullable || isOptional(relationName) };
  };

  const isOptional = (relationName: string): boolean => {
    const foreignKey = resource.relations[relationName]?.foreignKey;
    if (foreignKey === undefined || !Object.hasOwn(resource.schema.shape, foreignKey)) return false;
    const fieldMeta = model ? getFieldMeta(model, foreignKey) : undefined;
    if (fieldMeta) return !fieldMeta.isRequired;
    return describeZodField(resource.schema.shape[foreignKey] as z.core.$ZodType).nullable;
  };

  // ── whitelist entries ──
  const fields = new Map<string, MutableField>();
  const relationSelects = new Map<string, Set<string>>();
  const entry = (path: string, where: string): MutableField | undefined => {
    const existing = fields.get(path);
    if (existing) return existing;
    const described = describe(path, where);
    if (!described) return undefined;
    if (!described.type) {
      issues.push(`${where}: "${path}" has no filterable or sortable type (object, list, JSON, …)`);
      return undefined;
    }
    const dot = path.indexOf('.');
    const field: MutableField = {
      path,
      type: described.type,
      nullable: described.nullable,
      filterable: false,
      sortable: false,
      searchable: false,
      operators: [],
      ...(described.numberKind ? { numberKind: described.numberKind } : {}),
      ...(described.values ? { values: described.values } : {}),
      ...(described.idCodec ? { idCodec: described.idCodec } : {}),
      ...(dot > 0 ? { relation: path.slice(0, dot) } : {}),
    };
    fields.set(path, field);
    return field;
  };

  const idField = entry('id', 'primary key');
  if (idField) {
    if (idField.type !== 'id') issues.push('primary key: "id" must be the record id');
    idField.filterable = true;
  }

  const { table } = resource;
  for (const [index, column] of table.columns.entries()) {
    const where = `table.columns[${index}]`;
    const described = column.sortable ? entry(column.field, where) : describe(column.field, where);
    if (!described) continue;
    if (column.sortable) (described as MutableField).sortable = true;
    checkColumn(column, described, where, issues);
    // Related attributes are returned only when a column shows them (plus id and title).
    const dot = column.field.indexOf('.');
    if (dot > 0)
      addRelationSelect(relationSelects, column.field.slice(0, dot), column.field.slice(dot + 1));
  }
  for (const [index, sort] of table.defaultSort.entries()) {
    // protocol.md §3: a field in `defaultSort` is sortable (the table sends it on the first load).
    const field = entry(sort.field, `table.defaultSort[${index}]`);
    if (field) (field as MutableField).sortable = true;
  }
  for (const [index, path] of table.search.entries()) {
    const where = `table.search[${index}]`;
    const field = entry(path, where);
    if (!field) continue;
    if (field.type !== 'string')
      issues.push(`${where}: "${path}" is ${field.type}; only string fields are searchable`);
    else field.searchable = true;
  }
  for (const [index, filter] of table.filters.entries()) {
    const where = `table.filters[${index}]`;
    const field = entry(filter.field, where);
    if (!field) continue;
    field.filterable = true;
    checkFilter(filter, field, where, issues);
  }
  // ── Fase 2 (WP2.0): query builder, infolist, global search, soft deletes, relation managers ──
  const fase2 = deriveFase2(resource, {
    entry,
    describe,
    checkColumn: (column, field, where) => checkColumn(column, field, where, issues),
    addRelationSelect: (relation, attribute) =>
      addRelationSelect(relationSelects, relation, attribute),
    model,
    formFieldTypes: FORM_FIELD_TYPES,
    issues,
  });
  for (const field of fields.values()) {
    field.operators = field.filterable ? operatorsFor(field.type, field.nullable) : [];
  }
  if (resource.recordTitle !== undefined) {
    const title = describe(resource.recordTitle, 'recordTitle');
    if (title && title.type !== 'string')
      issues.push(`recordTitle: "${resource.recordTitle}" must be a string field`);
  }

  // ── writable keys and form ──
  checkInput(resource, model, new Set(foreignKeys.keys()), issues);

  // ── page cap (docs/protocol.md §20.10) ──
  const maxPerPage = resolveMaxPerPage(resource, options.maxPerPage);
  checkPerPage(resource, maxPerPage, options.maxPerPage, issues);

  if (issues.length > 0) throw new ResourceDefinitionError(resource.name, [...new Set(issues)]);

  const relations = new Map<string, WhitelistRelation>();
  for (const [name, spec] of relationSpecs) {
    const select = relationSelects.get(name) ?? new Set();
    relations.set(
      name,
      Object.freeze({
        ...spec,
        select: Object.freeze([
          'id',
          ...[spec.titleAttribute, ...select].filter(
            (f, i, all) => f !== 'id' && all.indexOf(f) === i,
          ),
        ]),
      }),
    );
  }
  const frozenFields = new Map<string, WhitelistField>();
  for (const [path, field] of fields) {
    frozenFields.set(
      path,
      Object.freeze({ ...field, operators: Object.freeze([...field.operators]) }),
    );
  }
  return Object.freeze({
    resource: resource.name,
    model: resource.model,
    id: Object.freeze({ field: 'id', codec: resource.id }),
    fields: frozenFields,
    search: Object.freeze({
      fields: Object.freeze([...table.search]),
      splitTerms: table.splitSearchTerms,
    }),
    defaultSort: Object.freeze(table.defaultSort.map((sort): Sort => Object.freeze({ ...sort }))),
    perPage: Object.freeze({
      default: table.defaultPerPage,
      options: table.perPageOptions,
      max: maxPerPage,
    }),
    relations,
    select: Object.freeze(Object.keys(resource.schema.shape)),
    ...fase2,
  });
}

function addRelationSelect(
  selects: Map<string, Set<string>>,
  relation: string,
  attribute: string,
): void {
  let set = selects.get(relation);
  if (!set) {
    set = new Set();
    selects.set(relation, set);
  }
  set.add(attribute);
}

function deriveRelation(
  resource: AnyResource,
  name: string,
  relation: BelongsToRelation,
  model: ModelMeta | undefined,
  metadata: ModelMetadata | undefined,
  issues: string[],
): { target: AnyResource; relation: Omit<WhitelistRelation, 'select'> } | undefined {
  const where = `relation "${name}"`;
  let target: AnyResource | undefined;
  try {
    target = relation.resource();
  } catch (error) {
    issues.push(`${where}: resource() threw: ${(error as Error).message}`);
    return undefined;
  }
  if (!target || typeof target !== 'object' || !('schema' in target)) {
    issues.push(`${where}: resource() returned no resource (circular import evaluated too early?)`);
    return undefined;
  }
  const titleAttribute = relation.titleAttribute ?? target.recordTitle;
  if (!titleAttribute) {
    issues.push(`${where}: set titleAttribute, or recordTitle on resource "${target.name}"`);
    return undefined;
  }
  const searchFields = relation.searchable ?? [titleAttribute];
  if (searchFields.length === 0) {
    // `?search=` on options needs a field to match (docs/protocol.md §10.4, WP1.2 review I5).
    issues.push(
      `${where}: searchable must list at least one field (omit it to search by the title)`,
    );
  }
  for (const attribute of new Set([titleAttribute, ...searchFields])) {
    const described = describeTargetField(target, attribute, metadata, where, issues);
    if (described && described.type !== 'string') {
      issues.push(
        `${where}: "${target.name}.${attribute}" must be a string field (title / search)`,
      );
    }
  }
  if (model && metadata) {
    const field = getFieldMeta(model, name);
    const targetModel = getModelMeta(metadata, target.model);
    if (!field) {
      issues.push(`${where}: model ${resource.model} has no relation field "${name}"`);
    } else if (field.kind !== 'object' || field.isList) {
      issues.push(`${where}: "${name}" in model ${resource.model} is not a to-one relation`);
    } else {
      if (field.type !== target.model) {
        issues.push(
          `${where}: points to ${field.type} in the database, but resource "${target.name}" is ${target.model}`,
        );
      }
      const from = field.relationFromFields ?? [];
      if (from.length !== 1 || from[0] !== relation.foreignKey) {
        issues.push(
          `${where}: the database foreign key is [${from.join(', ')}], not "${relation.foreignKey}" (belongsTo needs the side that owns the key)`,
        );
      }
    }
    if (!targetModel)
      issues.push(`${where}: model ${target.model} does not exist in the Prisma metadata`);
  }
  return {
    target,
    relation: {
      name,
      kind: 'belongsTo',
      resource: target.name,
      model: target.model,
      foreignKey: relation.foreignKey,
      idCodec: target.id,
      titleAttribute,
      searchFields: Object.freeze([...searchFields]),
    },
  };
}

function describeTargetField(
  target: AnyResource,
  attribute: string,
  metadata: ModelMetadata | undefined,
  where: string,
  issues: string[],
): Described | undefined {
  if (!Object.hasOwn(target.schema.shape, attribute)) {
    issues.push(`${where}: "${attribute}" is not a key of resource "${target.name}"`);
    return undefined;
  }
  const zod = describeZodField(target.schema.shape[attribute] as z.core.$ZodType);
  const targetModel = metadata ? getModelMeta(metadata, target.model) : undefined;
  const fieldMeta = targetModel ? getFieldMeta(targetModel, attribute) : undefined;
  if (targetModel && !fieldMeta) {
    issues.push(`${where}: field "${attribute}" does not exist in model ${target.model}`);
    return undefined;
  }
  const idCodec = attribute === 'id' ? target.id : undefined;
  return reconcile(attribute, zod, idCodec, fieldMeta, metadata, where, issues);
}

/** Merges what zod says with what the database says (the database wins on nullability and kinds). */
function reconcile(
  path: string,
  zod: ZodFieldInfo,
  idCodec: IdCodec | undefined,
  field: FieldMeta | undefined,
  metadata: ModelMetadata | undefined,
  where: string,
  issues: string[],
): Described {
  if (idCodec) {
    if (zod.type !== undefined) {
      const expected = idCodec.kind === 'int' ? 'number' : 'string';
      if (zod.type !== expected && !(expected === 'string' && zod.type === 'enum')) {
        issues.push(
          `${where}: "${path}" is a ${zod.type} in the schema, but its id codec is ${idCodec.kind}`,
        );
      }
    }
  }
  if (!field) {
    if (idCodec) return { type: 'id', nullable: zod.nullable, idCodec };
    return { ...zod };
  }

  const nullable = !field.isRequired;
  if (field.kind === 'object') {
    issues.push(
      `${where}: "${path}" is a relation in the database; declare it in \`relations\` instead`,
    );
    return { type: undefined, nullable };
  }
  if (field.isList) return { type: undefined, nullable };
  if (idCodec) {
    const kinds = ID_KINDS[field.type] ?? [];
    if (!kinds.includes(idCodec.kind)) {
      issues.push(
        `${where}: "${path}" is ${field.type} in the database; the ${idCodec.kind} id codec does not fit`,
      );
    }
    if (path === 'id' && !field.isId)
      issues.push(`${where}: "id" is not the primary key in the database`);
    return { type: 'id', nullable, idCodec };
  }
  if (field.kind === 'enum') {
    const values =
      metadata && Object.hasOwn(metadata.enums, field.type)
        ? metadata.enums[field.type]
        : undefined;
    if (!values) {
      issues.push(`${where}: enum ${field.type} is missing from the Prisma metadata`);
      return { type: undefined, nullable };
    }
    if (zod.type !== undefined && zod.type !== 'enum' && zod.type !== 'string') {
      issues.push(
        `${where}: "${path}" is a ${zod.type} in the schema but enum ${field.type} in the database`,
      );
    }
    if (zod.values && !sameValues(zod.values, values)) {
      issues.push(
        `${where}: enum values of "${path}" (${zod.values.join(', ')}) differ from enum ${field.type} in the database (${values.join(', ')})`,
      );
    }
    return { type: 'enum', nullable, values };
  }
  if (field.kind !== 'scalar') return { type: undefined, nullable };
  const allowed = ZOD_TYPES_FOR[field.type];
  if (!allowed) return { type: undefined, nullable };
  if (!allowed.includes(zod.type)) {
    issues.push(
      `${where}: "${path}" is a ${zod.type ?? 'non-scalar'} in the schema but ${field.type} in the database`,
    );
  }
  switch (field.type) {
    case 'String':
      return zod.type === 'enum' && zod.values
        ? { type: 'enum', nullable, values: zod.values }
        : { type: 'string', nullable };
    case 'Boolean':
      return { type: 'boolean', nullable };
    case 'DateTime':
      return { type: field.nativeType?.[0] === 'Date' ? 'date' : 'datetime', nullable };
    default:
      return { type: 'number', nullable, numberKind: NUMBER_KINDS[field.type] ?? 'float' };
  }
}

function sameValues(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

const COLUMN_TYPES: Partial<Record<Column['type'], readonly FieldType[]>> = {
  boolean: ['boolean'],
  date: ['date', 'datetime'],
  datetime: ['date', 'datetime'],
  number: ['number'],
  money: ['number'],
};

function checkColumn(column: Column, field: Described, where: string, issues: string[]): void {
  const allowed = COLUMN_TYPES[column.type];
  if (allowed && field.type && !allowed.includes(field.type)) {
    issues.push(
      `${where}: a ${column.type} column needs a ${allowed.join(' or ')} field; "${column.field}" is ${field.type}`,
    );
  }
  if (column.type === 'badge' && field.type === 'enum' && field.values) {
    for (const key of Object.keys({ ...column.colors, ...column.labels })) {
      if (!field.values.includes(key))
        issues.push(`${where}: "${key}" is not a value of "${column.field}"`);
    }
  }
}

function checkFilter(filter: TableFilter, field: Described, where: string, issues: string[]): void {
  const type = field.type;
  switch (filter.type) {
    case 'select': {
      if (type === 'datetime' || type === 'date') {
        issues.push(`${where}: use a dateRange filter for ${type} fields`);
        return;
      }
      if (filter.relation !== undefined) return;
      if (!filter.options) {
        if (type !== 'enum')
          issues.push(`${where}: a select filter on a ${type} field needs options`);
        return;
      }
      for (const option of filter.options) {
        const ok =
          type === 'enum'
            ? typeof option.value === 'string' && (field.values ?? []).includes(option.value)
            : type === 'number'
              ? typeof option.value === 'number'
              : type === 'boolean'
                ? typeof option.value === 'boolean'
                : typeof option.value === 'string' || typeof option.value === 'number';
        if (!ok)
          issues.push(
            `${where}: option ${JSON.stringify(option.value)} is not a valid ${type} value`,
          );
      }
      return;
    }
    case 'ternary':
      if (filter.nullable) {
        if (!field.nullable)
          issues.push(`${where}: a nullable ternary filter needs a nullable field`);
      } else if (type !== 'boolean') {
        issues.push(`${where}: a ternary filter needs a boolean field (or nullable: true)`);
      }
      return;
    case 'dateRange':
      if (type !== 'date' && type !== 'datetime')
        issues.push(`${where}: a dateRange filter needs a date or datetime field`);
      return;
    case 'text':
      if (type !== 'string') issues.push(`${where}: a text filter needs a string field`);
      return;
  }
}

const FORM_FIELD_TYPES: Partial<Record<string, readonly FieldType[]>> = {
  text: ['string'],
  email: ['string'],
  textarea: ['string'],
  password: ['string'],
  number: ['number'],
  toggle: ['boolean'],
  date: ['date', 'datetime', 'string'],
  datetime: ['date', 'datetime', 'string'],
};

/** Unwraps optional/nullable/default/readonly wrappers to check if a schema is `z.array(z.string())`. */
function isStringArraySchema(schema: z.core.$ZodType): boolean {
  let current: z.core.$ZodType | undefined = schema;
  for (let guard = 0; guard < 32 && current; guard++) {
    const def = current._zod.def as unknown as {
      type: string;
      innerType?: z.core.$ZodType;
      element?: z.core.$ZodType;
    };
    if (
      def.type === 'optional' ||
      def.type === 'nullable' ||
      def.type === 'default' ||
      def.type === 'prefault' ||
      def.type === 'readonly' ||
      def.type === 'catch' ||
      def.type === 'nonoptional'
    ) {
      current = def.innerType;
      continue;
    }
    if (def.type === 'array' && def.element) {
      return describeZodField(def.element).type === 'string';
    }
    return false;
  }
  return false;
}

/** Form fields fit their input types; with metadata, input/update keys are writable columns. */
function checkInput(
  resource: AnyResource,
  model: ModelMeta | undefined,
  declaredForeignKeys: ReadonlySet<string>,
  issues: string[],
): void {
  for (const [index, field] of resource.form.fields.entries()) {
    const where = `form.fields[${index}]`;
    if (!Object.hasOwn(resource.input.shape, field.name)) continue;
    const fieldSchema = resource.input.shape[field.name] as z.core.$ZodType;
    const zod = describeZodField(fieldSchema);
    const allowed = FORM_FIELD_TYPES[field.type];
    if (allowed && zod.type && !allowed.includes(zod.type)) {
      issues.push(
        `${where}: a ${field.type} field needs a ${allowed.join(' or ')} input; "${field.name}" is ${zod.type}`,
      );
    }
    if (field.type === 'file') {
      if (field.multiple) {
        if (!isStringArraySchema(fieldSchema)) {
          issues.push(
            `${where}: a multiple file field needs a string array input (z.array(z.string()))`,
          );
        }
      } else if (zod.type !== 'string') {
        issues.push(
          `${where}: a file field needs a string input; "${field.name}" is ${zod.type ?? 'non-string'}`,
        );
      }
    }
    if (field.type === 'select' && !field.options && zod.type !== 'enum') {
      issues.push(`${where}: a select field needs options unless its input is an enum`);
    }
  }
  if (!model) return;
  // Foreign-key scalars of the model → the relation that owns them (to-one relations only).
  const foreignKeyOf = new Map<string, string>();
  for (const field of Object.values(model.fields)) {
    if (field.kind !== 'object' || field.isList) continue;
    for (const key of field.relationFromFields ?? []) foreignKeyOf.set(key, field.name);
  }
  // Virtual keys (WP2.9, docs/protocol.md §19.1) are the non-columns that are declared: they must
  // not collide with a column or relation; any other non-column input key is still an error.
  const virtual = new Set(resource.virtual ?? []);
  for (const key of virtual) {
    const field = getFieldMeta(model, key);
    if (field) {
      issues.push(
        `virtual: "${key}" is a ${field.kind === 'object' ? 'relation' : 'column'} of model ${resource.model}; a virtual field cannot have the name of a real field`,
      );
    }
  }
  for (const [label, schema] of [
    ['input', resource.input],
    ['update', resource.update],
  ] as const) {
    for (const key of Object.keys(schema.shape)) {
      if (virtual.has(key)) continue;
      const field = getFieldMeta(model, key);
      if (!field) issues.push(`${label}: "${key}" does not exist in model ${resource.model}`);
      else if (field.kind === 'object')
        issues.push(`${label}: "${key}" is a relation; write its foreign key instead`);
      else if (field.isUpdatedAt)
        issues.push(`${label}: "${key}" is @updatedAt and cannot be written`);
      else if (field.isId && field.hasDefaultValue) {
        issues.push(`${label}: "${key}" is a generated primary key and cannot be written`);
      } else if (foreignKeyOf.has(key) && !declaredForeignKeys.has(key)) {
        // Only a declared `belongsTo` checks the key against the target's scope on write
        // (docs/protocol.md §11.2): an undeclared foreign key would link records out of scope.
        issues.push(
          `${label}: "${key}" is the foreign key of relation "${foreignKeyOf.get(key)}" in the database; declare it with \`belongsTo\` in \`relations\` (its target's scope is checked on write) or remove it from ${label}`,
        );
      }
    }
  }
  for (const key of Object.keys(resource.schema.shape)) {
    const field = getFieldMeta(model, key);
    if (!field) issues.push(`schema: "${key}" does not exist in model ${resource.model}`);
    else if (field.kind === 'object')
      issues.push(`schema: "${key}" is a relation; declare it in \`relations\` instead`);
    else if (!field.isList) {
      // The client derives its whitelist from the schema alone, the server from the database; they
      // only agree if both say the same about null (docs/protocol.md §3, Gate F1 I3).
      const nullable = describeZodField(resource.schema.shape[key] as z.core.$ZodType).nullable;
      if (nullable && field.isRequired) {
        issues.push(
          `schema: "${key}" is nullable in the schema but required in the database; remove \`.nullable()\`/\`.optional()\` or make the column optional`,
        );
      } else if (!nullable && !field.isRequired) {
        issues.push(
          `schema: "${key}" is optional in the database but not nullable in the schema; add \`.nullable()\` (the record can carry null)`,
        );
      }
    }
  }
}

/**
 * The page cap of a resource (docs/protocol.md §20.10): `table.maxPerPage`, else the module's or
 * panel's `maxPerPage`, else `MAX_PER_PAGE`.
 */
export function resolveMaxPerPage(resource: AnyResource, panelMaxPerPage?: number): number {
  return resource.table.maxPerPage ?? panelMaxPerPage ?? MAX_PER_PAGE;
}

function checkPerPage(
  resource: AnyResource,
  maxPerPage: number,
  panelMaxPerPage: number | undefined,
  issues: string[],
): void {
  if (
    panelMaxPerPage !== undefined &&
    (!Number.isInteger(panelMaxPerPage) ||
      panelMaxPerPage < 1 ||
      panelMaxPerPage > HARD_MAX_PER_PAGE)
  ) {
    issues.push(
      `maxPerPage ${panelMaxPerPage} must be an integer between 1 and ${HARD_MAX_PER_PAGE}`,
    );
    return;
  }
  const { perPageOptions, defaultPerPage } = resource.table;
  const over = perPageOptions.filter((option) => option > maxPerPage);
  if (over.length > 0) {
    issues.push(
      `table.perPageOptions ${over.join(', ')} exceed the page cap ${maxPerPage} (set table.maxPerPage or the module/panel maxPerPage)`,
    );
  } else if (defaultPerPage > maxPerPage) {
    issues.push(`table.defaultPerPage ${defaultPerPage} exceeds the page cap ${maxPerPage}`);
  }
}
