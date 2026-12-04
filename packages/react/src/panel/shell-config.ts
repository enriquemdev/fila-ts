'use client';

import { createContext, type ReactNode, useContext } from 'react';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import type {
  AdminShellLabels,
  NavGroup,
  ShellBrand,
  ShellLinkComponent,
  ShellUser,
  UserMenuItem,
} from '../layout/types.ts';
import type { ThemeToggleProps } from '../theme/theme-toggle.tsx';
import type { FilaBreadcrumbLabels } from './breadcrumbs.ts';

/** The panel brand. Its link is always the panel home. */
export type FilaPanelBrand = string | Omit<ShellBrand, 'href'>;

/** Options of the default panel layout (`PanelLayout`) besides brand, icons and links. */
export interface FilaShellOptions {
  /** `false` hides it; an object configures it (e.g. `{ mode: 'menu' }`). Default: a toggle. */
  readonly themeToggle?: boolean | ThemeToggleProps;
  /** Global top-bar content (search, notifications…), after the page's own header actions. */
  readonly headerActions?: ReactNode;
  /** Extra user-menu entries (profile, settings…). The menu only exists with an `authProvider`. */
  readonly userMenuItems?: readonly UserMenuItem[];
  readonly sidebarFooter?: ReactNode;
  /** `icon` (default) collapses to an icon rail; `offcanvas` hides it completely. */
  readonly sidebarCollapsible?: 'icon' | 'offcanvas';
  /** Order of the navigation groups (`navigation.group` names); unlisted ones follow. */
  readonly navigationGroups?: readonly string[];
  /** Label of the home item in the navigation; `false` leaves it out. Default `'Dashboard'`. */
  readonly homeLabel?: string | false;
  /** Last word on the navigation: add, reorder or badge items. Receives the generated groups. */
  readonly navigation?: (groups: NavGroup[]) => NavGroup[];
  /**
   * Refine identity (`authProvider.getIdentity()`) → user menu. Default: `name` (or `fullName`,
   * `email`, `id`), `email`, `avatarUrl` (or `avatar`). `undefined` hides the menu.
   */
  readonly identityToUser?: (identity: unknown) => ShellUser | undefined;
  /** Shell strings (i18n). */
  readonly labels?: Partial<AdminShellLabels>;
  /** Words of the default breadcrumbs (i18n). */
  readonly breadcrumbLabels?: Partial<FilaBreadcrumbLabels>;
  /** Extra classes for the content area (`<main>`). */
  readonly contentClassName?: string;
}

/** What `FilaPanel` hands to its layout (`useFilaShellConfig`). */
export interface FilaShellConfig {
  readonly brand: Omit<ShellBrand, 'href'>;
  readonly icons: FilaIconRegistry;
  readonly linkComponent: ShellLinkComponent;
  /** Initial desktop sidebar state (prop, else the server-read cookie); `undefined` = open. */
  readonly defaultSidebarOpen: boolean | undefined;
  /** Whether `FilaPanel` got an `authProvider` (the user menu only exists then). */
  readonly hasAuthProvider: boolean;
  readonly options: FilaShellOptions;
}

export const FilaShellConfigContext = createContext<FilaShellConfig | null>(null);

/** The layout configuration of the panel. Throws outside `<FilaPanel>`. */
export function useFilaShellConfig(): FilaShellConfig {
  const config = useContext(FilaShellConfigContext);
  if (!config) throw new Error('useFilaShellConfig() must be used inside <FilaPanel>');
  return config;
}
