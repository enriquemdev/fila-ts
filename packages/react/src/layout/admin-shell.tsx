'use client';

import { cn } from 'cn';
import * as React from 'react';
import type { ThemeToggleProps } from '../theme/theme-toggle.tsx';
import { SidebarInset, SidebarProvider } from '../ui/sidebar.tsx';
import { TooltipProvider } from '../ui/tooltip.tsx';
import { AdminHeader } from './admin-header.tsx';
import { AdminSidebar } from './admin-sidebar.tsx';
import { ShellContext } from './shell-context.ts';
import {
  type AdminShellLabels,
  type BreadcrumbEntry,
  defaultShellLabels,
  type NavGroup,
  type ShellBrand,
  type ShellLinkComponent,
  type ShellUser,
  type UserMenuItem,
} from './types.ts';

export interface AdminShellProps {
  brand: ShellBrand;
  navigation: readonly NavGroup[];
  /** Current pathname, to highlight the active navigation item (e.g. `usePathname()`). */
  currentPath?: string;
  breadcrumbs?: readonly BreadcrumbEntry[];
  /** Optional global search control rendered in the top bar before `headerActions` (WP2.6). */
  headerSearch?: React.ReactNode;
  /** Header slot, right-aligned before the theme toggle and user menu. */
  headerActions?: React.ReactNode;
  /** Shows the user menu when set. */
  user?: ShellUser;
  userMenuItems?: readonly UserMenuItem[];
  onSignOut?: () => void;
  /** `false` hides it; an object configures it (e.g. `{ mode: 'menu' }`). */
  themeToggle?: boolean | ThemeToggleProps;
  sidebarFooter?: React.ReactNode;
  sidebarCollapsible?: 'icon' | 'offcanvas';
  /**
   * Initial desktop sidebar state (uncontrolled). The state is also written to the
   * `fila_sidebar_state` cookie, so a server layout can read it and pass it here.
   */
  defaultSidebarOpen?: boolean;
  sidebarOpen?: boolean;
  onSidebarOpenChange?: (open: boolean) => void;
  /** Link used for navigation, breadcrumbs, brand and user menu links (e.g. `next/link`). */
  linkComponent?: ShellLinkComponent;
  labels?: Partial<AdminShellLabels>;
  /** Extra classes for the content area (`<main>`). */
  contentClassName?: string;
  children?: React.ReactNode;
}

/**
 * Presentational admin layout: collapsible sidebar (sheet on mobile) + sticky header + content.
 * It knows nothing about Refine or the router: the panel passes navigation, breadcrumbs, the user,
 * the current path and a link component as props.
 */
export function AdminShell({
  brand,
  navigation,
  currentPath,
  breadcrumbs,
  headerSearch,
  headerActions,
  user,
  userMenuItems,
  onSignOut,
  themeToggle,
  sidebarFooter,
  sidebarCollapsible,
  defaultSidebarOpen,
  sidebarOpen,
  onSidebarOpenChange,
  linkComponent = 'a',
  labels,
  contentClassName,
  children,
}: AdminShellProps) {
  const mainId = `${React.useId()}-main`;
  const context = React.useMemo(
    () => ({ link: linkComponent, labels: { ...defaultShellLabels, ...labels } }),
    [linkComponent, labels],
  );

  return (
    <ShellContext.Provider value={context}>
      <TooltipProvider>
        <SidebarProvider
          defaultOpen={defaultSidebarOpen}
          open={sidebarOpen}
          onOpenChange={onSidebarOpenChange}
        >
          <a
            data-slot="skip-link"
            href={`#${mainId}`}
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-fila-md focus:bg-fila-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-md focus:ring-3 focus:ring-fila-ring/50"
          >
            {context.labels.skipToContent}
          </a>
          <AdminSidebar
            brand={brand}
            navigation={navigation}
            currentPath={currentPath}
            footer={sidebarFooter}
            collapsible={sidebarCollapsible}
          />
          <SidebarInset render={<div />} className="min-w-0">
            <AdminHeader
              breadcrumbs={breadcrumbs}
              search={headerSearch}
              actions={headerActions}
              user={user}
              userMenuItems={userMenuItems}
              onSignOut={onSignOut}
              themeToggle={themeToggle}
            />
            <main
              id={mainId}
              tabIndex={-1}
              className={cn(
                // WP2.11: side and bottom safe-area insets (landscape notch, home indicator).
                'flex min-w-0 flex-1 flex-col gap-6 p-4 pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] outline-none md:p-6 md:pr-[max(1.5rem,env(safe-area-inset-right))] md:pb-[max(1.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] md:pl-[max(1.5rem,env(safe-area-inset-left))] lg:pl-6',
                contentClassName,
              )}
            >
              {children}
            </main>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
    </ShellContext.Provider>
  );
}
