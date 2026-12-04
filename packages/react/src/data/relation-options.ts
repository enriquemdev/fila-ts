/**
 * `GET /:resource/options/:relation` (docs/protocol.md §10.4) through the data provider's `custom`:
 * the options of a `belongsTo` field or relation filter, by search or by the current ids.
 */
import { MAX_OPTIONS, type RelationOption } from '@fila-ts/core';
import type { BaseKey, CustomParams, DataProvider } from '@refinedev/core';
import { clientError } from './errors.ts';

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
 * The `custom` params of one options request, for `useCustom` or `dataProvider.custom`.
 * At most `MAX_OPTIONS` ids per request: use `fetchRelationOptions` for more.
 *
 * NOTE: the `ids` encoding (`?ids=1,2,3`) follows docs/protocol.md §10.4 today; the WP1.0 review (I5)
 * moves it to a shared `serializeOptionsQuery` in core, which this function will call.
 */
export function relationOptionsParams({
  resource,
  relation,
  search,
  ids,
}: RelationOptionsRequest): CustomParams<Record<string, string>> {
  const query: Record<string, string> = {};
  if (ids !== undefined) {
    if (search !== undefined) {
      throw clientError('invalid_request', 'Relation options take `search` or `ids`, not both');
    }
    if (ids.length > MAX_OPTIONS) {
      throw clientError('invalid_request', `At most ${MAX_OPTIONS} ids per options request`);
    }
    query.ids = ids.map(String).join(',');
  } else if (search?.trim()) {
    query.search = search.trim();
  }
  return {
    url: `${encodeURIComponent(resource)}/options/${encodeURIComponent(relation)}`,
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
  const call = async (params: CustomParams<Record<string, string>>) => {
    const { data } = await custom({ ...params, ...(meta ? { meta } : {}) });
    const options = (data as { data?: unknown }).data;
    if (!Array.isArray(options) || !options.every(isOption)) {
      throw clientError('invalid_response', 'The API returned invalid relation options');
    }
    return options;
  };

  if (request.ids === undefined) return call(relationOptionsParams(request));
  const ids = [...new Set(request.ids.map(String))];
  if (ids.length === 0) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += MAX_OPTIONS) chunks.push(ids.slice(i, i + MAX_OPTIONS));
  const pages = await Promise.all(
    chunks.map((chunk) => call(relationOptionsParams({ ...request, ids: chunk }))),
  );
  const byId = new Map(pages.flat().map((option) => [String(option.value), option]));
  return ids.flatMap((id) => {
    const option = byId.get(id);
    return option ? [option] : [];
  });
}
