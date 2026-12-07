/**
 * File upload field helpers and HTTP response contracts (WP2.7).
 *
 * A `file` form field uploads via `POST /:resource/uploads/:field` (multipart) and stores the
 * returned opaque storage key (`string`, or `string[]` when `multiple: true`) on the record.
 */
import { z } from 'zod';
import type { AnyResource, FileField } from './types.ts';

/** Maximum sanitized file name length accepted/stored in upload metadata. */
export const MAX_UPLOAD_FILENAME_LENGTH = 255;

/**
 * Valid MIME type pattern in `FileField.accept`: exact `type/subtype` or wildcard `type/*`.
 * Disallows wildcard-all, parameters (`; charset=...`), whitespace, and empty strings so every
 * file field declares an explicit type family.
 */
const MIME_ACCEPT_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$/i;

/** Concrete MIME type (no wildcard): `type/subtype`. */
const CONCRETE_MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/** Whether `pattern` is a valid entry for `FileField.accept` (`image/png`, `image/*`, …). */
export function isValidMimePattern(pattern: unknown): pattern is string {
  return typeof pattern === 'string' && MIME_ACCEPT_PATTERN.test(pattern);
}

/** Normalizes a MIME type header value (`Image/PNG; charset=utf-8` → `image/png`), or `undefined`. */
export function normalizeMimeType(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const base = value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return CONCRETE_MIME_TYPE.test(base) ? base : undefined;
}

/** Whether a concrete MIME type matches at least one entry in `accept`. */
export function matchesMimeType(mimeType: string, accept: readonly string[]): boolean {
  const normalized = normalizeMimeType(mimeType);
  if (!normalized) return false;
  const slash = normalized.indexOf('/');
  const major = normalized.slice(0, slash);
  for (const rawPattern of accept) {
    if (!isValidMimePattern(rawPattern)) continue;
    const pattern = rawPattern.toLowerCase();
    if (pattern === normalized) return true;
    if (pattern.endsWith('/*') && pattern.slice(0, -2) === major) return true;
  }
  return false;
}

/** Endpoint path for uploading a file to a resource's field: `:resource/uploads/:field`. */
export function uploadPath(resource: string, field: string): string {
  return `${encodeURIComponent(resource)}/uploads/${encodeURIComponent(field)}`;
}

/** Response body of `POST /:resource/uploads/:field`. */
export const uploadResponseSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  type: z.string().min(1),
});

export type UploadResponse = z.output<typeof uploadResponseSchema>;

/** Response body of `GET /:resource/uploads/:field?key=<key>` (resolved preview/download URL). */
export const uploadUrlResponseSchema = z.object({
  url: z.string().min(1),
});

export type UploadUrlResponse = z.output<typeof uploadUrlResponseSchema>;

/** All `file` fields declared on a resource's form, in document order. */
export function findFileFields(resource: AnyResource): readonly FileField[] {
  return resource.form.fields.filter((field): field is FileField => field.type === 'file');
}

/** Looks up one `file` field by name on a resource (`undefined` if absent or another type). */
export function findFileField(resource: AnyResource, fieldName: string): FileField | undefined {
  return resource.form.fields.find(
    (field): field is FileField => field.type === 'file' && field.name === fieldName,
  );
}
