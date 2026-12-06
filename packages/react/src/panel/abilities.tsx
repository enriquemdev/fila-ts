'use client';

/**
 * The user's abilities in the panel (WP2.1, docs/protocol.md §12.3): `GET {api}/_me`, loaded once
 * per panel session through the data provider's `custom` (so it carries the same headers and
 * credentials as every other request) and shared through `useAbilities()`.
 *
 * Abilities only hide or disable UI; the server re-checks the policy on every request (403). So the
 * panel is **optimistic while it does not know**: until `_me` answers, or if it cannot (a data
 * provider without `custom`, a server without `_me`, a network error), `allows()` returns `true`
 * and the server stays the authority. Once `_me` is known, `false` hides the navigation item and
 * blocks the page (`FilaView`). Record abilities travel with each record (`$abilities`).
 */
import {
  type Ability,
  abilityChecker,
  canWriteField as canWriteFieldOf,
  getRecordAbilities,
  isRecordAbility,
  ME_PATH,
  type MeResponse,
  type MeUser,
  meResponseSchema,
  type ResourceAbilities,
  type ResourceAbility,
} from '@fila-ts/core';
import { useDataProvider } from '@refinedev/core';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useMemo } from 'react';

/** `loading` until `_me` answers; `unavailable` when it cannot be loaded (see above). */
export type FilaAbilitiesStatus = 'loading' | 'ready' | 'unavailable';

export interface FilaAbilities {
  readonly status: FilaAbilitiesStatus;
  /** The user as `describeUser` shows it, once loaded. */
  readonly user: MeUser | undefined;
  /** Resource abilities by resource name, once loaded. */
  readonly resources: Readonly<Record<string, ResourceAbilities>> | undefined;
  /**
   * The abilities of one resource, once `_me` is loaded and lists it (`undefined` otherwise). Pass
   * them to `abilityChecker` (`@fila-ts/core`) for the `can` of a schema's closures.
   */
  forResource(name: string): ResourceAbilities | undefined;
  /**
   * Whether the UI offers a resource ability (`viewAny`, `create`, `deleteAny`…): `false` only when
   * the loaded `_me` says so; `true` while unknown (optimistic: the server answers 403 anyway).
   */
  allows(name: string, ability: ResourceAbility): boolean;
  /** Loads `_me` again (after a login change). */
  refetch(): void;
}

/** Query key of `GET /_me` in the panel's QueryClient (invalidate it after a login change). */
export const FILA_ME_QUERY_KEY = ['fila', ME_PATH] as const;

const UNKNOWN: FilaAbilities = Object.freeze({
  status: 'unavailable',
  user: undefined,
  resources: undefined,
  forResource: () => undefined,
  allows: () => true,
  refetch: () => {},
});

const FilaAbilitiesContext = createContext<FilaAbilities>(UNKNOWN);

/**
 * The user's abilities (`GET /_me`). Outside a `FilaPanel` (or with `abilities={false}`) it is
 * `unavailable`: everything is allowed in the UI.
 */
export function useAbilities(): FilaAbilities {
  return useContext(FilaAbilitiesContext);
}

/** Loads `_me` inside `<Refine>` (it needs the data provider and the QueryClient). */
export function FilaAbilitiesProvider({
  enabled = true,
  children,
}: {
  enabled?: boolean;
  children: ReactNode;
}) {
  const provider = useDataProvider()();
  const custom = enabled && typeof provider.custom === 'function';
  const query = useQuery({
    queryKey: FILA_ME_QUERY_KEY,
    queryFn: async (): Promise<MeResponse> => {
      if (!provider.custom) throw new Error('The data provider has no custom()');
      const response = await provider.custom<MeResponse>({ url: ME_PATH, method: 'get' });
      // A body that is not a `_me` response (another server, a proxy page) is "unknown", never a
      // partial set of abilities.
      return meResponseSchema.parse(response.data);
    },
    enabled: custom,
    // One load per session; a login change invalidates `FILA_ME_QUERY_KEY` (or calls `refetch`).
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    // Not the list's previous data: another session's abilities never stand in for these.
    placeholderData: undefined,
    // A failure leaves the panel optimistic at once (the server still answers 403) instead of
    // retrying with back-off; it is retried on the next mount or `refetch`.
    retry: false,
  });

  const { data, refetch } = query;
  const status: FilaAbilitiesStatus = data
    ? 'ready'
    : !custom || query.status === 'error'
      ? 'unavailable'
      : 'loading';

  const value = useMemo<FilaAbilities>(() => {
    if (!data) {
      return { ...UNKNOWN, status, refetch: () => void refetch() };
    }
    const forResource = (name: string) =>
      Object.hasOwn(data.resources, name) ? data.resources[name] : undefined;
    return {
      status,
      user: data.user,
      resources: data.resources,
      forResource,
      // A resource `_me` does not list (no generated controller) is unknown: allowed.
      allows: (name, ability) => forResource(name)?.[ability] !== false,
      refetch: () => void refetch(),
    };
  }, [data, status, refetch]);

  return <FilaAbilitiesContext.Provider value={value}>{children}</FilaAbilitiesContext.Provider>;
}

/** `can` / `canWriteField` for a schema's closures, from `_me` and the record's `$abilities`. */
export interface SchemaAbilities {
  readonly can: (ability: Ability) => boolean;
  readonly canWriteField: (field: string) => boolean;
}

/**
 * The `can` and `canWriteField` a form, infolist or view passes to its closures when the caller does
 * not (WP2.3 review I2). Resource abilities come from `_me`, record abilities from the record's
 * `$abilities`, field abilities from the record (edit) or the resource (create). Optimistic while
 * unknown, like `allows()`: an ability `_me` (or the record) has not told yet is `true`; the server
 * stays the authority.
 */
export function useSchemaAbilities(resourceName: string, record?: unknown): SchemaAbilities {
  const abilities = useAbilities();
  const resource = abilities.forResource(resourceName);
  const recordAbilities = useMemo(() => getRecordAbilities(record), [record]);
  return useMemo(() => {
    const checker = abilityChecker(resource, recordAbilities, {
      fallbackRecordAbilities: recordAbilities === undefined,
    });
    return {
      can: (ability) =>
        !isRecordAbility(ability) && resource === undefined ? true : checker(ability),
      canWriteField: (field) =>
        canWriteFieldOf(record === undefined ? resource : (recordAbilities ?? resource), field),
    };
  }, [resource, recordAbilities, record]);
}
