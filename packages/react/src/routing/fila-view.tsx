'use client';

import { type ReactNode, useMemo } from 'react';
import { useAbilities } from '../panel/abilities.tsx';
import { FilaRouteContext, useFilaPanel } from '../panel/context.ts';
import { FilaPageScope } from '../panel/page-scope.tsx';
import { FilaForbidden, useRouteAccess } from './route-access.tsx';
import { resolveFilaRoute, routeKey } from './routes.ts';

export interface FilaViewProps {
  /** The catch-all segments after the panel's `basePath` (`[]` for the panel home). */
  slug: readonly string[];
}

/**
 * Renders the view of one panel URL. The route comes from `slug` (this page instance's own params),
 * so hidden instances that Next keeps mounted keep rendering their own page. Provides
 * `useFilaRoute()` to the view.
 *
 * Pages the user may not open (`useRouteAccess`: list without `viewAny`, create without `create`,
 * edit of a record whose `$abilities.update` is `false`) render `FilaForbidden` instead (WP2.1).
 */
export function FilaView({ slug }: FilaViewProps) {
  const panel = useFilaPanel();
  const path = slug.join('/');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `path` is the stable identity of `slug`.
  const route = useMemo(
    () => resolveFilaRoute(slug, panel.resourcesByName),
    [path, panel.resourcesByName],
  );
  const { views, resourceViews } = panel;
  const abilities = useAbilities();
  const access = useRouteAccess(route);
  // The home lists the resources the user may list (as the navigation).
  const homeResources = useMemo(
    () => panel.resources.filter((resource) => abilities.allows(resource.name, 'viewAny')),
    [panel.resources, abilities],
  );

  let content: ReactNode;
  switch (route.page) {
    case 'home':
      content = <views.home resources={homeResources} />;
      break;
    case 'list':
    case 'create': {
      const View = resourceViews[route.resource.name]?.[route.page] ?? views[route.page];
      content = <View resource={route.resource} />;
      break;
    }
    case 'show':
    case 'edit': {
      const View = resourceViews[route.resource.name]?.[route.page] ?? views[route.page];
      content = <View resource={route.resource} id={route.id} />;
      break;
    }
    case 'not-found':
      content = <views.notFound reason={route.reason} resource={route.resource} />;
      break;
  }
  if (access === 'forbidden') content = <FilaForbidden route={route} />;

  return (
    // Keyed by route: a new route never reuses the previous view's state.
    <FilaRouteContext.Provider key={routeKey(route)} value={route}>
      {/* Registers this page's header (breadcrumbs, actions) while it is the visible one. */}
      <FilaPageScope route={route}>{content}</FilaPageScope>
    </FilaRouteContext.Provider>
  );
}
