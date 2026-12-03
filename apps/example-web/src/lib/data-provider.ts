/**
 * Refine data provider for the fila-ts admin protocol (docs/PLAN.md §4):
 *
 *   GET    {api}/{resource}?page=&perPage=&sort=-a,b&search=&filters=<CrudFilters JSON>  → { data, total }
 *   GET    {api}/{resource}/{id}                                                          → record
 *   POST   {api}/{resource}                                                               → record (201)
 *   PATCH  {api}/{resource}/{id}                                                          → record
 *   DELETE {api}/{resource}/{id}                                                          → deleted record
 *   POST   {api}/{resource}/bulk/delete  { ids }                                          → { count }
 *
 * Errors come back as `{ statusCode, message, errors: { field: string[] } }`, which is Refine's
 * `HttpError`: `useForm` shows `errors[field]` under each field. Fase 1 moves this to
 * `@fila-ts/react` (WP1.3).
 */
import type {
  BaseKey,
  BaseRecord,
  CrudFilter,
  CrudSort,
  DataProvider,
  HttpError,
  Pagination,
} from '@refinedev/core';

/**
 * Global search travels as a Refine filter on this pseudo-field (same convention as Refine's
 * simple-rest provider), so it lives in the table's filter state: synced to the URL and resetting
 * the page like any other filter. The provider sends it as `search=`.
 */
export const SEARCH_FIELD = 'q';

export const DEFAULT_API_URL = 'http://localhost:4000/api/admin';

type Fetch = typeof fetch;

export function createDataProvider(apiUrl: string, fetcher: Fetch = fetch): DataProvider {
  const base = apiUrl.replace(/\/+$/, '');
  const url = (resource: string, ...path: (string | BaseKey)[]) =>
    [base, resource, ...path.map((part) => encodeURIComponent(String(part)))].join('/');

  async function request<T>(target: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetcher(target, {
        ...init,
        headers: {
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...init.headers,
        },
      });
    } catch {
      throw {
        statusCode: 0,
        message: 'Network error: the API could not be reached',
      } satisfies HttpError;
    }
    const body: unknown = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) throw toHttpError(response, body);
    return body as T;
  }

  return {
    getApiUrl: () => base,

    async getList<TData extends BaseRecord = BaseRecord>({
      resource,
      pagination,
      sorters,
      filters,
    }: {
      resource: string;
      pagination?: Pagination;
      sorters?: CrudSort[];
      filters?: CrudFilter[];
    }) {
      const query = listQuery({ pagination, sorters, filters });
      const target = `${url(resource)}${query.size ? `?${query}` : ''}`;
      const { data, total } = await request<{ data: TData[]; total: number }>(target);
      return { data, total };
    },

    async getOne<TData extends BaseRecord = BaseRecord>({
      resource,
      id,
    }: {
      resource: string;
      id: BaseKey;
    }) {
      return { data: await request<TData>(url(resource, id)) };
    },

    async create<TData extends BaseRecord = BaseRecord, TVariables = unknown>({
      resource,
      variables,
    }: {
      resource: string;
      variables: TVariables;
    }) {
      const data = await request<TData>(url(resource), {
        method: 'POST',
        body: JSON.stringify(variables),
      });
      return { data };
    },

    async update<TData extends BaseRecord = BaseRecord, TVariables = unknown>({
      resource,
      id,
      variables,
    }: {
      resource: string;
      id: BaseKey;
      variables: TVariables;
    }) {
      const data = await request<TData>(url(resource, id), {
        method: 'PATCH',
        body: JSON.stringify(variables),
      });
      return { data };
    },

    async deleteOne<TData extends BaseRecord = BaseRecord>({
      resource,
      id,
    }: {
      resource: string;
      id: BaseKey;
    }) {
      return { data: await request<TData>(url(resource, id), { method: 'DELETE' }) };
    },

    async deleteMany<TData extends BaseRecord = BaseRecord>({
      resource,
      ids,
    }: {
      resource: string;
      ids: BaseKey[];
    }) {
      await request<{ count: number }>(url(resource, 'bulk', 'delete'), {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      // The protocol answers `{ count }`; Refine only needs the ids to update its cache.
      return { data: ids.map((id) => ({ id }) as TData) };
    },
  };
}

/** Refine list params → protocol query string. */
export function listQuery({
  pagination,
  sorters,
  filters,
}: {
  pagination?: Pagination;
  sorters?: CrudSort[];
  filters?: CrudFilter[];
}): URLSearchParams {
  const query = new URLSearchParams();
  if (pagination?.mode !== 'off') {
    query.set('page', String(pagination?.currentPage ?? 1));
    query.set('perPage', String(pagination?.pageSize ?? 10));
  }
  if (sorters?.length) {
    query.set(
      'sort',
      sorters.map(({ field, order }) => (order === 'desc' ? `-${field}` : field)).join(','),
    );
  }
  const remaining: CrudFilter[] = [];
  for (const filter of filters ?? []) {
    if ('field' in filter && filter.field === SEARCH_FIELD) {
      const search = typeof filter.value === 'string' ? filter.value.trim() : '';
      if (search) query.set('search', search);
      continue;
    }
    const cleaned = withoutEmptyFilters(filter);
    if (cleaned) remaining.push(cleaned);
  }
  if (remaining.length) query.set('filters', JSON.stringify(remaining));
  return query;
}

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

/**
 * Refine keeps cleared filters around with an empty value; drop them so the URL stays short
 * (the API ignores them too).
 */
function withoutEmptyFilters(filter: CrudFilter): CrudFilter | undefined {
  if (filter.operator === 'and' || filter.operator === 'or') {
    const value = filter.value
      .map(withoutEmptyFilters)
      .filter((child): child is CrudFilter => child !== undefined);
    return value.length ? { ...filter, value } : undefined;
  }
  if (filter.operator === 'null' || filter.operator === 'nnull') return filter;
  if (isBlank(filter.value)) return undefined;
  if (filter.operator === 'between') {
    const range: unknown[] = Array.isArray(filter.value) ? filter.value : [];
    if (range.every(isBlank)) return undefined;
  }
  return filter;
}

function toHttpError(response: Response, body: unknown): HttpError {
  const payload = (typeof body === 'object' && body !== null ? body : {}) as {
    message?: unknown;
    errors?: unknown;
  };
  const message =
    typeof payload.message === 'string'
      ? payload.message
      : Array.isArray(payload.message)
        ? payload.message.join(', ')
        : response.statusText || `Request failed with status ${response.status}`;
  const error: HttpError = { statusCode: response.status, message };
  if (typeof payload.errors === 'object' && payload.errors !== null) {
    error.errors = payload.errors as HttpError['errors'];
  }
  return error;
}
