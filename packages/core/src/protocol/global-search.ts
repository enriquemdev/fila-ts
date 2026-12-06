/**
 * Global search (docs/protocol.md §17): `GET /_search?q=ada` searches every resource that opts in
 * (`globalSearch`) and the user may list (`viewAny`), each with its own scope, fields and limit.
 *
 *   200 { data: [{ resource, label, results: [{ id, title, details }] }] }
 *
 * Groups come in navigation order; resources without results are left out.
 */
import { z } from 'zod';
import { err, ok, type Result } from '../result.ts';
import {
  addFieldError,
  type FieldErrors,
  type FilaErrorBody,
  invalidQueryError,
} from './errors.ts';
import type { RecordId } from './ids.ts';
import { MAX_GLOBAL_SEARCH_DETAIL_LENGTH, MAX_SEARCH_TERMS } from './limits.ts';
import type { QueryParams } from './query-string.ts';
import { protocolString, splitSearchTerms } from './values.ts';

export const GLOBAL_SEARCH_PATH = '_search';
/** The only query parameter of `GET /_search`. */
export const GLOBAL_SEARCH_PARAMS = ['q'] as const;
/** Characters below which the client does not search (the server accepts any non-empty `q`). */
export const MIN_GLOBAL_SEARCH_LENGTH = 2;

export interface ParsedGlobalSearchQuery {
  /** Trimmed, non-empty. */
  readonly q: string;
  /**
   * `q` split into terms, at most `MAX_SEARCH_TERMS` (the bound for every resource). Each resource
   * then matches with its own rule, `splitSearchTerms(q, resource.table.splitSearchTerms)`, as the
   * search of its table (§6).
   */
  readonly terms: readonly string[];
}

export interface GlobalSearchResult {
  readonly id: RecordId;
  /** `String(recordTitle)`; `#<id>` when empty (as options, §10.4). */
  readonly title: string;
  /** `globalSearch.details`: label → formatted value (plain text). */
  readonly details: Readonly<Record<string, string>>;
}

export interface GlobalSearchGroup {
  readonly resource: string;
  /** The resource's `pluralLabel`. */
  readonly label: string;
  readonly results: readonly GlobalSearchResult[];
}

export interface GlobalSearchResponse {
  readonly data: readonly GlobalSearchGroup[];
}

const qSchema = protocolString();
const MAX_ISSUES = 20;

/** Builds `?q=` (trimmed). */
export function serializeGlobalSearchQuery(q: string): URLSearchParams {
  const params = new URLSearchParams();
  const trimmed = q.trim();
  if (trimmed) params.set('q', trimmed);
  return params;
}

/**
 * Validates `GET /_search` (same rules as `search` in §6: ≤ `MAX_STRING_LENGTH`, no NUL, at most
 * `MAX_SEARCH_TERMS` terms). `q` is required; unknown, array, or repeated parameters → 400.
 */
export function parseGlobalSearchQuery(
  params: QueryParams,
): Result<ParsedGlobalSearchQuery, FilaErrorBody> {
  const errors: FieldErrors = {};
  let count = 0;
  let first: string | undefined;
  const fail = (key: string, message: string) => {
    count++;
    if (count > MAX_ISSUES) return;
    first ??= message;
    addFieldError(errors, key, message);
  };
  let raw: string | undefined;
  if (params instanceof URLSearchParams) {
    for (const key of new Set(params.keys())) {
      if (key !== 'q') {
        fail(key, `Unknown query parameter. Allowed: ${GLOBAL_SEARCH_PARAMS.join(', ')}`);
        continue;
      }
      const values = params.getAll(key);
      if (values.length !== 1) {
        fail('q', 'Must appear once, as a string');
        continue;
      }
      raw = values[0];
    }
  } else {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      if (key !== 'q') {
        fail(key, `Unknown query parameter. Allowed: ${GLOBAL_SEARCH_PARAMS.join(', ')}`);
        continue;
      }
      if (typeof value !== 'string') {
        fail('q', 'Must appear once, as a string');
        continue;
      }
      raw = value;
    }
  }
  let q: string | undefined;
  let terms: string[] = [];
  if (raw !== undefined && count === 0) {
    const checked = qSchema.safeParse(raw);
    if (!checked.success) fail('q', checked.error.issues[0]?.message ?? 'Invalid search');
    else {
      q = checked.data.trim();
      terms = splitSearchTerms(q, true);
      if (terms.length > MAX_SEARCH_TERMS) {
        fail('q', `At most ${MAX_SEARCH_TERMS} search terms are allowed`);
      }
    }
  }
  if (count === 0 && !q) fail('q', 'Required');
  if (count > 0 || q === undefined) {
    const more = count > MAX_ISSUES ? ` (and ${count - MAX_ISSUES} more problems)` : '';
    return err(invalidQueryError(errors, `Invalid query: ${first ?? 'q is required'}${more}`));
  }
  return ok({ q, terms });
}

export const globalSearchResponseSchema: z.ZodType<GlobalSearchResponse> = z.strictObject({
  data: z.array(
    z.strictObject({
      resource: z.string(),
      label: z.string(),
      results: z.array(
        z.strictObject({
          id: z.union([z.string(), z.number()]),
          title: z.string().max(MAX_GLOBAL_SEARCH_DETAIL_LENGTH),
          details: z.record(z.string(), z.string().max(MAX_GLOBAL_SEARCH_DETAIL_LENGTH)),
        }),
      ),
    }),
  ),
});
