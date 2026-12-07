'use client';

/**
 * The record a page already loaded, read from Refine's cache without another request: the `getOne`
 * query of that record (`['data', provider, resource, 'one', id, …]`, as `routing/route-access`
 * reads it). The edit page's header (WP2.2) uses it, so it never fetches the record a second time
 * and follows the form's own refetches (e.g. after a row action invalidated the resource).
 */
import type { RecordId } from '@fila-ts/core';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

export function useCachedRecord(
  resource: string,
  id: RecordId | undefined,
): Record<string, unknown> | undefined {
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback(
    (onChange: () => void) =>
      cache.subscribe((event) => {
        if (event.type !== 'updated' && event.type !== 'removed') return;
        const [scope, , name, action, queryId] = event.query.queryKey;
        if (
          id !== undefined &&
          scope === 'data' &&
          name === resource &&
          action === 'one' &&
          String(queryId) === String(id)
        ) {
          onChange();
        }
      }),
    [cache, resource, id],
  );
  const read = useCallback((): Record<string, unknown> | undefined => {
    if (id === undefined) return undefined;
    const key = String(id);
    let latest: { at: number; record: Record<string, unknown> } | undefined;
    for (const query of cache.getAll()) {
      const [scope, , name, action, queryId] = query.queryKey;
      if (scope !== 'data' || name !== resource || action !== 'one' || String(queryId) !== key) {
        continue;
      }
      if (query.state.status !== 'success') continue;
      const record = (query.state.data as { data?: unknown } | undefined)?.data;
      if (typeof record !== 'object' || record === null) continue;
      if (!latest || query.state.dataUpdatedAt > latest.at) {
        latest = { at: query.state.dataUpdatedAt, record: record as Record<string, unknown> };
      }
    }
    return latest?.record;
  }, [cache, resource, id]);
  return useSyncExternalStore(subscribe, read, () => undefined);
}
