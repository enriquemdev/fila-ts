/**
 * Panel routes. Every resource has four pages under the panel's `basePath`:
 *
 *   {basePath}/{resource}            list
 *   {basePath}/{resource}/create     create
 *   {basePath}/{resource}/{id}       show
 *   {basePath}/{resource}/{id}/edit  edit
 *
 * plus the panel home (`{basePath}`). One Next catch-all (`app/{basePath}/[[...slug]]/page.tsx`)
 * serves them all: `resolveFilaRoute` picks the page from the route's own `slug` param, never from
 * Refine's `useResourceParams()` or the current pathname (docs/WORKPLAN.md §5, "Desviación WP0.2").
 */
import type { AnyResource, RecordId } from '@fila-ts/core';

export type FilaPageKind = 'home' | 'list' | 'create' | 'show' | 'edit' | 'not-found';

/** Why a URL matched no page. */
export type FilaNotFoundReason = 'unknown-resource' | 'unknown-page' | 'invalid-id';

export type FilaRoute =
  | { readonly page: 'home' }
  | { readonly page: 'list' | 'create'; readonly resource: AnyResource }
  | {
      readonly page: 'show' | 'edit';
      readonly resource: AnyResource;
      /** Parsed with the resource's id codec (`42` for `intId()`). */
      readonly id: RecordId;
    }
  | {
      readonly page: 'not-found';
      readonly reason: FilaNotFoundReason;
      /** The resource, when the URL named one. */
      readonly resource?: AnyResource;
    };

/** `''`, `'/'` → `''` (panel at the root); `'admin/'` → `'/admin'`. */
export function normalizeBasePath(basePath: string): string {
  const trimmed = basePath.trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

/**
 * Resolves a catch-all `slug` (the segments after `basePath`, URL-decoded as Next passes them).
 * `create` wins over an id (as in Refine), ids are parsed with the resource's codec (a malformed id
 * names no record: not found, like the server's 404), and anything else is not found.
 */
export function resolveFilaRoute(
  slug: readonly string[],
  resources: ReadonlyMap<string, AnyResource>,
): FilaRoute {
  const [name, second, third, ...rest] = slug;
  if (name === undefined) return { page: 'home' };
  const resource = resources.get(name);
  if (!resource) return { page: 'not-found', reason: 'unknown-resource' };
  if (rest.length > 0) return { page: 'not-found', reason: 'unknown-page', resource };
  if (second === undefined) return { page: 'list', resource };
  if (second === 'create' && third === undefined) return { page: 'create', resource };
  if (third !== undefined && third !== 'edit') {
    return { page: 'not-found', reason: 'unknown-page', resource };
  }
  const id = resource.id.parse(second);
  if (!id.ok) return { page: 'not-found', reason: 'invalid-id', resource };
  return { page: third === 'edit' ? 'edit' : 'show', resource, id: id.value };
}

/** A stable string for a route (React `key`, logs). */
export function routeKey(route: FilaRoute): string {
  switch (route.page) {
    case 'home':
      return 'home';
    case 'list':
    case 'create':
      return `${route.page}:${route.resource.name}`;
    case 'show':
    case 'edit':
      return `${route.page}:${route.resource.name}:${String(route.id)}`;
    case 'not-found':
      return `not-found:${route.reason}:${route.resource?.name ?? ''}`;
  }
}

/** URL builders for one panel. Ids are formatted with the resource's codec and URL-encoded. */
export interface FilaUrls {
  readonly home: () => string;
  readonly list: (resource: AnyResource | string) => string;
  readonly create: (resource: AnyResource | string) => string;
  readonly show: (resource: AnyResource | string, id: RecordId) => string;
  readonly edit: (resource: AnyResource | string, id: RecordId) => string;
}

export function createFilaUrls(basePath: string): FilaUrls {
  const base = normalizeBasePath(basePath);
  const name = (resource: AnyResource | string) =>
    encodeURIComponent(typeof resource === 'string' ? resource : resource.name);
  const id = (resource: AnyResource | string, value: RecordId) =>
    encodeURIComponent(typeof resource === 'string' ? String(value) : resource.id.format(value));
  return {
    home: () => base || '/',
    list: (resource) => `${base}/${name(resource)}`,
    create: (resource) => `${base}/${name(resource)}/create`,
    show: (resource, value) => `${base}/${name(resource)}/${id(resource, value)}`,
    edit: (resource, value) => `${base}/${name(resource)}/${id(resource, value)}/edit`,
  };
}
