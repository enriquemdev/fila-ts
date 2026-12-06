/**
 * Prisma errors → `FilaErrorBody` (docs/protocol.md §9). Duck-typed on `name`/`code`/`meta`, so it
 * works with any copy of the host's Prisma client and never imports it. Prisma's own messages are
 * never forwarded: they can contain the query, the schema or excerpts of server source (S1 §5).
 */
import {
  addFieldError,
  type FieldErrors,
  type FilaErrorBody,
  FORM_ERROR_KEY,
  filaError,
  getFieldMeta,
  getModelMeta,
  type ModelMetadata,
  notFoundError,
  validationError,
} from '@fila-ts/core';

export const UNIQUE_MESSAGE = 'Has already been taken';

/**
 * Data errors of the database (WP1.1 review I5): a body the resource's zod schema did not bound
 * tightly enough. They are 422 under `_form` with a generic message — the driver adapter does not
 * name the column (P2000 says "Column: (not available)"), and Prisma's text is never forwarded.
 */
export const DATA_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  P2000: 'A value is too long for its database column',
  P2007: 'A value has an invalid format for its database column',
  P2011: 'A required value is missing',
  P2020: 'A value is out of range for its database column',
});

const PRISMA_ERROR_NAMES = new Set([
  'PrismaClientKnownRequestError',
  'PrismaClientUnknownRequestError',
  'PrismaClientValidationError',
  'PrismaClientInitializationError',
  'PrismaClientRustPanicError',
]);

interface PrismaErrorLike {
  readonly name: string;
  readonly code?: unknown;
  readonly meta?: unknown;
}

/** Whether `error` is one of Prisma's client errors (any copy of the client). */
export function isPrismaError(error: unknown): error is PrismaErrorLike {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { name?: unknown }).name === 'string' &&
    PRISMA_ERROR_NAMES.has((error as { name: string }).name)
  );
}

/**
 * Maps a Prisma error to the protocol's error body; `undefined` when `error` is not a Prisma error
 * (the caller decides, normally a 500).
 *
 * - P2002 (unique) → 422 `unique` with `Has already been taken` under each field of the violated
 *   constraint, found through `metadata.constraints` (Prisma 7 with driver adapters only reports
 *   the constraint name). Unknown constraint → under `_form`.
 * - P2025 (record not found, e.g. update/delete of a missing id) → 404 `not_found`.
 * - P2003 (foreign key) → 409 `conflict`, generic message.
 * - P2000 (too long), P2007 (invalid format, e.g. not a uuid), P2011 (NOT NULL), P2020 (out of
 *   range) → 422 `validation` under `_form`, generic message (`DATA_ERROR_MESSAGES`).
 * - P2034 (serialization failure or deadlock) → 409 `conflict`: the client may retry.
 * - Anything else (validation errors included: they mean the server built a bad query) → 500
 *   `internal`. Log the original error server-side; never send it.
 */
export function prismaErrorToFilaError(
  error: unknown,
  metadata: ModelMetadata,
  scope?: UniqueScope,
): FilaErrorBody | undefined {
  if (!isPrismaError(error)) return undefined;
  if (error.name !== 'PrismaClientKnownRequestError') {
    return filaError('internal', 'Internal server error');
  }
  switch (error.code) {
    case 'P2002': {
      const fields = scopedUniqueFields(error.meta, metadata, scope);
      const errors: FieldErrors = {};
      for (const field of fields.length > 0 ? fields : [FORM_ERROR_KEY]) {
        addFieldError(errors, field, UNIQUE_MESSAGE);
      }
      return filaError('unique', 'Validation failed', errors);
    }
    case 'P2025':
      return notFoundError();
    case 'P2003':
      return filaError(
        'conflict',
        'The operation conflicts with related records (the record is in use or references a missing record)',
      );
    case 'P2000':
    case 'P2007':
    case 'P2011':
    case 'P2020':
      return validationError({
        [FORM_ERROR_KEY]: [DATA_ERROR_MESSAGES[error.code] ?? 'Invalid value'],
      });
    case 'P2034':
      return filaError('conflict', 'The operation conflicted with a concurrent change; try again');
    default:
      return filaError('internal', 'Internal server error');
  }
}

/**
 * What the resource being written may name in a unique violation: its model and the keys of its
 * `input`/`update`. A P2002 of another model (a hook writing elsewhere) or on columns the resource
 * does not expose (`resetToken`) is answered under `_form` without naming any field (Gate F1, Gemini
 * I2; WP1.2 N2).
 */
export interface UniqueScope {
  readonly model: string;
  readonly fields: ReadonlySet<string>;
}

function scopedUniqueFields(
  meta: unknown,
  metadata: ModelMetadata,
  scope: UniqueScope | undefined,
): readonly string[] {
  const { model, fields } = uniqueConstraint(meta, metadata);
  if (!scope) return fields;
  if (model !== scope.model || !fields.every((field) => scope.fields.has(field))) return [];
  return fields;
}

/** Prisma field names of the unique constraint a P2002 reports (empty when unknown). */
export function uniqueFields(meta: unknown, metadata: ModelMetadata): readonly string[] {
  return uniqueConstraint(meta, metadata).fields;
}

/** The model and fields of the unique constraint a P2002 reports (`fields` empty when unknown). */
function uniqueConstraint(
  meta: unknown,
  metadata: ModelMetadata,
): { readonly model: string | undefined; readonly fields: readonly string[] } {
  const cause = read(read(meta, 'driverAdapterError'), 'cause');
  const constraint = read(cause, 'constraint');
  const index = read(constraint, 'index');
  const byName = (name: string) => {
    const known = Object.hasOwn(metadata.constraints, name)
      ? metadata.constraints[name]
      : undefined;
    return known && known.kind !== 'foreignKey'
      ? { model: known.model, fields: known.fields }
      : undefined;
  };
  if (typeof index === 'string') {
    const found = byName(index);
    if (found) return found;
  }
  const modelName = read(meta, 'modelName');
  const model = typeof modelName === 'string' ? modelName : undefined;
  // Some drivers report the columns instead of the index name.
  const columns = read(constraint, 'fields');
  if (isStringArray(columns) && model) {
    return { model, fields: columnsToFields(columns, model, metadata) };
  }
  // Without driver adapters, `meta.target` holds the fields (or the constraint name).
  const target = read(meta, 'target');
  if (isStringArray(target) && model) {
    return { model, fields: columnsToFields(target, model, metadata) };
  }
  if (typeof target === 'string') {
    const found = byName(target);
    if (found) return found;
  }
  return { model, fields: [] };
}

function columnsToFields(
  columns: readonly string[],
  modelName: string,
  metadata: ModelMetadata,
): readonly string[] {
  const model = getModelMeta(metadata, modelName);
  if (!model) return [];
  const fields: string[] = [];
  for (const column of columns) {
    const name = column.replace(/^"|"$/g, '');
    const field =
      Object.values(model.fields).find(
        (f) => f.kind !== 'object' && (f.dbName ?? f.name) === name,
      ) ?? getFieldMeta(model, name);
    if (!field) return [];
    fields.push(field.name);
  }
  return fields;
}

function read(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string')
  );
}
