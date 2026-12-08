'use client';

import { cn } from 'cn';
import type * as React from 'react';
import { useCallback } from 'react';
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

  // WP2.11: the sticky bar's measured height (`--fila-header-height`, on the bar's parent) lets
  // sticky content below it (the bulk actions bar) clear it when it wraps to two rows.
  const measure = useCallback((header: HTMLElement | null) => {
    const parent = header?.parentElement;
    if (!header || !parent || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      parent.style.setProperty('--fila-header-height', `${header.offsetHeight}px`);
    });
    observer.observe(header);
    return () => {
      observer.disconnect();
      parent.style.removeProperty('--fila-header-height');
    };
  }, []);

  return (
    <header
      ref={measure}
      data-slot="admin-header"
      className={cn(
        // WP2.11: clear of the notch/status bar and the landscape side insets (`viewport-fit=cover`).
        // Below md the page actions wrap to a second row (scrolling sideways if they still overflow).
        'sticky top-0 z-10 flex min-h-[calc(3.5rem+env(safe-area-inset-top))] shrink-0 flex-wrap items-center gap-x-2 border-b bg-fila-background/95 pt-[env(safe-area-inset-top)] pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))] backdrop-blur supports-backdrop-filter:bg-fila-background/80 md:flex-nowrap md:pr-[max(1rem,env(safe-area-inset-right))] md:pl-[max(1rem,env(safe-area-inset-left))]',
        className,
      )}
    >
      <SidebarTrigger className="-ml-1" aria-label={labels.toggleSidebar} />
      <div className="flex h-14 min-w-0 flex-1 items-center gap-2">
        {breadcrumbs.length > 0 && (
          <>
            <Separator
              orientation="vertical"
              className="mr-1 data-vertical:h-4 data-vertical:self-center"
            />
            <AdminBreadcrumbs items={breadcrumbs} />
          </>
        )}
      </div>
      {search}
      {actions && (
        <div
          data-slot="admin-header-actions"
          className="flex items-center gap-1 not-has-[a[href],button,input,select,[role]]:hidden max-md:order-last max-md:-mx-1 max-md:basis-full max-md:overflow-x-auto max-md:px-1 max-md:pb-2"
        >
          {actions}
        </div>
      )}
      {themeToggle !== false && (
        <ThemeToggle {...(typeof themeToggle === 'object' ? themeToggle : {})} />
      )}
      {user && <UserMenu user={user} items={userMenuItems} onSignOut={onSignOut} />}
    </header>
  );
}
