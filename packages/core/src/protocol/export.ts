/**
 * CSV export (docs/protocol.md §20): the route, its query string, the file name and the headers
 * shared by the server and the client. The query is the list's (§4) without pagination: the same
 * parser and whitelist decide which rows a user may export.
 */
import { err, type Result } from '../result.ts';
import {
  addFieldError,
  type FieldErrors,
  type FilaErrorBody,
  invalidQueryError,
} from './errors.ts';
import { parseListQuery, type QueryParams, serializeListQuery } from './query-string.ts';
import type { ListQuery, ParsedListQuery } from './types.ts';
import type { ResourceWhitelist } from './whitelist.ts';

/** Route of the export under `/:resource` (two segments: it can never shadow `/:resource/:id`). */
export const EXPORT_CSV_PATH = 'export/csv';
/** Rows counted when the export started (also on the 422 of the row cap). */
export const EXPORT_ROWS_HEADER = 'x-fila-export-rows';
/** The row cap, on the 422 `export_too_large`. */
export const EXPORT_LIMIT_HEADER = 'x-fila-export-limit';
/**
 * On a navigated export that failed (§20.9): the error's status and code (`422 export_too_large`).
 * The response itself is a `200` text attachment, because Chrome does not download a non-2xx
 * attachment: it replaces the tab with its own error page.
 */
export const EXPORT_ERROR_HEADER = 'x-fila-export-error';

/** The message of the 422 `export_too_large` (server and client word it alike, §20.2). */
export function exportTooLargeMessage(rows: number, limit: number): string {
  return `This export has ${rows} rows; the limit is ${limit}. Narrow it down with filters or search.`;
}

/** The only query parameters of an export: the list's minus `page`/`perPage`. */
export const EXPORT_QUERY_PARAMS = ['sort', 'search', 'filters', 'trashed'] as const;

/** What an export takes: a list query without pagination. */
export type ExportQuery = Omit<ListQuery, 'page' | 'perPage'>;

/** A validated export query (`page`/`perPage` of the list result are meaningless here). */
export type ParsedExportQuery = Omit<ParsedListQuery, 'page' | 'perPage'>;

const PAGINATION = ['page', 'perPage'] as const;

/**
 * Validates an export query string: `page` and `perPage` → 400 (an export has no pages); everything
 * else exactly as `parseListQuery` with the resource's whitelist (unknown or repeated parameters,
 * fields outside the whitelist… → 400 `invalid_query`).
 */
export function parseExportQuery(
  params: QueryParams,
  whitelist: ResourceWhitelist,
): Result<ParsedExportQuery, FilaErrorBody> {
  const errors: FieldErrors = {};
  let rest: QueryParams;
  if (params instanceof URLSearchParams) {
    const copy = new URLSearchParams(params);
    for (const key of PAGINATION) {
      if (copy.has(key)) addFieldError(errors, key, 'An export has no pagination');
      copy.delete(key);
    }
    rest = copy;
  } else {
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(params)) {
      if ((PAGINATION as readonly string[]).includes(key)) {
        if (value !== undefined) addFieldError(errors, key, 'An export has no pagination');
        continue;
      }
      copy[key] = value;
    }
    rest = copy;
  }
  const parsed = parseListQuery(rest, whitelist);
  const own = Object.keys(errors).length;
  if (own === 0) {
    if (!parsed.ok) return parsed;
    const { page: _page, perPage: _perPage, ...query } = parsed.value;
    return { ok: true, value: query };
  }
  const first = Object.values(errors)[0]?.[0] ?? 'Invalid query';
  if (!parsed.ok) {
    for (const [key, messages] of Object.entries(parsed.error.errors ?? {})) {
      for (const message of messages) addFieldError(errors, key, message);
    }
  }
  return err(invalidQueryError(errors, `Invalid query: ${first}`));
}

/** The export query string: `serializeListQuery` without `page`/`perPage`. */
export function serializeExportQuery(query: ExportQuery): URLSearchParams {
  const { page: _page, perPage: _perPage, ...rest } = query as ListQuery;
  return serializeListQuery(rest);
}

const UNSAFE_FILENAME = /[^A-Za-z0-9._-]+/g;

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/**
 * `<base>-<YYYY-MM-DD>T<HH-mm-ss>Z.csv` in UTC (`orders-2026-12-07T10-30-00Z.csv`). The base keeps
 * any character; `contentDisposition` makes it safe for the header.
 */
export function exportFilename(base: string, date: Date = new Date()): string {
  const stamp =
    `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}-${pad(date.getUTCMinutes())}-${pad(date.getUTCSeconds())}Z`;
  return `${base}-${stamp}.csv`;
}

/** The ASCII-only form of a file name (`filename=`): anything but `[A-Za-z0-9._-]` becomes `_`. */
export function asciiFilename(filename: string): string {
  const safe = filename.replace(UNSAFE_FILENAME, '_').replace(/^[._]+/, '');
  return safe || 'export.csv';
}

/** RFC 5987 `attr-char` percent-encoding (`encodeURIComponent` minus `'()*`, which it keeps). */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * `attachment; filename="<ascii>"; filename*=UTF-8''<percent-encoded>` (RFC 6266, RFC 5987): old
 * clients read the safe ASCII name, the others the full UTF-8 one. Never echoes a quote, CR or LF.
 */
export function contentDisposition(filename: string): string {
  return `attachment; filename="${asciiFilename(filename)}"; filename*=UTF-8''${encodeRfc5987(filename)}`;
}

/**
 * The file name of a `Content-Disposition` header (`filename*` first, then `filename`), reduced to
 * a safe base name; `undefined` when there is none.
 */
export function filenameFromContentDisposition(
  header: string | null | undefined,
): string | undefined {
  if (!header) return undefined;
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  let name: string | undefined;
  if (extended?.[1]) {
    try {
      name = decodeURIComponent(extended[1].trim());
    } catch {
      name = undefined;
    }
  }
  if (!name) {
    const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
    name = (plain?.[1] ?? plain?.[2])?.trim();
  }
  if (!name) return undefined;
  // Never a path: only the last segment, without control characters.
  const base =
    name
      .split(/[\\/]/)
      .pop()
      ?.split('')
      .filter((char) => char.charCodeAt(0) > 0x1f && char.charCodeAt(0) !== 0x7f)
      .join('') ?? '';
  return base && base !== '.' && base !== '..' ? base : undefined;
}
