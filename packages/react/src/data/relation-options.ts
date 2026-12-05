/**
 * `GET /:resource/options/:relation` (docs/protocol.md §10.4) through the data provider's `custom`:
 * the options of a `belongsTo` field or relation filter, by search or by the current ids.
 */
import { MAX_IN_VALUES, type RelationOption, serializeOptionsQuery } from '@fila-ts/core';
import type { BaseKey, CustomParams, DataProvider } from '@refinedev/core';
import { clientError } from './errors.ts';
import { boundSearch } from './list-query.ts';

export interface RelationOptionsRequest {
  /** The resource that declares the relation (`orders`). */
  resource: string;
  /** The `belongsTo` relation name (`customer`), not the foreign key. */
  relation: string;
  /** Options whose search fields match (first `MAX_OPTIONS`). Exclusive with `ids`. */
  search?: string;
  /**
   * Whether the **target** resource splits `search` into words (`target.table.splitSearchTerms`,
   * docs/protocol.md §10.4). Default `true`: bounds `search` to `MAX_SEARCH_TERMS` terms so the
   * server never rejects long queries with 400. Pass `false` when the target disables splitting.
   */
  splitTerms?: boolean;
  /** Labels of these ids (the current value of a field or of a filter from the URL). */
  ids?: readonly BaseKey[];
}

/**
 * Query map built from core's `serializeOptionsQuery`: `{ search }` or `{ ids: [...] }`. A plain
 * object (not `URLSearchParams`) hashes reliably in TanStack Query's `useCustom` cache keys while
 * `createFilaDataProvider().custom` emits repeated `?ids=1&ids=2` parameters.
 */
export type RelationOptionsQuery = Record<string, string | string[]>;

/**
 * `custom` params for a single `options/:relation` request. Returned by `relationOptionsParams`
 * when a request should be sent; `null` means no request is needed (e.g. `ids: []`).
 */
export interface RelationOptionsParams extends CustomParams<RelationOptionsQuery> {
  url: string;
  method: 'get';
  query: RelationOptionsQuery;
}

function encodeSegment(part: string, label: string): string {
  if (part === '' || part === '.' || part === '..') {
    throw clientError('invalid_request', `Invalid ${label} segment "${part}"`);
  }
  return encodeURIComponent(part);
}

/**
 * Builds the `custom` params of one options request, for `useCustom` or `dataProvider.custom`.
 *
 * - Returns `null` when `ids` is an empty array (`ids: []`), so callers explicitly skip the request
 *   instead of sending `?ids=` (which the server treats as absent and answers with the first
 *   `MAX_OPTIONS` records). With Refine's `useCustom`, disable the query when `params === null`:
 *   ```ts
 *   const params = relationOptionsParams({ resource: 'orders', relation: 'customer', ids });
 *   useCustom<OptionsResponse>({
 *     url: params?.url ?? '',
 *     method: 'get',
 *     config: params ? { query: params.query } : undefined,
 *     queryOptions: { enabled: params !== null },
 *   });
 *   ```
 * - Uses core's `serializeOptionsQuery`: one `ids` parameter per id (`?ids=1&ids=2`, never joined
 *   with `,` so string ids containing commas work), at most `MAX_IN_VALUES` ids per request.
 * - `search` has NUL characters stripped, is bounded to `MAX_STRING_LENGTH` Unicode code points and
 *   (when `splitTerms` is `true`, the default) to `MAX_SEARCH_TERMS` terms via `boundSearch`.
 */
export function relationOptionsParams({
  resource,
  relation,
  search,
  splitTerms = true,
  ids,
}: RelationOptionsRequest): RelationOptionsParams | null {
  const url = `${encodeSegment(resource, 'resource')}/options/${encodeSegment(relation, 'relation')}`;
  let serialized: URLSearchParams;
  if (ids !== undefined) {
    if (search !== undefined) {
      throw clientError('invalid_request', 'Relation options take `search` or `ids`, not both');
    }
    if (ids.length === 0) return null;
    if (ids.length > MAX_IN_VALUES) {
      throw clientError('invalid_request', `At most ${MAX_IN_VALUES} ids per options request`);
    }
    for (const id of ids) {
      if (String(id) === '') {
        throw clientError('invalid_request', 'Relation option ids cannot be empty');
      }
    }
    serialized = serializeOptionsQuery({ ids });
  } else if (search !== undefined) {
    const bounded = boundSearch(search, splitTerms);
    serialized = serializeOptionsQuery(bounded ? { search: bounded } : {});
  } else {
    serialized = serializeOptionsQuery({});
  }

  const query: RelationOptionsQuery = {};
  const searchValue = serialized.get('search');
  if (searchValue !== null) query.search = searchValue;
  const idValues = serialized.getAll('ids');
  if (idValues.length > 0) query.ids = idValues;

  return {
    url,
    method: 'get',
    query,
  };
}

function isOption(value: unknown): value is RelationOption {
  if (typeof value !== 'object' || value === null) return false;
  const option = value as Record<string, unknown>;
  return (
    (typeof option.value === 'string' || typeof option.value === 'number') &&
    typeof option.label === 'string'
  );
}

/**
 * Fetches relation options with the provider's `custom`. With `ids`, requests are chunked by
 * `MAX_IN_VALUES` and the result follows the order of `ids` (unknown ids are omitted). Without
 * `ids`, one search request. Requires a provider with `custom` (`createFilaDataProvider` has it).
 */
export async function fetchRelationOptions(
  dataProvider: DataProvider,
  request: RelationOptionsRequest,
  meta?: CustomParams['meta'],
): Promise<RelationOption[]> {
  const custom = dataProvider.custom;
  if (!custom) throw clientError('invalid_request', 'The data provider has no custom() method');
  const call = async (params: RelationOptionsParams) => {
    const { data } = await custom({ ...params, ...(meta ? { meta } : {}) });
    const options = (data as { data?: unknown }).data;
    if (!Array.isArray(options) || !options.every(isOption)) {
      throw clientError('invalid_response', 'The API returned invalid relation options');
    }
    return options;
  };

  if (request.ids === undefined) {
    const params = relationOptionsParams(request);
    return params ? call(params) : [];
  }
  if (request.search !== undefined) {
    throw clientError('invalid_request', 'Relation options take `search` or `ids`, not both');
  }
  const seen = new Set<string>();
  const ids: BaseKey[] = [];
  for (const id of request.ids) {
    const key = String(id);
    if (key === '') {
      throw clientError('invalid_request', 'Relation option ids cannot be empty');
    }
    if (!seen.has(key)) {
      seen.add(key);
      ids.push(id);
    }
  }
  if (ids.length === 0) return [];
  const chunks: BaseKey[][] = [];
  for (let i = 0; i < ids.length; i += MAX_IN_VALUES) chunks.push(ids.slice(i, i + MAX_IN_VALUES));
  const pages = await Promise.all(
    chunks.map((chunk) => {
      const params = relationOptionsParams({ ...request, ids: chunk });
      return params ? call(params) : Promise.resolve([]);
    }),
  );
  const byId = new Map(pages.flat().map((option) => [String(option.value), option]));
  return ids.flatMap((id) => {
    const option = byId.get(String(id));
    return option ? [option] : [];
  });
}
