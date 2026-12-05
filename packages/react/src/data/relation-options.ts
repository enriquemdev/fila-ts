/**
 * `GET /:resource/options/:relation` (docs/protocol.md §10.4) through the data provider's `custom`:
 * the options of a `belongsTo` field or relation filter, by search or by the current ids.
 */
import { MAX_OPTIONS, type RelationOption } from '@fila-ts/core';
import type { BaseKey, CustomParams, DataProvider } from '@refinedev/core';
import { clientError } from './errors.ts';
import { sanitizeSearchText } from './list-query.ts';

export interface RelationOptionsRequest {
  /** The resource that declares the relation (`orders`). */
  resource: string;
  /** The `belongsTo` relation name (`customer`), not the foreign key. */
  relation: string;
  /** Options whose search fields match (first `MAX_OPTIONS`). Exclusive with `ids`. */
  search?: string;
  /** Labels of these ids (the current value of a field or of a filter from the URL). */
  ids?: readonly BaseKey[];
}

/**
 * `custom` params for a single `options/:relation` request. Returned by `relationOptionsParams`
 * when a request should be sent; `null` means no request is needed (e.g. `ids: []`).
 */
export interface RelationOptionsParams extends CustomParams<Record<string, string>> {
  url: string;
  method: 'get';
  query: Record<string, string>;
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
 * - `search` has NUL characters stripped and is bounded to `MAX_STRING_LENGTH` Unicode code points.
 * - At most `MAX_OPTIONS` ids per request: use `fetchRelationOptions` for more.
 *
 * NOTE: the `ids` encoding (`?ids=1,2,3`) follows docs/protocol.md §10.4 today; the WP1.0 review (I5)
 * moves it to a shared `serializeOptionsQuery` in core, which this function will call.
 */
export function relationOptionsParams({
  resource,
  relation,
  search,
  ids,
}: RelationOptionsRequest): RelationOptionsParams | null {
  const url = `${encodeSegment(resource, 'resource')}/options/${encodeSegment(relation, 'relation')}`;
  const query: Record<string, string> = {};
  if (ids !== undefined) {
    if (search !== undefined) {
      throw clientError('invalid_request', 'Relation options take `search` or `ids`, not both');
    }
    if (ids.length === 0) return null;
    if (ids.length > MAX_OPTIONS) {
      throw clientError('invalid_request', `At most ${MAX_OPTIONS} ids per options request`);
    }
    query.ids = ids.map(String).join(',');
  } else if (search !== undefined) {
    const { text } = sanitizeSearchText(search);
    if (text) query.search = text;
  }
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
 * `MAX_OPTIONS` and the result follows the order of `ids` (unknown ids are omitted). Without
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
  const ids = [...new Set(request.ids.map(String))];
  if (ids.length === 0) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += MAX_OPTIONS) chunks.push(ids.slice(i, i + MAX_OPTIONS));
  const pages = await Promise.all(
    chunks.map((chunk) => {
      const params = relationOptionsParams({ ...request, ids: chunk });
      return params ? call(params) : Promise.resolve([]);
    }),
  );
  const byId = new Map(pages.flat().map((option) => [String(option.value), option]));
  return ids.flatMap((id) => {
    const option = byId.get(id);
    return option ? [option] : [];
  });
}
