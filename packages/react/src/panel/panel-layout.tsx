'use client';

import { useGetIdentity, useLogout, useParsed } from '@refinedev/core';
import { LayoutDashboardIcon } from 'lucide-react';
import { useMemo } from 'react';
import { AdminShell } from '../layout/admin-shell.tsx';
import { navigationFromResources } from '../layout/resource-navigation.tsx';
import { type FilaRoute, resolveFilaRoute } from '../routing/routes.ts';
import { defaultBreadcrumbLabels, defaultBreadcrumbs } from './breadcrumbs.ts';
import { useFilaPanel } from './context.ts';
import { defaultIdentityToUser } from './identity.ts';
import type { FilaLayoutProps } from './minimal-layout.tsx';
import { useFilaPageHeaderState } from './page-header.ts';
import { useFilaShellConfig } from './shell-config.ts';

/** The route of a pathname under `basePath`, or `undefined` outside the panel. */
function routeFromPathname(
  pathname: string,
  basePath: string,
  resourcesByName: Parameters<typeof resolveFilaRoute>[1],
): FilaRoute | undefined {
  const path = pathname.split(/[?#]/, 1)[0] ?? '';
  if (path !== basePath && !path.startsWith(`${basePath}/`)) return undefined;
  try {
    const slug = path
      .slice(basePath.length)
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
    return resolveFilaRoute(slug, resourcesByName);
  } catch {
    return undefined; // malformed escape: the page itself shows not found
  }
}

/**
 * The default `FilaPanel` layout: `AdminShell` driven by the panel.
 *
 * - Navigation from the resources (`navigation.group`/`sort`/`icon`/`hidden`) + a home item.
 * - Active item from the current pathname; brand linking to the panel home.
 * - Breadcrumbs and top-bar actions from the visible page (`useFilaPageHeader`). Before any page
 *   registered (server render, hydration) they are derived from the pathname, so the first paint
 *   already has them.
 * - User menu and sign-out from Refine's `authProvider` (`useGetIdentity`/`useLogout`), only when
 *   one is configured.
 * - Sidebar initially collapsed/expanded from `defaultSidebarOpen` (the server-read cookie).
 */
export function PanelLayout({ children }: FilaLayoutProps) {
  const panel = useFilaPanel();
  const config = useFilaShellConfig();
  const { options } = config;
  const pathname = useParsed().pathname ?? '';
  const page = useFilaPageHeaderState();
  const { data: identity } = useGetIdentity<unknown>();
  const { mutate: logout } = useLogout();

  const homeLabel = options.homeLabel ?? 'Dashboard';
  const { navigationGroups, navigation: customizeNavigation } = options;
  const navigation = useMemo(() => {
    const groups = navigationFromResources(panel.resources, {
      href: (resource) => panel.urls.list(resource),
      icons: config.icons,
      ...(navigationGroups ? { groups: navigationGroups } : {}),
      ...(homeLabel === false
        ? {}
        : {
            home: {
              label: homeLabel,
              href: panel.urls.home(),
              icon: <LayoutDashboardIcon aria-hidden />,
            },
          }),
    });
    return customizeNavigation ? customizeNavigation(groups) : groups;
  }, [panel.resources, panel.urls, config.icons, navigationGroups, homeLabel, customizeNavigation]);

  const breadcrumbLabels = options.breadcrumbLabels;
  const breadcrumbs = useMemo(() => {
    if (page?.header.breadcrumbs) return page.header.breadcrumbs;
    const route = page
      ? page.route
      : routeFromPathname(pathname, panel.basePath, panel.resourcesByName);
    if (!route) return [];
    return defaultBreadcrumbs(route, panel.urls, page?.header.recordTitle, {
      ...defaultBreadcrumbLabels,
      ...breadcrumbLabels,
    });
  }, [page, pathname, panel, breadcrumbLabels]);

  const toUser = options.identityToUser ?? defaultIdentityToUser;
  const user = config.hasAuthProvider && identity ? toUser(identity) : undefined;
  const pageActions = page?.header.actions;
  const headerActions =
    pageActions || options.headerActions ? (
      <>
        {pageActions}
        {options.headerActions}
      </>
    ) : undefined;

  return (
    <AdminShell
      brand={{ ...config.brand, href: panel.urls.home() }}
      navigation={navigation}
      currentPath={pathname}
      breadcrumbs={breadcrumbs}
      headerActions={headerActions}
      user={user}
      userMenuItems={options.userMenuItems}
      onSignOut={config.hasAuthProvider ? () => logout() : undefined}
      themeToggle={options.themeToggle}
      sidebarFooter={options.sidebarFooter}
      sidebarCollapsible={options.sidebarCollapsible}
      defaultSidebarOpen={config.defaultSidebarOpen}
      linkComponent={config.linkComponent}
      labels={options.labels}
      contentClassName={options.contentClassName}
    >
      {children}
    </AdminShell>
  );
}
