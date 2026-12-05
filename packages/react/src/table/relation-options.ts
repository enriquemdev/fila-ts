/**
 * Options of a `select` filter with `relation` (docs/protocol.md §10.4), through the data
 * provider's `custom`. The query is built with core's `serializeOptionsQuery` (one `ids` parameter
 * per id), the only form the server accepts for several ids.
 */
import {
  type AnyResource,
  MAX_IN_VALUES,
  MAX_SEARCH_TERMS,
  type RelationOption,
  type ScalarValue,
  serializeOptionsQuery,
} from '@fila-ts/core';
import type { DataProvider } from '@refinedev/core';
import { boundSearchInput } from './table-query.ts';

function isOption(value: unknown): value is RelationOption {
  if (typeof value !== 'object' || value === null) return false;
  const { value: id, label } = value as Record<string, unknown>;
  return (typeof id === 'string' || typeof id === 'number') && typeof label === 'string';
}

/**
 * The search as the target resource's options endpoint accepts it: NUL stripped, bounded length
 * and, when the target splits terms, at most `MAX_SEARCH_TERMS` words (the server answers 400 past
 * that instead of truncating).
 */
export function boundOptionsSearch(search: string, target: AnyResource | undefined): string {
  const bounded = boundSearchInput(search).trim();
  if (target && !target.table.splitSearchTerms) return bounded;
  return bounded.split(/\s+/).filter(Boolean).slice(0, MAX_SEARCH_TERMS).join(' ');
}

export interface FilterOptionsRequest {
  resource: AnyResource;
  relation: string;
  search?: string;
  ids?: readonly ScalarValue[];
  signal?: AbortSignal;
}

export async function fetchFilterOptions(
  dataProvider: DataProvider,
  { resource, relation, search, ids, signal }: FilterOptionsRequest,
): Promise<RelationOption[]> {
  const custom = dataProvider.custom;
  if (!custom) throw new Error('The data provider has no custom() method');
  const url = `${encodeURIComponent(resource.name)}/options/${encodeURIComponent(relation)}`;
  const call = async (query: URLSearchParams) => {
    const { data } = await custom({
      url,
      method: 'get',
      query,
      ...(signal ? { meta: { signal } } : {}),
    });
    const options = (data as { data?: unknown }).data;
    if (!Array.isArray(options) || !options.every(isOption)) {
      throw new Error('The API returned invalid relation options');
    }
    return options;
  };
  if (ids !== undefined) {
    if (ids.length === 0) return [];
    const chunks: (string | number)[][] = [];
    for (let i = 0; i < ids.length; i += MAX_IN_VALUES) {
      chunks.push(
        ids.slice(i, i + MAX_IN_VALUES).map((id) => (typeof id === 'number' ? id : String(id))),
      );
    }
    const results = await Promise.all(
      chunks.map((chunk) => call(serializeOptionsQuery({ ids: chunk }))),
    );
    return results.flat();
  }
  const target = resource.relations[relation]?.resource();
  const term = search === undefined ? '' : boundOptionsSearch(search, target);
  return call(serializeOptionsQuery(term ? { search: term } : {}));
}
