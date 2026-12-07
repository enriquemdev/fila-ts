import { z } from 'zod';
import { err, ok, type Result } from '../result.ts';
import { INT32_MAX, MAX_BULK_IDS, MAX_ID_LENGTH } from './limits.ts';

/** Primary-key value of a record. */
export type RecordId = string | number;
export type IdKind = 'int' | 'uuid' | 'string';

/**
 * How a resource's primary key (always the `id` field in v0) travels in the protocol. There is
 * exactly one accepted spelling of each id, so `/customers/0x2`, `/customers/%201%20` or
 * `{ "ids": [true] }` never reach the database (docs/protocol.md §8).
 */
export interface IdCodec<K extends IdKind = IdKind, T extends RecordId = RecordId> {
  readonly kind: K;
  /**
   * Parses a route segment (`/:resource/:id`, already URL-decoded). Only the canonical spelling is
   * accepted; the server answers 404 `not_found` for anything else (it cannot name a record).
   */
  parse(segment: string): Result<T, string>;
  /** Strict schema for ids in JSON bodies (bulk `ids`, `belongsTo` values). Never coerces. */
  readonly schema: z.ZodType<T, unknown>;
  /**
   * Schema for ids inside filter values. Also accepts the canonical string spelling (`"7"` for an
   * `int` id), because Refine keeps table filters in the URL and reads them back as strings.
   */
  readonly filterSchema: z.ZodType<T, unknown>;
  /**
   * Strict schema for ids that are elements of a list (bulk `ids`). Same spelling rules as
   * `schema`, but a `null`/`undefined` element is a format error, not `Required`: it is an invalid
   * value, not a missing field.
   */
  readonly itemSchema: z.ZodType<T, unknown>;
  /** Id → route segment (not URL-encoded). */
  format(id: T): string;
}

const CANONICAL_INT = /^[1-9]\d{0,9}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Message for a missing id (`undefined`/`null`) in `schema` only, i.e. the id field of a write body
 * such as an empty `belongsTo` field (WP1.6 review N10). Everywhere else (`filterSchema`,
 * `itemSchema`, hence filters and bulk `ids`) a bad value, `null` included, gets the codec's format
 * message (WP1.7 review I3).
 */
export const ID_REQUIRED_MESSAGE = 'Required';

/** Type-check error of `schema`: `Required` when the id is missing, `message` for anything else. */
const typeError = (message: string) => (issue: { input?: unknown }) =>
  issue.input == null ? ID_REQUIRED_MESSAGE : message;

const INT_MESSAGE = `Expected a positive integer id (1–${INT32_MAX}) without signs, spaces or leading zeros`;

function parseIntId(value: string): number | undefined {
  if (!CANONICAL_INT.test(value)) return undefined;
  const id = Number(value);
  return id <= INT32_MAX ? id : undefined;
}

/**
 * Positive integer ids (Prisma `Int @id @default(autoincrement())`), 1 to 2³¹−1. Canonical
 * spelling: decimal digits, no sign, no leading zeros, no spaces.
 */
export function intId(): IdCodec<'int', number> {
  const build = (typeMessage: (issue: { input?: unknown }) => string) =>
    z
      .number({ error: typeMessage })
      .int({ error: INT_MESSAGE })
      .min(1, { error: INT_MESSAGE })
      .max(INT32_MAX, { error: INT_MESSAGE });
  const schema = build(typeError(INT_MESSAGE));
  const itemSchema = build(() => INT_MESSAGE);
  return Object.freeze({
    kind: 'int',
    parse(segment: string) {
      const id = parseIntId(segment);
      return id === undefined ? err(INT_MESSAGE) : ok(id);
    },
    schema,
    itemSchema,
    filterSchema: z.union(
      [
        itemSchema,
        z.string({ error: INT_MESSAGE }).transform((value, ctx) => {
          const id = parseIntId(value);
          if (id !== undefined) return id;
          ctx.addIssue({ code: 'custom', message: INT_MESSAGE });
          return z.NEVER;
        }),
      ],
      { error: INT_MESSAGE },
    ),
    format: (id: number) => String(id),
  });
}

const UUID_MESSAGE = 'Expected a UUID (8-4-4-4-12 hexadecimal digits)';

/**
 * UUID ids (Prisma `String @id @default(uuid())`, with or without `@db.Uuid`). Upper- and lower-case
 * hex are accepted and normalized to lower case, which is what Prisma generates.
 */
export function uuidId(): IdCodec<'uuid', string> {
  const build = (typeMessage: (issue: { input?: unknown }) => string) =>
    z
      .string({ error: typeMessage })
      .regex(UUID, { error: UUID_MESSAGE })
      .transform((value) => value.toLowerCase());
  const itemSchema = build(() => UUID_MESSAGE);
  return Object.freeze({
    kind: 'uuid',
    parse(segment: string) {
      return UUID.test(segment) ? ok(segment.toLowerCase()) : err(UUID_MESSAGE);
    },
    schema: build(typeError(UUID_MESSAGE)),
    itemSchema,
    filterSchema: itemSchema,
    format: (id: string) => id,
  });
}

export interface StringIdOptions {
  /** Maximum length. Default `MAX_ID_LENGTH` (255). */
  maxLength?: number;
  /** Extra pattern the id must match (e.g. a cuid or slug format). */
  pattern?: RegExp;
}

/**
 * Opaque string ids (cuid, slugs, natural keys). Case-sensitive, 1–`maxLength` characters, no
 * control characters and no leading or trailing whitespace.
 */
export function stringId(options: StringIdOptions = {}): IdCodec<'string', string> {
  const maxLength = options.maxLength ?? MAX_ID_LENGTH;
  const { pattern } = options;
  const message = `Expected a non-empty id of at most ${maxLength} characters, without control characters or surrounding spaces${pattern ? ` matching ${pattern}` : ''}`;
  const isValid = (value: string) =>
    value.length >= 1 &&
    value.length <= maxLength &&
    !CONTROL_CHARS.test(value) &&
    value.trim() === value &&
    (!pattern || pattern.test(value));
  const build = (typeMessage: (issue: { input?: unknown }) => string) =>
    z.string({ error: typeMessage }).refine(isValid, { error: message });
  const itemSchema = build(() => message);
  return Object.freeze({
    kind: 'string',
    parse(segment: string) {
      return isValid(segment) ? ok(segment) : err(message);
    },
    schema: build(typeError(message)),
    itemSchema,
    filterSchema: itemSchema,
    format: (id: string) => id,
  });
}

/**
 * Body of `POST /:resource/bulk/:action`: `{ ids }` with 1–`maxIds` (default `MAX_BULK_IDS`) ids in the resource's
 * codec. Unknown keys are rejected (`data` is reserved for custom bulk actions, Fase 2); repeated
 * ids are removed. A `null` element is a format error (`itemSchema`), not `Required`.
 */
export function bulkRequestSchema<T extends RecordId>(
  codec: IdCodec<IdKind, T>,
  options: { readonly maxIds?: number } = {},
) {
  // The resource's page cap when configured (a selection is one page at most, §20.10).
  const maxIds = options.maxIds ?? MAX_BULK_IDS;
  return z.strictObject({
    ids: z
      .array(codec.itemSchema)
      .min(1, { error: 'Select at least one record' })
      .max(maxIds, { error: `At most ${maxIds} records per bulk action` })
      .transform((ids) => [...new Set(ids)]),
  });
}
