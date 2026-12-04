import type * as React from 'react';

/** Visual variants shared with `<Badge>`. */
export type NavBadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

/** A navigation badge (Filament's `getNavigationBadge()` + color + tooltip). */
export interface NavBadge {
  content: React.ReactNode;
  variant?: NavBadgeVariant;
  /** Accessible text, e.g. "12 pending orders". Defaults to `content` when it is a string/number. */
  label?: string;
}

export interface NavItem {
  /** Stable key. Defaults to `href`. */
  key?: string;
  label: string;
  href: string;
  /** Any node (usually a lucide icon). Sized by the sidebar (`size-4`). */
  icon?: React.ReactNode;
  /** Shorthand: a string or number renders as a `secondary` badge. */
  badge?: NavBadge | string | number;
  /**
   * Forces the active state. When omitted, the shell marks as active the item whose `href` is the
   * longest prefix of `currentPath` (so `/admin` is not active on `/admin/orders`).
   */
  isActive?: boolean;
  /**
   * Active only on its own `href` (query, hash and a trailing slash ignored), never on a page below
   * it. For a home item: `/admin` is then not active on `/admin/settings` or a 404 under `/admin`.
   */
  exact?: boolean;
  /** One level of child items (shown as a collapsible sub-menu, or a dropdown when collapsed). */
  items?: NavItem[];
}

export interface NavGroup {
  /** Stable key. Defaults to `label` (or the index for an unlabeled group). */
  key?: string;
  /** Group heading. Unlabeled groups render their items without a heading. */
  label?: string;
  /** Labeled groups can be collapsed (Filament default). Default `true` when labeled. */
  collapsible?: boolean;
  /** Initial state of a collapsible group. Default `true`. */
  defaultOpen?: boolean;
  items: NavItem[];
}

export interface ShellBrand {
  name: React.ReactNode;
  /** Second line under the name (tenant, environment…). */
  description?: React.ReactNode;
  /** Square logo/icon; a generic one is used when omitted. */
  logo?: React.ReactNode;
  /** Where the brand links to (the panel home). */
  href?: string;
}

export interface BreadcrumbEntry {
  label: React.ReactNode;
  /** Omit for the current page (always the last entry). */
  href?: string;
}

export interface ShellUser {
  name: string;
  email?: string;
  avatarUrl?: string;
}

export interface UserMenuItem {
  key?: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  /** Renders the item as a link (through the shell's link component). */
  href?: string;
  onSelect?: () => void;
  variant?: 'default' | 'destructive';
}

/** Props the shell passes to its link component. */
export type ShellLinkProps = React.AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  ref?: React.Ref<HTMLAnchorElement>;
};

/**
 * Component used for every internal link of the shell. Defaults to a plain `<a>`; pass Next's
 * `Link` (or any router link that forwards `ref` and anchor props) for client-side navigation.
 */
export type ShellLinkComponent = 'a' | React.ComponentType<ShellLinkProps>;

/** Overridable UI strings (i18n). */
export interface AdminShellLabels {
  toggleSidebar: string;
  skipToContent: string;
  navigation: string;
  breadcrumb: string;
  userMenu: string;
  signOut: string;
}

export const defaultShellLabels: AdminShellLabels = {
  toggleSidebar: 'Toggle sidebar',
  skipToContent: 'Skip to content',
  navigation: 'Main navigation',
  breadcrumb: 'Breadcrumb',
  userMenu: 'Open user menu',
  signOut: 'Sign out',
};
