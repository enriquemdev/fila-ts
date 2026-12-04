/**
 * Refine data provider for the fila-ts admin protocol (docs/protocol.md):
 *
 *   getList     GET    {api}/{resource}?page=&perPage=&sort=&search=&filters=   → { data, total }
 *   getMany     GET    {api}/{resource}?filters=[{"field":"id","operator":"in",…}] (chunked)
 *   getOne      GET    {api}/{resource}/{id}                                    → record
 *   create      POST   {api}/{resource}                                         → record
 *   update      PATCH  {api}/{resource}/{id}                                    → record
 *   deleteOne   DELETE {api}/{resource}/{id}                                    → deleted record
 *   deleteMany  POST   {api}/{resource}/bulk/delete  { ids }                    → { count }
 *   custom      any    {api}/{url}  (e.g. options/:relation, future actions)
 *
 * Every rejection is a `FilaHttpError` (see errors.ts). Platform-neutral: no React, no Next.
 */
import {
  type AnyResource,
  deriveWhitelist,
  formatSort,
  MAX_IN_VALUES,
  MAX_PER_PAGE,
  normalizeFilters,
  parseListQuery,
  type ResourceWhitelist,
  serializeListQuery,
} from '@fila-ts/core';
import type {
  BaseKey,
  BaseRecord,
  CustomParams,
  DataProvider,
  GetListParams,
  MetaQuery,
} from '@refinedev/core';
import { clientError, toFilaHttpError } from './errors.ts';
import { toFilters, toListQuery, toSort } from './list-query.ts';

/** Headers sent with every request: static, or computed per request (e.g. a fresh access token). */
export type FilaHeaders = HeadersInit | (() => HeadersInit | Promise<HeadersInit>);

export interface FilaDataProviderOptions {
  /** Base URL of the admin API, e.g. `https://api.example.com/api/admin` or `/api/admin`. */
  apiUrl: string;
  /**
   * The panel's resources. Optional; with them the provider bounds search by each resource's
   * `splitSearchTerms` and can validate queries (`validateQueries`).
   */
  resources?: readonly AnyResource[];
  /** `fetch` implementation (tests, SSR, instrumentation). Default: the global `fetch`. */
  fetch?: typeof fetch;
  /**
   * Extra headers for every request (auth of the host). `meta.headers` is deliberately ignored:
   * Refine builds `meta` from the page's query string, so a crafted link could set them.
   */
  headers?: FilaHeaders;
  /**
   * `fetch` credentials mode. Use `'include'` when the API is on another origin and authenticates
   * with cookies. Default: the `fetch` default (`same-origin`).
   */
  credentials?: RequestCredentials;
  /**
   * Development aid: check every list query against the resource's client-side whitelist
   * (`parseListQuery`) and `console.warn` what the server would reject. The request is sent anyway.
   */
  validateQueries?: boolean;
}

/**
 * Longest URL-encoded `filters` parameter of one `getMany` request. Keeps URLs well below common
 * proxy limits (8 KB) and the raw `MAX_FILTERS_PARAM_LENGTH` (WP1.0 review §7.6).
 */
export const GET_MANY_MAX_ENCODED_FILTER_LENGTH = 4096;

const ABSOLUTE_URL = /^[a-z][a-z\d+.-]*:|^\/\//i;
/** Stand-in origin to resolve a relative `apiUrl` (same-origin API) for the `custom` URL check. */
const RELATIVE_ORIGIN = 'http://same-origin.invalid';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'HEAD' | 'OPTIONS';

interface RequestOptions {
  method?: Method;
  body?: unknown;
  meta?: MetaQuery;
  headers?: HeadersInit;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name: unknown }).name === 'AbortError'
  );
}

/** A Refine `DataProvider` whose optional methods used by fila-ts are always present. */
export type FilaDataProvider = DataProvider &
  Required<Pick<DataProvider, 'getMany' | 'deleteMany' | 'custom'>>;

/** Creates the data provider. One instance per panel (it holds no state besides its options). */
export function createFilaDataProvider(options: FilaDataProviderOptions): FilaDataProvider {
  const base = options.apiUrl.replace(/\/+$/, '');
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  const resources = new Map((options.resources ?? []).map((r) => [r.name, r]));
  const whitelists = new Map<string, ResourceWhitelist>();

  const segment = (part: BaseKey) => encodeURIComponent(String(part));
  const resourceUrl = (resource: string, ...path: BaseKey[]) =>
    [base, segment(resource), ...path.map(segment)].join('/');

  async function request(url: string, init: RequestOptions = {}): Promise<unknown> {
    const headers = new Headers({ accept: 'application/json' });
    if (init.body !== undefined) headers.set('content-type', 'application/json');
    const extra = typeof options.headers === 'function' ? await options.headers() : options.headers;
    for (const source of [extra, init.headers]) {
      if (source) {
        new Headers(source).forEach((value, key) => {
          headers.set(key, value);
        });
      }
    }
    const signal = abortSignalOf(init.meta);

    let response: Response;
    try {
      response = await fetcher(url, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        ...(options.credentials ? { credentials: options.credentials } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      // A cancelled query (React Query aborts on unmount/refetch) must stay an AbortError.
      if (isAbortError(error) || signal?.aborted) throw error;
      throw clientError('network', 'Network error: the API could not be reached');
    }

    const text = response.status === 204 ? '' : await response.text().catch(() => '');
    let body: unknown = null;
    let parsed = true;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        parsed = false;
      }
    }
    if (!response.ok) throw toFilaHttpError(response.status, body, response.statusText);
    if (!parsed) throw clientError('invalid_response', 'The API returned an invalid response');
    return body;
  }

  function expectRecord<T>(body: unknown): T {
    if (!isRecordObject(body)) {
      throw clientError('invalid_response', 'The API returned an invalid record');
    }
    return body as T;
  }

  function expectList<T>(body: unknown): { data: T[]; total: number } {
    if (!isRecordObject(body) || !Array.isArray(body.data) || typeof body.total !== 'number') {
      throw clientError('invalid_response', 'The API returned an invalid list');
    }
    return { data: body.data as T[], total: body.total };
  }

  function validate(resource: string, params: URLSearchParams): void {
    const definition = resources.get(resource);
    if (!options.validateQueries || !definition) return;
    let whitelist = whitelists.get(resource);
    if (!whitelist) {
      whitelist = deriveWhitelist(definition);
      whitelists.set(resource, whitelist);
    }
    const result = parseListQuery(params, whitelist);
    if (!result.ok) {
      console.warn(`[fila-ts] ${resource}: ${result.error.message}`, result.error.errors);
    }
  }

  async function list<T>(resource: string, params: URLSearchParams, meta?: MetaQuery) {
    validate(resource, params);
    const query = params.size ? `?${params}` : '';
    return expectList<T>(await request(`${resourceUrl(resource)}${query}`, { meta }));
  }

  return {
    getApiUrl: () => base,

    async getList<TData extends BaseRecord = BaseRecord>(params: GetListParams) {
      const { resource, meta } = params;
      const { query, unpaginated } = toListQuery(params, resources.get(resource));
      const result = await list<TData>(resource, serializeListQuery(query), meta);
      if (unpaginated && result.total > result.data.length) {
        throw clientError(
          'too_many_records',
          `"${resource}" has ${result.total} records; an unpaginated list shows at most ${MAX_PER_PAGE}. Use server-side pagination.`,
        );
      }
      return result;
    },

    async getMany<TData extends BaseRecord = BaseRecord>({
      resource,
      ids,
      meta,
    }: {
      resource: string;
      ids: BaseKey[];
      meta?: MetaQuery;
    }) {
      const unique = uniqueIds(ids);
      if (unique.length === 0) return { data: [] };
      const chunks = chunkIds(unique);
      const pages = await Promise.all(
        chunks.map((chunk) =>
          list<TData>(
            resource,
            serializeListQuery({
              page: 1,
              perPage: MAX_PER_PAGE,
              filters: [{ field: 'id', operator: 'in', value: chunk }],
            }),
            meta,
          ),
        ),
      );
      // The order of a list response is not the order of `ids`: reorder, omit missing records.
      const byId = new Map<string, TData>();
      for (const page of pages) {
        for (const record of page.data) byId.set(String(record.id), record);
      }
      const data = unique.flatMap((id) => {
        const record = byId.get(String(id));
        return record ? [record] : [];
      });
      return { data };
    },

    async getOne<TData extends BaseRecord = BaseRecord>({
      resource,
      id,
      meta,
    }: {
      resource: string;
      id: BaseKey;
      meta?: MetaQuery;
    }) {
      return { data: expectRecord<TData>(await request(resourceUrl(resource, id), { meta })) };
    },

    async create<TData extends BaseRecord = BaseRecord, TVariables = unknown>({
      resource,
      variables,
      meta,
    }: {
      resource: string;
      variables: TVariables;
      meta?: MetaQuery;
    }) {
      const body = await request(resourceUrl(resource), { method: 'POST', body: variables, meta });
      return { data: expectRecord<TData>(body) };
    },

    async update<TData extends BaseRecord = BaseRecord, TVariables = unknown>({
      resource,
      id,
      variables,
      meta,
    }: {
      resource: string;
      id: BaseKey;
      variables: TVariables;
      meta?: MetaQuery;
    }) {
      const body = await request(resourceUrl(resource, id), {
        method: 'PATCH',
        body: variables,
        meta,
      });
      return { data: expectRecord<TData>(body) };
    },

    async deleteOne<TData extends BaseRecord = BaseRecord>({
      resource,
      id,
      meta,
    }: {
      resource: string;
      id: BaseKey;
      meta?: MetaQuery;
    }) {
      const body = await request(resourceUrl(resource, id), { method: 'DELETE', meta });
      return { data: expectRecord<TData>(body) };
    },

    async deleteMany<TData extends BaseRecord = BaseRecord>({
      resource,
      ids,
      meta,
    }: {
      resource: string;
      ids: BaseKey[];
      meta?: MetaQuery;
    }) {
      // One request, one transaction (all or nothing). More than MAX_BULK_IDS is a 422.
      const body = await request(resourceUrl(resource, 'bulk', 'delete'), {
        method: 'POST',
        body: { ids },
        meta,
      });
      if (!isRecordObject(body) || typeof body.count !== 'number') {
        throw clientError('invalid_response', 'The API returned an invalid bulk response');
      }
      // The protocol answers `{ count }`; Refine only needs the ids to update its cache.
      return { data: ids.map((id) => ({ id }) as TData) };
    },

    async custom<TData extends BaseRecord = BaseRecord, TQuery = unknown, TPayload = unknown>(
      params: CustomParams<TQuery, TPayload>,
    ) {
      const url = resolveCustomUrl(base, params.url);
      const query = toSearchParams(params.query);
      if (params.sorters?.length) query.set('sort', formatSort(toSort(params.sorters)));
      if (params.filters?.length) {
        const filters = normalizeFilters(toFilters(params.filters));
        if (filters.length) query.set('filters', JSON.stringify(filters));
      }
      const method = params.method.toUpperCase() as Method;
      const body = await request(query.size ? `${url}?${query}` : url, {
        method,
        ...(params.payload === undefined ? {} : { body: params.payload }),
        meta: params.meta,
        headers: toHeadersInit(params.headers),
      });
      return { data: body as TData };
    },
  };
}

/**
 * React Query's abort signal. Refine 5 spreads the query context into `meta` (`meta.signal`); the
 * `MetaQuery` type still declares `meta.queryContext.signal`, so both are read. Passing it to
 * `fetch` matters: Refine reads the signal for us, so React Query treats the request as cancellable
 * and, when a query loses its observers (StrictMode's double mount in dev, navigating away), drops
 * it and fetches again. Without the signal the dropped request stayed in flight: the double GET of
 * F0 gate U1.
 */
function abortSignalOf(meta: MetaQuery | undefined): AbortSignal | undefined {
  const candidates: unknown[] = [meta?.signal, meta?.queryContext?.signal];
  return candidates.find((value): value is AbortSignal => value instanceof AbortSignal);
}

function toHeadersInit(value: unknown): HeadersInit | undefined {
  if (value instanceof Headers || Array.isArray(value)) return value as HeadersInit;
  if (!isRecordObject(value)) return undefined;
  const headers: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && item !== null) headers[key] = String(item);
  }
  return headers;
}

/**
 * `custom` URLs are relative to `apiUrl` (`customers/options/customer`, a leading `/` is ignored),
 * or absolute but inside it. Anything else is refused: the provider's headers may carry credentials.
 * The check runs on the resolved URL (same origin, path under `apiUrl`'s path after `.`/`..`
 * normalisation), so `//host`, `../` and `%2e%2e` cannot leave the API, whatever `apiUrl` is.
 */
export function resolveCustomUrl(base: string, url: string): string {
  const outside = () =>
    clientError('invalid_request', `custom() URL "${url}" is outside the API URL`);
  if (url.includes('\\')) throw outside();
  const path = url.replace(/^\/+/, '');
  const candidate = ABSOLUTE_URL.test(url) ? url : path ? `${base}/${path}` : base;

  const baseIsAbsolute = ABSOLUTE_URL.test(base);
  const root = new URL(base || '/', RELATIVE_ORIGIN);
  const target = new URL(candidate || '/', RELATIVE_ORIGIN);
  const basePath = root.pathname.replace(/\/+$/, '');
  const inside =
    target.origin === root.origin &&
    (basePath === '' || target.pathname === basePath || target.pathname.startsWith(`${basePath}/`));
  if (!inside) throw outside();
  return baseIsAbsolute ? target.href : `${target.pathname}${target.search}${target.hash}`;
}

/**
 * `custom` query → URLSearchParams. Plain values are stringified, `undefined`/`null` skipped and
 * arrays joined with `,` (the protocol never repeats a parameter: `?ids=1,2,3`).
 */
export function toSearchParams(query: unknown): URLSearchParams {
  if (query instanceof URLSearchParams) return new URLSearchParams(query);
  const params = new URLSearchParams();
  if (!isRecordObject(query)) return params;
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, Array.isArray(value) ? value.map(String).join(',') : String(value));
  }
  return params;
}

function uniqueIds(ids: readonly BaseKey[]): BaseKey[] {
  const seen = new Set<string>();
  return ids.filter((id) => {
    const key = String(id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function encodedFilterLength(ids: readonly BaseKey[]): number {
  return encodeURIComponent(JSON.stringify([{ field: 'id', operator: 'in', value: ids }])).length;
}

/**
 * Splits ids into `in` filters of at most `MAX_IN_VALUES` ids and
 * `GET_MANY_MAX_ENCODED_FILTER_LENGTH` URL-encoded characters (long string ids). Order is kept.
 */
export function chunkIds(ids: readonly BaseKey[]): BaseKey[][] {
  const chunks: BaseKey[][] = [];
  let current: BaseKey[] = [];
  for (const id of ids) {
    const candidate = [...current, id];
    const full =
      candidate.length > MAX_IN_VALUES ||
      encodedFilterLength(candidate) > GET_MANY_MAX_ENCODED_FILTER_LENGTH;
    if (full && current.length > 0) {
      chunks.push(current);
      current = [id];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
