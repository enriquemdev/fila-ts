/**
 * Shape of the metadata emitted by fila-ts' Prisma generator (spike S1 §1; implemented in WP1.1).
 * The generator writes `export const filaMetadata = { … } as const satisfies ModelMetadata` into the
 * host app. It describes the database; it never authorizes anything by itself (the resource does).
 */

/** Prisma scalar types. Enum fields have `kind: 'enum'` and the enum name as `type`. */
export type PrismaScalarType =
  | 'String'
  | 'Int'
  | 'BigInt'
  | 'Float'
  | 'Decimal'
  | 'Boolean'
  | 'DateTime'
  | 'Json'
  | 'Bytes';

/** DMMF field kind: `object` is a relation field. */
export type FieldKind = 'scalar' | 'enum' | 'object' | 'unsupported';

/** DMMF default: a literal, a list literal, or a function such as `autoincrement()` / `now()`. */
export type FieldDefaultMeta =
  | string
  | number
  | boolean
  | null
  | readonly (string | number | boolean | null)[]
  | { readonly name: string; readonly args: readonly (string | number | boolean | null)[] };

export interface FieldMeta {
  readonly name: string;
  readonly dbName?: string | null;
  readonly kind: FieldKind;
  /** Scalar type (`PrismaScalarType`), enum name or related model name. */
  readonly type: string;
  readonly isList: boolean;
  /** `false` means nullable (`String?`). */
  readonly isRequired: boolean;
  readonly isId: boolean;
  readonly isUnique: boolean;
  /** `true` on scalar foreign keys (`customerId`). They are still writable through the scalar. */
  readonly isReadOnly: boolean;
  readonly isUpdatedAt: boolean;
  readonly hasDefaultValue: boolean;
  readonly default?: FieldDefaultMeta;
  /** `@db.*` attribute, e.g. `['Decimal', ['10', '2']]`, `['Date', []]`, `['Uuid', []]`. */
  readonly nativeType?: readonly [string, readonly string[]] | null;
  readonly relationName?: string | null;
  /** On the side that owns the foreign key: the scalar field(s), e.g. `['customerId']`. */
  readonly relationFromFields?: readonly string[] | null;
  readonly relationToFields?: readonly string[] | null;
  readonly relationOnDelete?: string | null;
  /** `///` comments in the schema. */
  readonly documentation?: string | null;
}

export interface ModelMeta {
  readonly name: string;
  readonly dbName: string | null;
  /** Fields by name, in schema order. */
  readonly fields: Readonly<Record<string, FieldMeta>>;
  /** Compound primary key (`@@id([a, b])`); `null` when the key is a single `@id` field. */
  readonly primaryKey: readonly string[] | null;
  /** Compound unique constraints (`@@unique([a, b])`). */
  readonly uniqueFields: readonly (readonly string[])[];
}

export interface ConstraintMeta {
  readonly model: string;
  readonly kind: 'primaryKey' | 'unique' | 'foreignKey';
  /** Prisma field names (not column names). */
  readonly fields: readonly string[];
}

export interface ModelMetadata {
  readonly models: Readonly<Record<string, ModelMeta>>;
  /** Enum name → values. */
  readonly enums: Readonly<Record<string, readonly string[]>>;
  /**
   * Database constraint name → fields (`Customer_email_key` → `['email']`). Prisma 7 with driver
   * adapters only reports the constraint name on P2002/P2003 (S1 §5).
   */
  readonly constraints: Readonly<Record<string, ConstraintMeta>>;
}

/** `metadata.models[name]`, without falling into `Object.prototype`. */
export function getModelMeta(metadata: ModelMetadata, model: string): ModelMeta | undefined {
  return Object.hasOwn(metadata.models, model) ? metadata.models[model] : undefined;
}

/** `model.fields[name]`, without falling into `Object.prototype`. */
export function getFieldMeta(model: ModelMeta, field: string): FieldMeta | undefined {
  return Object.hasOwn(model.fields, field) ? model.fields[field] : undefined;
}

/**
 * Cardinality of a relation field (S1 §1): the side with `relationFromFields` owns the foreign key
 * (`belongsTo`); a list is `hasMany`; otherwise `hasOne`. `undefined` for non-relation fields.
 */
export function relationKind(field: FieldMeta): 'belongsTo' | 'hasOne' | 'hasMany' | undefined {
  if (field.kind !== 'object') return undefined;
  if (field.isList) return 'hasMany';
  return field.relationFromFields?.length ? 'belongsTo' : 'hasOne';
}
