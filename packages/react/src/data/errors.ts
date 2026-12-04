/**
 * Errors of the fila-ts data provider (docs/protocol.md §9). Every rejection of the provider is a
 * `FilaHttpError`: the server's `FilaErrorBody` forwarded as is (it is a superset of Refine's
 * `HttpError`), or a client-side error with `statusCode: 0` when there is no usable response.
 */
import {
  type FieldErrors,
  type FilaErrorCode,
  isFilaErrorBody,
  splitFormErrors,
} from '@fila-ts/core';
import type { HttpError } from '@refinedev/core';

/**
 * Client-side failures (`statusCode: 0`):
 * - `network`: the request did not complete (offline, CORS, DNS). Retryable.
 * - `invalid_response`: a 2xx whose body is not what the protocol promises.
 * - `too_many_records`: an unpaginated (`off`/`client`) list has more than `MAX_PER_PAGE` records
 *   (docs/protocol.md §10.1, N7): failing beats silently truncating.
 * - `invalid_request`: the provider refused to send the request (a filter operator outside the
 *   protocol, a `custom` URL outside `apiUrl`). A programming error: fix the caller.
 */
export type FilaClientErrorCode =
  | 'network'
  | 'invalid_response'
  | 'too_many_records'
  | 'invalid_request';

/** What the data provider rejects with. Refine's `HttpError`, with the protocol's typed fields. */
export interface FilaHttpError extends HttpError {
  /** HTTP status, or `0` when there is no HTTP response to report (see `FilaClientErrorCode`). */
  statusCode: number;
  /** Safe to show to the user. */
  message: string;
  /**
   * Messages per field path, `_form` or query parameter, exactly as the server sent them. Refine's
   * `useForm` only maps keys that were sent as variables: forms must show the rest
   * (`getFormErrors`, docs/protocol.md §9.2).
   */
  errors?: FieldErrors;
  code?: FilaErrorCode | FilaClientErrorCode;
}

export function isFilaHttpError(value: unknown): value is FilaHttpError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.statusCode === 'number' && typeof candidate.message === 'string';
}

const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'Bad request',
  401: 'You are not signed in',
  403: 'You are not allowed to do this',
  404: 'Record not found',
  409: 'This record is in use or was changed by someone else',
  413: 'The request is too large',
  415: 'Unsupported request format',
  422: 'Validation failed',
  429: 'Too many requests, try again later',
};

/**
 * Builds the error for a non-2xx response. A protocol body is forwarded (status from the response,
 * `errors` and `code` kept, `_form` and keys that name no field included). Anything else (an HTML
 * page from a proxy, an empty body) becomes a generic message for its status: no server internals
 * reach the UI.
 */
export function toFilaHttpError(status: number, body: unknown, statusText = ''): FilaHttpError {
  if (isFilaErrorBody(body)) {
    const error: FilaHttpError = { statusCode: status, message: body.message };
    if (body.errors) error.errors = body.errors;
    if (body.code) error.code = body.code;
    return error;
  }
  const message =
    STATUS_MESSAGES[status] ??
    (status >= 500
      ? 'The server could not complete the request'
      : statusText || `Request failed with status ${status}`);
  return { statusCode: status, message };
}

export function clientError(code: FilaClientErrorCode, message: string): FilaHttpError {
  return { statusCode: 0, message, code };
}

/**
 * Retry policy of the panel's `QueryClient` (F0 gate I6): never retry a 4xx (it will fail again
 * and delays the error state), nor client errors other than `network`. Network errors and 5xx are
 * retried at most twice.
 */
export function shouldRetryRequest(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (!isFilaHttpError(error)) return false;
  if (error.statusCode === 0) return error.code === 'network';
  return error.statusCode >= 500;
}

/**
 * Splits a provider error for a form (docs/protocol.md §9.2, F0 gate I7): `fieldErrors` go under
 * the rendered fields; `formErrors` (`_form`, unknown keys, fields the form does not show) must be
 * shown at form level. Without `errors`, the error's `message` is the only form-level message.
 */
export function getFormErrors(
  error: unknown,
  fieldNames: Iterable<string>,
): { fieldErrors: FieldErrors; formErrors: string[] } {
  if (!isFilaHttpError(error)) return { fieldErrors: {}, formErrors: [] };
  if (!error.errors || Object.keys(error.errors).length === 0) {
    return { fieldErrors: {}, formErrors: [error.message] };
  }
  return splitFormErrors(error.errors, fieldNames);
}
