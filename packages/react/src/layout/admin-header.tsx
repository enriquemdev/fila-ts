'use client';

import { cn } from 'cn';
import type * as React from 'react';
import { ThemeToggle, type ThemeToggleProps } from '../theme/theme-toggle.tsx';
import { Separator } from '../ui/separator.tsx';
import { SidebarTrigger } from '../ui/sidebar.tsx';
import { AdminBreadcrumbs } from './admin-breadcrumbs.tsx';
import { useShellContext } from './shell-context.ts';
import type { BreadcrumbEntry, ShellUser, UserMenuItem } from './types.ts';
import { UserMenu } from './user-menu.tsx';

export interface AdminHeaderProps {
  breadcrumbs?: readonly BreadcrumbEntry[];
  /** Optional global search control rendered in the top bar before page actions (WP2.6). */
  search?: React.ReactNode;
  /** Slot on the right, before the theme toggle and the user menu (page actions, notifications…). */
  actions?: React.ReactNode;
  user?: ShellUser;
  userMenuItems?: readonly UserMenuItem[];
  onSignOut?: () => void;
  /** `false` hides it; an object configures it (e.g. `{ mode: 'menu' }`). Default: a light/dark toggle. */
  themeToggle?: boolean | ThemeToggleProps;
  className?: string;
}

/** Sticky top bar: sidebar trigger, breadcrumbs, global search, actions slot, theme toggle and user menu. */
export function AdminHeader({
  breadcrumbs = [],
  search,
  actions,
  user,
  userMenuItems,
  onSignOut,
  themeToggle = true,
  className,
}: AdminHeaderProps) {
  const { labels } = useShellContext();

  return (
    <header
      className={cn(
        'sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b bg-fila-background/95 px-3 backdrop-blur supports-backdrop-filter:bg-fila-background/80 md:px-4',
        className,
      )}
    >
      <SidebarTrigger className="-ml-1" aria-label={labels.toggleSidebar} />
      {breadcrumbs.length > 0 && (
        <>
          <Separator
            orientation="vertical"
            className="mr-1 data-vertical:h-4 data-vertical:self-center"
          />
          <AdminBreadcrumbs items={breadcrumbs} />
        </>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {search}
        {actions}
        {themeToggle !== false && (
          <ThemeToggle {...(typeof themeToggle === 'object' ? themeToggle : {})} />
        )}
        {user && <UserMenu user={user} items={userMenuItems} onSignOut={onSignOut} />}
      </div>
    </header>
  );
}
