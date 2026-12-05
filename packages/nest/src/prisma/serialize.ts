/**
 * Prisma row → JSON record of the protocol (docs/protocol.md §2): only the whitelisted keys (the
 * record schema's, plus each `belongsTo` relation with its `select`, or `null`), and JSON-safe
 * values: `Decimal` → canonical string (`"49.9"`), `BigInt` → string, `DateTime` → ISO 8601 UTC,
 * `@db.Date` → `YYYY-MM-DD` (what a `z.iso.date()` record field expects), `Bytes` → base64.
 */
import {
  type FieldMeta,
  getFieldMeta,
  getModelMeta,
  type ModelMeta,
  type ModelMetadata,
  ResourceDefinitionError,
  type ResourceWhitelist,
} from '@fila-ts/core';

export type JsonRecord = Record<string, unknown>;

/** Serializes the rows of one resource. Build it once per resource. */
export type RecordSerializer = (row: unknown) => JsonRecord;

type Converter = (value: unknown) => unknown;

export function createRecordSerializer(
  whitelist: ResourceWhitelist,
  metadata: ModelMetadata,
): RecordSerializer {
  // Startup errors use the same format as the whitelist and the compiler (WP1.1 review I7).
  const model = getModelMeta(metadata, whitelist.model);
  const issues: string[] = [];
  if (!model) issues.push(`model ${whitelist.model} is not in the Prisma metadata`);
  const relations: { name: string; fields: [string, Converter][] }[] = [];
  for (const relation of whitelist.relations.values()) {
    const target = getModelMeta(metadata, relation.model);
    if (!target) issues.push(`model ${relation.model} is not in the Prisma metadata`);
    else relations.push({ name: relation.name, fields: converters(target, relation.select) });
  }
  if (!model || issues.length > 0) throw new ResourceDefinitionError(whitelist.resource, issues);
  const own = converters(model, whitelist.select);

  return (row: unknown): JsonRecord => {
    if (typeof row !== 'object' || row === null) throw new Error('Expected a database row');
    const record = pick(row, own);
    for (const relation of relations) {
      if (!Object.hasOwn(row, relation.name)) continue;
      const related = (row as Record<string, unknown>)[relation.name];
      define(
        record,
        relation.name,
        related === null || related === undefined ? null : pick(related, relation.fields),
      );
    }
    return record;
  };
}

/**
 * Converts one value to its JSON form without metadata (Decimal-like, bigint, Date, bytes);
 * everything else is returned as is.
 */
export function toJsonValue(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return isoString(value);
  if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
  if (isDecimalLike(value)) return decimalString(value);
  return value;
}

function converters(model: ModelMeta, keys: readonly string[]): [string, Converter][] {
  return keys.map((key) => [key, converterFor(getFieldMeta(model, key))]);
}

function converterFor(field: FieldMeta | undefined): Converter {
  if (!field || field.isList) return deep;
  if (field.type === 'DateTime' && field.nativeType?.[0] === 'Date') {
    return (value) => (value instanceof Date ? isoString(value).slice(0, 10) : toJsonValue(value));
  }
  if (field.type === 'Decimal') {
    return (value) =>
      typeof value === 'object' &&
      value !== null &&
      typeof (value as DecimalLike).toFixed === 'function'
        ? decimalString(value as DecimalLike)
        : toJsonValue(value);
  }
  return toJsonValue;
}

function deep(value: unknown): unknown {
  return Array.isArray(value) ? value.map(toJsonValue) : toJsonValue(value);
}

function pick(row: object, fields: readonly [string, Converter][]): JsonRecord {
  const record: JsonRecord = {};
  for (const [key, convert] of fields) {
    if (!Object.hasOwn(row, key)) continue;
    const value = (row as Record<string, unknown>)[key];
    define(record, key, value === null || value === undefined ? null : convert(value));
  }
  return record;
}

interface DecimalLike {
  toFixed(): string;
}

export function isDecimalLike(value: unknown): value is DecimalLike {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    toFixed?: unknown;
    constructor?: { name?: unknown };
    d?: unknown;
    e?: unknown;
    s?: unknown;
  };
  if (typeof candidate.toFixed !== 'function') return false;
  // decimal.js (Prisma's Decimal): the class name may be minified, its fields are not.
  return (
    candidate.constructor?.name === 'Decimal' ||
    (Array.isArray(candidate.d) &&
      typeof candidate.e === 'number' &&
      typeof candidate.s === 'number')
  );
}

/** Normal notation, no trailing zeros, never `-0` (Decimal.js `toFixed()` without arguments). */
function decimalString(value: DecimalLike): string {
  const text = value.toFixed();
  return text === '-0' ? '0' : text;
}

function isoString(value: Date): string {
  if (Number.isNaN(value.getTime())) throw new Error('Invalid date in a database row');
  return value.toISOString();
}

function define(target: JsonRecord, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
