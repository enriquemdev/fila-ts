/**
 * Query string of `GET /:resource/options/:relation` (docs/protocol.md §10.4):
 *
 *   ?search=ada%20love        (first MAX_OPTIONS matches)
 *   ?ids=3&ids=7              (labels of the current values; repeated, so ids may contain commas)
 *
 * `serializeOptionsQuery` builds it on the client; `parseOptionsQuery` validates it on the server
 * with the target's id codec. Same discipline as `parseListQuery`: known parameters only, each at
 * most once (except `ids`), empty values mean "absent", and it never throws.
 */
import { err, ok, type Result } from '../result.ts';
import {
  addFieldError,
  type FieldErrors,
  type FilaErrorBody,
  invalidQueryError,
} from './errors.ts';
import type { IdCodec, RecordId } from './ids.ts';
import { MAX_IN_VALUES, MAX_SEARCH_TERMS } from './limits.ts';
import type { QueryParams } from './query-string.ts';
import { protocolString, splitSearchTerms } from './values.ts';

/** The only query parameters of `GET /:resource/options/:relation`. */
export const OPTIONS_QUERY_PARAMS = ['search', 'ids'] as const;
export type OptionsQueryParam = (typeof OPTIONS_QUERY_PARAMS)[number];

/** An options request as the client builds it: a search, the labels of some ids, or neither. */
export interface OptionsQuery {
  readonly search?: string;
  /** At most `MAX_IN_VALUES` (the size of a multi-select relation filter). */
  readonly ids?: readonly RecordId[];
}

/** Output of `parseOptionsQuery`. `search` and `ids` never come together. */
export interface ParsedOptionsQuery {
  /** Trimmed; absent when empty. */
  readonly search?: string;
  /** `search` split into terms (AND of ORs over the relation's `searchFields`, like §6). */
  readonly searchTerms: readonly string[];
  /** Parsed with the target's codec and de-duplicated; absent when not requested. */
  readonly ids?: readonly RecordId[];
}

/**
 * Builds the query string of an options request: `search` trimmed (omitted when empty), each id as
 * its own `ids` parameter (`String(id)`, the canonical spelling of every codec). An empty `ids`
 * list is omitted too — callers that have no ids to resolve should not send the request at all.
 */
export function serializeOptionsQuery(query: OptionsQuery): URLSearchParams {
  const params = new URLSearchParams();
  const search = query.search?.trim();
  if (search) params.set('search', search);
  for (const id of query.ids ?? []) params.append('ids', String(id));
  return params;
}

const searchSchema = protocolString();
const MAX_ISSUES = 20;

/**
 * Validates an options query string (docs/protocol.md §10.4). Each id must be the canonical
 * spelling for the target's codec (`codec.parse`, the same as a route segment); at most
 * `MAX_IN_VALUES` ids. `search` follows §6 (≤ `MAX_STRING_LENGTH` characters, no NUL, at most
 * `MAX_SEARCH_TERMS` terms when split). `search` and `ids` together → 400.
 */
export function parseOptionsQuery(
  params: QueryParams,
  codec: IdCodec,
  options: { readonly splitTerms?: boolean } = {},
): Result<ParsedOptionsQuery, FilaErrorBody> {
  const errors: FieldErrors = {};
  let count = 0;
  let first: string | undefined;
  const fail = (key: string, message: string) => {
    count++;
    if (count > MAX_ISSUES) return;
    first ??= message;
    addFieldError(errors, key, message);
  };

  const raw: { search?: string; ids?: string[] } = {};
  const accept = (key: string, values: readonly unknown[]) => {
    if (key !== 'search' && key !== 'ids') {
      fail(key, `Unknown query parameter. Allowed: ${OPTIONS_QUERY_PARAMS.join(', ')}`);
      return;
    }
    if (!values.every((value): value is string => typeof value === 'string')) {
      fail(key, 'Must be a string value');
      return;
    }
    if (key === 'search') {
      if (values.length !== 1) fail(key, 'Must appear at most once');
      else if (values[0] !== '') raw.search = values[0];
      return;
    }
    const ids = values.filter((value) => value !== '');
    if (ids.length > 0) raw.ids = [...(raw.ids ?? []), ...ids];
  };
  if (params instanceof URLSearchParams) {
    for (const key of new Set(params.keys())) accept(key, params.getAll(key));
  } else {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      accept(key, Array.isArray(value) ? value : [value]);
    }
  }

  let search: string | undefined;
  let searchTerms: string[] = [];
  if (raw.search !== undefined) {
    const text = raw.search.trim();
    const checked = searchSchema.safeParse(text);
    if (!checked.success) fail('search', checked.error.issues[0]?.message ?? 'Invalid search');
    else if (text) {
      searchTerms = splitSearchTerms(text, options.splitTerms ?? true);
      if (searchTerms.length > MAX_SEARCH_TERMS) {
        fail('search', `At most ${MAX_SEARCH_TERMS} search terms are allowed`);
      } else search = text;
    }
  }

  let ids: RecordId[] | undefined;
  if (raw.ids !== undefined) {
    if (raw.ids.length > MAX_IN_VALUES) {
      fail('ids', `At most ${MAX_IN_VALUES} ids are allowed`);
    } else {
      const seen = new Set<RecordId>();
      for (const [index, segment] of raw.ids.entries()) {
        const parsed = codec.parse(segment);
        if (!parsed.ok) fail(`ids.${index}`, parsed.error);
        else seen.add(parsed.value);
      }
      ids = [...seen];
    }
  }
  // A blank `search` counts as absent (as `?search=` does), so `?search=%20&ids=1` is fine (N1).
  if (raw.search?.trim() && raw.ids !== undefined) {
    fail('ids', '`search` and `ids` cannot be combined');
  }

  if (count > 0) {
    const more = count > MAX_ISSUES ? ` (and ${count - MAX_ISSUES} more problems)` : '';
    return err(invalidQueryError(errors, `Invalid query: ${first}${more}`));
  }
  return ok({ ...(search ? { search } : {}), searchTerms, ...(ids ? { ids } : {}) });
}
