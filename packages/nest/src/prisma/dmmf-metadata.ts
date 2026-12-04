/**
 * DMMF → `ModelMetadata` (the shape `@fila-ts/core` defines). Pure: the Prisma generator (`bin`)
 * feeds it the DMMF of the host's schema and writes the result as a TS module. Typed structurally
 * (`DmmfDatamodelLike`) so the public API does not depend on Prisma's DMMF package.
 */
import type {
  ConstraintMeta,
  FieldDefaultMeta,
  FieldKind,
  FieldMeta,
  ModelMeta,
  ModelMetadata,
} from '@fila-ts/core';

type DmmfScalar = string | number | boolean;

/** The parts of a DMMF field the metadata needs (`@prisma/dmmf` `Field`). */
export interface DmmfFieldLike {
  readonly name: string;
  readonly dbName?: string | null;
  readonly kind: string;
  readonly type: string;
  readonly isList: boolean;
  readonly isRequired: boolean;
  readonly isId: boolean;
  readonly isUnique: boolean;
  readonly isReadOnly: boolean;
  readonly isUpdatedAt?: boolean;
  readonly hasDefaultValue: boolean;
  readonly default?:
    | DmmfScalar
    | readonly DmmfScalar[]
    | { readonly name: string; readonly args: readonly DmmfScalar[] };
  readonly nativeType?: readonly [string, readonly string[]] | null;
  readonly relationName?: string;
  readonly relationFromFields?: readonly string[];
  readonly relationToFields?: readonly string[];
  readonly relationOnDelete?: string;
  readonly documentation?: string;
}

export interface DmmfModelLike {
  readonly name: string;
  readonly dbName: string | null;
  readonly fields: readonly DmmfFieldLike[];
  readonly primaryKey: { readonly fields: readonly string[] } | null;
  readonly uniqueFields: readonly (readonly string[])[];
}

export interface DmmfIndexLike {
  readonly model: string;
  readonly type: string;
  /** Explicit database name (`map:`); absent when Prisma's default name applies. */
  readonly dbName?: string;
  readonly fields: readonly { readonly name: string }[];
}

/** The parts of `dmmf.datamodel` the metadata needs. */
export interface DmmfDatamodelLike {
  readonly models: readonly DmmfModelLike[];
  readonly enums: readonly {
    readonly name: string;
    readonly values: readonly { name: string }[];
  }[];
  readonly indexes: readonly DmmfIndexLike[];
}

const FIELD_KINDS: readonly FieldKind[] = ['scalar', 'enum', 'object', 'unsupported'];

/** Postgres truncates identifiers to 63 bytes; Prisma's default names are built to fit. */
const MAX_IDENTIFIER_BYTES = 63;

/**
 * Builds the metadata of a Prisma schema: models and fields in schema order, enums, and the map of
 * database constraint names → fields used to answer P2002 with the right field (spike S1 §5).
 *
 * Constraint names come from `map:` when the schema sets one; otherwise from Prisma's naming
 * convention for PostgreSQL (`{table}_pkey`, `{table}_{columns}_key`, `{table}_{columns}_fkey`,
 * truncated like Prisma does to 63 bytes). The DMMF does not expose `@relation(map: …)`, so a
 * renamed foreign key is listed under its default name (only used for diagnostics: P2003 maps to a
 * generic 409 anyway).
 */
export function buildModelMetadata(datamodel: DmmfDatamodelLike): ModelMetadata {
  const models: Record<string, ModelMeta> = {};
  const constraints: Record<string, ConstraintMeta> = {};
  const byName = new Map(datamodel.models.map((model) => [model.name, model]));

  for (const model of datamodel.models) {
    const fields: Record<string, FieldMeta> = {};
    for (const field of model.fields) define(fields, field.name, fieldMeta(model, field));
    define(models, model.name, {
      name: model.name,
      dbName: model.dbName,
      fields,
      primaryKey: model.primaryKey ? [...model.primaryKey.fields] : null,
      uniqueFields: model.uniqueFields.map((fields) => [...fields]),
    });
  }

  const columnsOf = (model: DmmfModelLike, names: readonly string[]) =>
    names.map((name) => {
      const field = model.fields.find((f) => f.name === name);
      if (!field) throw new Error(`${model.name}: unknown field "${name}" in an index`);
      return field.dbName ?? field.name;
    });

  for (const index of datamodel.indexes) {
    if (index.type !== 'id' && index.type !== 'unique') continue;
    const model = byName.get(index.model);
    if (!model) throw new Error(`Index on unknown model "${index.model}"`);
    const table = model.dbName ?? model.name;
    const fields = index.fields.map((field) => field.name);
    const name =
      index.dbName ??
      (index.type === 'id'
        ? primaryKeyName(table)
        : constraintName(table, columnsOf(model, fields), 'key'));
    define(constraints, name, {
      model: model.name,
      kind: index.type === 'id' ? 'primaryKey' : 'unique',
      fields,
    });
  }

  for (const model of datamodel.models) {
    const table = model.dbName ?? model.name;
    for (const field of model.fields) {
      const from = field.relationFromFields ?? [];
      if (field.kind !== 'object' || from.length === 0) continue;
      const name = constraintName(table, columnsOf(model, from), 'fkey');
      if (!Object.hasOwn(constraints, name)) {
        define(constraints, name, { model: model.name, kind: 'foreignKey', fields: [...from] });
      }
    }
  }

  const enums: Record<string, readonly string[]> = {};
  for (const enumeration of datamodel.enums) {
    define(
      enums,
      enumeration.name,
      enumeration.values.map((value) => value.name),
    );
  }
  return { models, enums, constraints };
}

function fieldMeta(model: DmmfModelLike, field: DmmfFieldLike): FieldMeta {
  if (!(FIELD_KINDS as readonly string[]).includes(field.kind)) {
    throw new Error(`${model.name}.${field.name}: unknown field kind "${field.kind}"`);
  }
  const meta: FieldMeta = {
    name: field.name,
    kind: field.kind as FieldKind,
    type: field.type,
    isList: field.isList,
    isRequired: field.isRequired,
    isId: field.isId,
    isUnique: field.isUnique,
    isReadOnly: field.isReadOnly,
    isUpdatedAt: field.isUpdatedAt ?? false,
    hasDefaultValue: field.hasDefaultValue,
    ...(field.dbName ? { dbName: field.dbName } : {}),
    ...(field.default !== undefined ? { default: defaultMeta(field.default) } : {}),
    ...(field.nativeType ? { nativeType: [field.nativeType[0], [...field.nativeType[1]]] } : {}),
    ...(field.relationName ? { relationName: field.relationName } : {}),
    ...(field.kind === 'object'
      ? {
          relationFromFields: [...(field.relationFromFields ?? [])],
          relationToFields: [...(field.relationToFields ?? [])],
        }
      : {}),
    ...(field.relationOnDelete ? { relationOnDelete: field.relationOnDelete } : {}),
    ...(field.documentation ? { documentation: field.documentation } : {}),
  };
  return meta;
}

function defaultMeta(value: NonNullable<DmmfFieldLike['default']>): FieldDefaultMeta {
  if (Array.isArray(value)) return [...value];
  if (typeof value === 'object') {
    const call = value as { readonly name: string; readonly args: readonly DmmfScalar[] };
    return { name: call.name, args: [...call.args] };
  }
  return value as DmmfScalar;
}

/** `{table}_pkey`, with the table truncated so the name fits in 63 bytes (Prisma's rule). */
export function primaryKeyName(table: string): string {
  return `${truncateBytes(table, MAX_IDENTIFIER_BYTES - '_pkey'.length)}_pkey`;
}

/** `{table}_{columns}_{suffix}`, truncated before the suffix to fit in 63 bytes (Prisma's rule). */
export function constraintName(
  table: string,
  columns: readonly string[],
  suffix: 'key' | 'fkey',
): string {
  const base = `${table}_${columns.join('_')}`;
  return `${truncateBytes(base, MAX_IDENTIFIER_BYTES - suffix.length - 1)}_${suffix}`;
}

function truncateBytes(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  let result = '';
  let bytes = 0;
  for (const char of value) {
    const size = encoder.encode(char).length;
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result;
}

/** Assigns an own property, whatever the key (`__proto__` included). */
function define<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
