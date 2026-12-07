'use client';

import { useGetIdentity, useLogout, useParsed } from '@refinedev/core';
import { LayoutDashboardIcon } from 'lucide-react';
import { useMemo } from 'react';
import { AdminShell } from '../layout/admin-shell.tsx';
import { navigationFromResources } from '../layout/resource-navigation.tsx';
import { GlobalSearch } from '../search/global-search.tsx';
import { useAbilities } from './abilities.tsx';
import { defaultBreadcrumbLabels, defaultBreadcrumbs } from './breadcrumbs.ts';
import { useFilaPanel } from './context.ts';
import { defaultIdentityToUser } from './identity.ts';
import type { FilaLayoutProps } from './minimal-layout.tsx';
import { useFilaPageHeaderState } from './page-header.ts';
import { FilaPageHeaderActionsSlot } from './page-header-actions.tsx';
import { routeFromPathname } from './route-from-pathname.ts';
import { useFilaShellConfig } from './shell-config.ts';

/**
 * The default `FilaPanel` layout: `AdminShell` driven by the panel.
 *
 * - Navigation from the resources (`navigation.group`/`sort`/`icon`/`hidden`) + a home item,
 *   without the resources the user may not list (`viewAny: false` in `GET /_me`, WP2.1).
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
  const abilities = useAbilities();
  const navigation = useMemo(() => {
    const listable = panel.resources.filter((resource) =>
      abilities.allows(resource.name, 'viewAny'),
    );
    const groups = navigationFromResources(listable, {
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
  }, [
    panel.resources,
    abilities,
    panel.urls,
    config.icons,
    navigationGroups,
    homeLabel,
    customizeNavigation,
  ]);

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
  const headerActions = (
    <>
      <FilaPageHeaderActionsSlot />
      {options.headerActions}
    </>
  );

  return (
    <AdminShell
      brand={{ ...config.brand, href: panel.urls.home() }}
      navigation={navigation}
      currentPath={pathname}
      breadcrumbs={breadcrumbs}
      headerSearch={<GlobalSearch />}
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
