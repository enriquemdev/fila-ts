/**
 * Resources → sidebar navigation (WP1.4 review I3): Filament's navigation groups, sort and icons,
 * read from each resource's `navigation` metadata (`@fila-ts/core`).
 */
import type { AnyResource } from '@fila-ts/core';
import type { ReactNode } from 'react';
import {
  defaultNavigationIcons,
  type FilaIconRegistry,
  resolveNavigationIcon,
} from './icon-registry.tsx';
import type { NavGroup, NavItem } from './types.ts';

export interface NavigationFromResourcesOptions {
  /** URL of a resource's list page (e.g. the panel's `urls.list`). */
  href: (resource: AnyResource) => string;
  /** Icon registry for `navigation.icon`. Default: `defaultNavigationIcons`. */
  icons?: FilaIconRegistry;
  /**
   * Order of the labeled groups. Groups listed here come first, in this order; the rest follow in
   * order of appearance (by their first item). Ungrouped resources always come first, unlabeled.
   */
  groups?: readonly string[];
  /** Item label. Default: the resource's plural label. */
  label?: (resource: AnyResource) => string;
  /**
   * A first, unlabeled item for the panel home (Filament's "Dashboard"); it shares the unlabeled
   * group with the ungrouped resources. It is `exact`: active on the home page only, never on a
   * page under it that no item matches (a 404, a hidden resource, a custom route). Omit for none.
   */
  home?: { label: string; href: string; icon?: ReactNode };
}

/** Sort: `navigation.sort` ascending, resources without one after those with one, then by label. */
function compareItems(
  a: { sort: number | undefined; label: string },
  b: { sort: number | undefined; label: string },
): number {
  if (a.sort !== b.sort) {
    if (a.sort === undefined) return 1;
    if (b.sort === undefined) return -1;
    return a.sort - b.sort;
  }
  return a.label.localeCompare(b.label);
}

/**
 * Builds the sidebar's `NavGroup[]` from resources: hidden ones (`navigation.hidden`) are left out,
 * items are sorted by `navigation.sort` then label, grouped by `navigation.group`, and get the icon
 * of their `navigation.icon` key (a generic icon when it is missing or unknown; unknown keys warn
 * once in development).
 */
export function navigationFromResources(
  resources: readonly AnyResource[],
  options: NavigationFromResourcesOptions,
): NavGroup[] {
  const icons = options.icons ?? defaultNavigationIcons;
  const labelOf = options.label ?? ((resource: AnyResource) => resource.pluralLabel);

  const entries = resources
    .filter((resource) => resource.navigation.hidden !== true)
    .map((resource) => ({
      resource,
      label: labelOf(resource),
      sort: resource.navigation.sort,
      group: resource.navigation.group,
    }))
    .sort(compareItems);

  const ungrouped: NavItem[] = [];
  const grouped = new Map<string, NavItem[]>();
  for (const { resource, label, group } of entries) {
    const item: NavItem = {
      key: resource.name,
      label,
      href: options.href(resource),
      icon: resolveNavigationIcon(resource.navigation.icon, icons, resource.name),
    };
    if (group === undefined || group === '') {
      ungrouped.push(item);
    } else {
      const items = grouped.get(group);
      if (items) items.push(item);
      else grouped.set(group, [item]);
    }
  }

  const first: NavItem[] = [];
  if (options.home) {
    const { label, href, icon } = options.home;
    first.push({ key: '$home', label, href, exact: true, ...(icon === undefined ? {} : { icon }) });
  }
  first.push(...ungrouped);

  const order = options.groups ?? [];
  const labeled = [...grouped.keys()].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia === -1 && ib === -1) return 0; // stable: order of appearance
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  return [
    ...(first.length > 0 ? [{ key: '$main', items: first }] : []),
    ...labeled.map((label) => ({ key: label, label, items: grouped.get(label) ?? [] })),
  ];
}
