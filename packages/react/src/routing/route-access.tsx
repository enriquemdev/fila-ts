'use client';

/**
 * Which panel pages the user may open (WP2.1): the list needs `viewAny`, create needs `create`
 * (from `GET /_me`), edit needs the record's `$abilities.update` and a record that is not in the
 * trash (docs/protocol.md §18.5: a trashed record cannot be saved). Advisory only — the server
 * answers 403/404 to the requests anyway — and optimistic while unknown (see `useAbilities`), so a
 * page renders until the abilities that deny it arrive.
 */
import {
  type AnyResource,
  getRecordAbilities,
  isTrashedRecord,
  type RecordId,
} from '@fila-ts/core';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { PageHeader } from '../layout/page-header.tsx';
import { useAbilities } from '../panel/abilities.tsx';
import { useFilaUrls } from '../panel/context.ts';
import { PanelLink } from '../panel/panel-link.tsx';
import { buttonVariants } from '../ui/button-variants.ts';
import type { FilaRoute } from './routes.ts';

/** Whether a route is open to the user, as far as the panel knows. */
export function useRouteAccess(route: FilaRoute): 'allowed' | 'forbidden' {
  const abilities = useAbilities();
  const resource = route.page === 'not-found' || route.page === 'home' ? undefined : route.resource;
  const recordId = route.page === 'edit' ? route.id : undefined;
  const update = useCachedRecordAbility(resource, recordId, 'update');
  switch (route.page) {
    case 'list':
      return abilities.allows(route.resource.name, 'viewAny') ? 'allowed' : 'forbidden';
    case 'create':
      return abilities.allows(route.resource.name, 'create') ? 'allowed' : 'forbidden';
    case 'edit':
      return update === false ? 'forbidden' : 'allowed';
    default:
      return 'allowed';
  }
}

/**
 * A record ability from the record the page itself loaded (Refine's `getOne` query of that record
 * in the panel's QueryClient: `['data', provider, resource, 'one', id, …]`), without another
 * request. `undefined` until the record (with its `$abilities`) is in the cache. `update` and
 * `delete` are `false` for a record in the trash whatever its `$abilities` say (a server older than
 * the trash-aware abilities of §12.4 reports them from the policy alone).
 */
function useCachedRecordAbility(
  resourceDefinition: AnyResource | undefined,
  id: RecordId | undefined,
  ability: 'view' | 'update' | 'delete',
): boolean | undefined {
  const resource = resourceDefinition?.name;
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback(
    (onChange: () => void) =>
      cache.subscribe((event) => {
        if (event.type !== 'updated' && event.type !== 'removed') return;
        const [scope, , name, action, queryId] = event.query.queryKey;
        if (
          resource !== undefined &&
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
  const read = useCallback((): boolean | undefined => {
    if (resource === undefined || id === undefined) return undefined;
    const key = String(id);
    for (const query of cache.getAll()) {
      const [scope, , name, action, queryId] = query.queryKey;
      if (scope !== 'data' || name !== resource || action !== 'one' || queryId !== key) continue;
      const record = (query.state.data as { data?: unknown } | undefined)?.data;
      if (
        ability !== 'view' &&
        resourceDefinition !== undefined &&
        isTrashedRecord(resourceDefinition, record)
      ) {
        return false;
      }
      const value = getRecordAbilities(record)?.[ability];
      if (value !== undefined) return value;
    }
    return undefined;
  }, [cache, resource, resourceDefinition, id, ability]);
  return useSyncExternalStore(subscribe, read, () => undefined);
}

/** The page shown instead of a view the user may not open. */
export function FilaForbidden({ route }: { route: FilaRoute }) {
  const urls = useFilaUrls();
  const abilities = useAbilities();
  const resource = route.page === 'not-found' || route.page === 'home' ? undefined : route.resource;
  const backToList =
    resource !== undefined && route.page !== 'list' && abilities.allows(resource.name, 'viewAny');
  return (
    <div role="alert" className="flex flex-col items-start gap-3">
      <PageHeader
        title="Not allowed"
        description={
          resource
            ? `You do not have permission to ${ACTIONS[route.page] ?? 'open'} ${
                route.page === 'list' || route.page === 'create'
                  ? resource.pluralLabel.toLowerCase()
                  : `this ${resource.label.toLowerCase()}`
              }.`
            : 'You do not have permission to open this page.'
        }
      />
      <PanelLink
        href={backToList ? urls.list(resource) : urls.home()}
        className={buttonVariants({ variant: 'outline' })}
      >
        {backToList ? `Back to ${resource.pluralLabel.toLowerCase()}` : 'Back to the dashboard'}
      </PanelLink>
    </div>
  );
}

const ACTIONS: Partial<Record<FilaRoute['page'], string>> = {
  list: 'list',
  create: 'create',
  edit: 'edit',
  show: 'view',
};
