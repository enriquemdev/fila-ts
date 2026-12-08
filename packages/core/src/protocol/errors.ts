/**
 * Error contract of the admin protocol (docs/protocol.md §9). Every 4xx and 5xx response under the
 * admin prefix has this body. It is a superset of Refine's `HttpError`, so the data provider can
 * forward it as is.
 */

/** Key of `errors` for messages that do not belong to one field. */
export const FORM_ERROR_KEY = '_form';

export const FILA_ERROR_CODES = [
  'bad_request',
  'invalid_query',
  'validation',
  'unique',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'payload_too_large',
  'unsupported_media_type',
  'internal',
  'export_too_large',
] as const;
export type FilaErrorCode = (typeof FILA_ERROR_CODES)[number];

/** HTTP status of each code. */
export const FILA_ERROR_STATUS: Readonly<Record<FilaErrorCode, number>> = Object.freeze({
  bad_request: 400,
  invalid_query: 400,
  validation: 422,
  unique: 422,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  internal: 500,
  export_too_large: 422,
});

/** Messages per field path (`email`, `items.0.quantity`), or under `_form`. */
export type FieldErrors = Record<string, string[]>;

export interface FilaErrorBody {
  statusCode: number;
  /** Human-readable summary; safe to show (never contains database or stack details). */
  message: string;
  /** Present on 400 `invalid_query` and 422; keys are field paths, `_form` or query parameters. */
  errors?: FieldErrors;
  code?: FilaErrorCode;
}

/** Builds an error body; the status comes from the code. Empty `errors` are omitted. */
export function filaError(
  code: FilaErrorCode,
  message: string,
  errors?: FieldErrors,
): FilaErrorBody {
  const body: FilaErrorBody = { statusCode: FILA_ERROR_STATUS[code], message, code };
  if (errors && Object.keys(errors).length > 0) body.errors = errors;
  return body;
}

/** 422 `validation`: the body did not pass the resource's schema. */
export function validationError(errors: FieldErrors, message = 'Validation failed'): FilaErrorBody {
  return filaError('validation', message, errors);
}

/** 400 `invalid_query`: the query string broke the protocol or the whitelist. */
export function invalidQueryError(errors: FieldErrors, message = 'Invalid query'): FilaErrorBody {
  return filaError('invalid_query', message, errors);
}

/** 404 `not_found`. Also the answer to a malformed route id (it cannot name a record). */
export function notFoundError(message = 'Record not found'): FilaErrorBody {
  return filaError('not_found', message);
}

/** Adds a message under `key`; safe for any key, including `__proto__`. */
export function addFieldError(errors: FieldErrors, key: string, message: string): FieldErrors {
  const existing = Object.hasOwn(errors, key) ? errors[key] : undefined;
  Object.defineProperty(errors, key, {
    value: existing ? [...existing, message] : [message],
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return errors;
}

/** The parts of a Standard Schema issue this module needs (zod 4 issues satisfy it). */
export interface SchemaIssueLike {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
}

/**
 * Schema issues → `FieldErrors`: the path joined with `.` (`items.0.quantity`), or `_form` for
 * issues on the root (e.g. the body is not an object).
 */
export function issuesToFieldErrors(issues: readonly SchemaIssueLike[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const key =
      issue.path
        ?.map((segment) => String(typeof segment === 'object' ? segment.key : segment))
        .join('.') || FORM_ERROR_KEY;
    addFieldError(errors, key, issue.message);
  }
  return errors;
}

/** Whether a value has the shape of `FilaErrorBody` (e.g. a parsed error response). */
export function isFilaErrorBody(value: unknown): value is FilaErrorBody {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.statusCode !== 'number' || typeof candidate.message !== 'string')
    return false;
  if (
    candidate.code !== undefined &&
    !(FILA_ERROR_CODES as readonly unknown[]).includes(candidate.code)
  ) {
    return false;
  }
  if (candidate.errors === undefined) return true;
  if (typeof candidate.errors !== 'object' || candidate.errors === null) return false;
  return Object.values(candidate.errors).every(
    (messages) =>
      Array.isArray(messages) && messages.every((message) => typeof message === 'string'),
  );
}

/**
 * Splits server errors for a form (docs/protocol.md §9.2). Keys that name a rendered field (or a
 * path inside it, `items.0.quantity` for `items`) stay as field errors; everything else — `_form`,
 * unknown keys, fields the form does not show — becomes a form-level message, prefixed with the key
 * when it is not `_form`. A form must show the form-level messages: Refine only maps keys that were
 * sent as variables, so they would otherwise be lost.
 */
export function splitFormErrors(
  errors: FieldErrors | undefined,
  fieldNames: Iterable<string>,
): { fieldErrors: FieldErrors; formErrors: string[] } {
  const names = new Set(fieldNames);
  const fieldErrors: FieldErrors = {};
  const formErrors: string[] = [];
  for (const [key, messages] of Object.entries(errors ?? {})) {
    const root = key.split('.')[0] ?? key;
    if (key !== FORM_ERROR_KEY && names.has(root)) {
      for (const message of messages) addFieldError(fieldErrors, key, message);
    } else {
      for (const message of messages) {
        formErrors.push(key === FORM_ERROR_KEY ? message : `${key}: ${message}`);
      }
    }
  }
  return { fieldErrors, formErrors };
}
