import type { AnyResource } from '@fila-ts/core';
import { type FilaRoute, resolveFilaRoute } from '../routing/routes.ts';

/**
 * The panel route of a pathname, for the layout's breadcrumbs before any page registered (server
 * render, first hydration render) and on custom routes that publish nothing.
 *
 * `undefined` when the pathname is outside `basePath`, has a malformed escape, or names no panel
 * page: the pathname alone cannot tell a catch-all 404 from a custom route under `basePath`
 * (`app/admin/settings/page.tsx`), so it never claims "Not found". A real 404 is a `FilaView`,
 * which registers its own route (and its "Not found" breadcrumb) before the first paint.
 *
 * `basePath` is normalized (`normalizeBasePath`): `''` for a panel at the root.
 */
export function routeFromPathname(
  pathname: string,
  basePath: string,
  resourcesByName: ReadonlyMap<string, AnyResource>,
): FilaRoute | undefined {
  const path = pathname.split(/[?#]/, 1)[0] ?? '';
  if (!path.startsWith('/')) return undefined;
  if (path !== basePath && !path.startsWith(`${basePath}/`)) return undefined;
  let slug: string[];
  try {
    slug = path
      .slice(basePath.length)
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return undefined; // malformed escape: the page itself shows not found
  }
  const route = resolveFilaRoute(slug, resourcesByName);
  return route.page === 'not-found' ? undefined : route;
}
