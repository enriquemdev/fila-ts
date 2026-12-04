/**
 * Value schemas and helpers of the protocol (docs/protocol.md §5). The server's query parser and the
 * client's validation use the same functions, so both sides accept exactly the same values.
 */
import { z } from 'zod';
import { INT32_MAX, INT32_MIN, MAX_DATE, MAX_STRING_LENGTH, MIN_DATE } from './limits.ts';
import type { NumberKind } from './operators.ts';

const NUL = '\u0000';
const NUL_MESSAGE = 'Must not contain NUL (\\u0000) characters';

export interface ProtocolStringOptions {
  /** Maximum length. Default `MAX_STRING_LENGTH` (255). */
  max?: number;
}

/**
 * A string that is safe to send to Postgres: at most `max` characters and no NUL character (Postgres
 * rejects `\u0000` in text, which would otherwise surface as a 500). Use it for filter values and as
 * the base of string fields in resource schemas: `protocolString({ max: 100 }).trim().min(2)`
 * (zod runs checks in order, so `max` bounds the raw input, before `.trim()`).
 */
export function protocolString(options: ProtocolStringOptions = {}): z.ZodString {
  const max = options.max ?? MAX_STRING_LENGTH;
  return z
    .string()
    .max(max, { error: `Must have at most ${max} characters` })
    .refine((value) => !value.includes(NUL), { error: NUL_MESSAGE });
}

const MIN_INSTANT = Date.parse(`${MIN_DATE}T00:00:00.000Z`);
const MAX_INSTANT = Date.parse(`${MAX_DATE}T23:59:59.999Z`);
const DATE_MESSAGE = `Expected a date as YYYY-MM-DD between ${MIN_DATE} and ${MAX_DATE}`;
const DATETIME_MESSAGE = `Expected an ISO 8601 date-time with seconds and a UTC offset (Z or ±HH:MM), between ${MIN_DATE} and ${MAX_DATE} UTC`;

/** A calendar date `YYYY-MM-DD` between `MIN_DATE` and `MAX_DATE` (no year 0000, no 2026-02-30). */
export function protocolDate(): z.ZodISODate {
  return z.iso
    .date({ error: DATE_MESSAGE })
    .refine((value) => value >= MIN_DATE && value <= MAX_DATE, { error: DATE_MESSAGE });
}

/**
 * An ISO 8601 date-time **with** an offset (`2026-11-01T10:00:00Z`, `…+01:00`; seconds required,
 * any fraction) whose UTC instant lies within `MIN_DATE`–`MAX_DATE`. Local date-times without an
 * offset are rejected: their meaning would depend on the server's time zone.
 */
export function protocolDateTime(): z.ZodISODateTime {
  return z.iso.datetime({ offset: true, error: DATETIME_MESSAGE }).refine(
    (value) => {
      const time = Date.parse(value);
      return time >= MIN_INSTANT && time <= MAX_INSTANT;
    },
    { error: DATETIME_MESSAGE },
  );
}

const CANONICAL_NUMBER = /^-?(?:0|[1-9]\d{0,19})(?:\.\d{1,20})?$/;

const NUMBER_BOUNDS: Record<
  NumberKind,
  { min: number; max: number; integer: boolean; label: string }
> = {
  int: {
    min: INT32_MIN,
    max: INT32_MAX,
    integer: true,
    label: `an integer between ${INT32_MIN} and ${INT32_MAX}`,
  },
  bigint: {
    min: Number.MIN_SAFE_INTEGER,
    max: Number.MAX_SAFE_INTEGER,
    integer: true,
    label: 'a safe integer',
  },
  float: {
    min: -Number.MAX_VALUE,
    max: Number.MAX_VALUE,
    integer: false,
    label: 'a finite number',
  },
  decimal: {
    min: -Number.MAX_VALUE,
    max: Number.MAX_VALUE,
    integer: false,
    label: 'a finite number',
  },
};

/**
 * A number filter value of the given kind: a JSON number, or its canonical decimal spelling as a
 * string (`"42"`, `"-1.5"`; no exponent, sign `+`, spaces or leading zeros), because filter values
 * that round-trip through the URL come back as strings. Output: a finite `number` within the kind's
 * range (`int` = Prisma `Int`, int32). Prisma `Decimal` fields use `protocolDecimal()` instead, which
 * keeps every digit.
 */
export function protocolNumber(
  kind: Exclude<NumberKind, 'decimal'> = 'float',
): z.ZodType<number, unknown> {
  const bounds = NUMBER_BOUNDS[kind];
  const message = `Expected ${bounds.label}`;
  const inRange = (value: number) =>
    Number.isFinite(value) &&
    value >= bounds.min &&
    value <= bounds.max &&
    (!bounds.integer || Number.isInteger(value));
  return z.union([z.number(), z.string()], { error: message }).transform((value, ctx) => {
    const number =
      typeof value === 'number' ? value : CANONICAL_NUMBER.test(value) ? Number(value) : Number.NaN;
    if (inRange(number)) return number;
    ctx.addIssue({ code: 'custom', message });
    return z.NEVER;
  });
}

/**
 * A `Decimal` filter value: a JSON number or a canonical decimal string (same spelling rules as
 * `protocolNumber`, at most 20 integer and 20 fractional digits). Output: the **canonical string**
 * (no trailing fractional zeros, `"-0"` → `"0"`), never a `number`, so precision is never lost;
 * Prisma accepts it as-is for `Decimal` comparisons. A JSON number whose shortest spelling needs an
 * exponent (`1e21`) is rejected.
 */
export function protocolDecimal(): z.ZodType<string, unknown> {
  const message =
    'Expected a decimal number (no exponent; up to 20 integer and 20 fractional digits)';
  return z.union([z.number(), z.string()], { error: message }).transform((value, ctx) => {
    const text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : value;
    if (!CANONICAL_NUMBER.test(text)) {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    }
    return canonicalDecimal(text);
  });
}

function canonicalDecimal(text: string): string {
  const [integer = '0', fraction = ''] = text.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  const result = trimmed ? `${integer}.${trimmed}` : integer;
  return result === '-0' ? '0' : result;
}

/** A boolean filter value: `true`/`false`, or `"true"`/`"false"` (URL round-trip). */
export function protocolBoolean(): z.ZodType<boolean, unknown> {
  const message = 'Expected true or false';
  return z
    .union([z.boolean(), z.enum(['true', 'false'])], { error: message })
    .transform((value) => (typeof value === 'boolean' ? value : value === 'true'));
}

/** Type hint attached to a zod schema, read by `deriveWhitelist` when the zod type is ambiguous. */
export interface FieldTypeHint {
  readonly type: 'number';
  readonly numberKind: NumberKind;
}

/**
 * Registry of field type hints. `decimalString()` registers itself here, so a record schema can say
 * that a JSON string holds a number (Prisma serializes `Decimal` as a string).
 */
export const fieldTypeHints: z.core.$ZodRegistry<FieldTypeHint> = z.registry<FieldTypeHint>();

const DECIMAL_STRING = /^-?\d+(?:\.\d+)?$/;

/**
 * A `Decimal` column as it appears in a JSON record: a numeric string (`"49.9"`; Prisma drops
 * trailing zeros). Filtering and sorting treat the field as a number.
 */
export function decimalString(): z.ZodString {
  const schema = z
    .string()
    .regex(DECIMAL_STRING, { error: 'Expected a decimal number as a string' });
  schema.register(fieldTypeHints, { type: 'number', numberKind: 'decimal' });
  return schema;
}

/**
 * Escapes the LIKE/ILIKE wildcards `%` and `_` and the escape character `\` (Postgres' default
 * escape), so a value matches literally. The server applies it to `contains`, `ncontains`,
 * `startswith`, `endswith`, string `eq`/`ne` (Prisma compiles case-insensitive `equals` to `ILIKE`)
 * and search terms, but **not** to `in`/`nin` (compiled to `LOWER(col) IN (LOWER($1), …)`).
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Splits a search string into terms (whitespace-separated, de-duplicated case-insensitively). With
 * `split: false` the whole trimmed string is one term. Empty input → no terms.
 */
export function splitSearchTerms(search: string, split = true): string[] {
  const trimmed = search.trim();
  if (!trimmed) return [];
  if (!split) return [trimmed];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const term of trimmed.split(/\s+/)) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/**
 * A validated temporal filter value, as the compiler needs it:
 * - `day`: a date-only value (`2026-11-01`), meaning the whole UTC day `[start, end)`;
 * - `instant`: a date-time, one point in time.
 */
export type TemporalValue =
  | { readonly kind: 'day'; readonly start: Date; readonly end: Date }
  | { readonly kind: 'instant'; readonly at: Date };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/**
 * Interprets a parsed `date`/`datetime` filter value (see `ParsedCondition`). Bounds follow
 * docs/protocol.md §5.3: for a day, `eq` → `[start, end)`, `gt` → `≥ end`, `gte` → `≥ start`,
 * `lt` → `< start`, `lte` → `< end`.
 */
export function parseTemporal(value: string): TemporalValue {
  if (DATE_ONLY.test(value)) {
    const start = new Date(`${value}T00:00:00.000Z`);
    return { kind: 'day', start, end: new Date(start.getTime() + DAY_MS) };
  }
  return { kind: 'instant', at: new Date(value) };
}

/**
 * Path of the first string (value or object key) containing a NUL character in a JSON-like value,
 * or `undefined`. The server runs it on every request body and answers 422 with that path, whatever
 * the resource's schema says (docs/protocol.md §5.1). Fails closed: an object or array nested deeper
 * than `maxDepth` is reported too (its path), instead of being skipped.
 */
export function findNulPath(value: unknown, maxDepth = 32): (string | number)[] | undefined {
  const visit = (node: unknown, path: (string | number)[]): (string | number)[] | undefined => {
    if (typeof node === 'string') return node.includes(NUL) ? path : undefined;
    if (typeof node !== 'object' || node === null) return undefined;
    if (path.length >= maxDepth) return path;
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index++) {
        const found = visit(node[index], [...path, index]);
        if (found) return found;
      }
      return undefined;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key.includes(NUL)) return [...path, key];
      const found = visit(child, [...path, key]);
      if (found) return found;
    }
    return undefined;
  };
  return visit(value, []);
}
