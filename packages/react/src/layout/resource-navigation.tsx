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
   * order of their first sorted item. Ungrouped resources always come first, unlabeled.
   */
  groups?: readonly string[];
  /** Item label. Default: the resource's plural label. */
  label?: (resource: AnyResource) => string;
  /**
   * Locale used to sort items with equal or missing `navigation.sort` (`String.prototype.localeCompare`).
   * Fixed to `'en'` by default so server and browser produce the same order (no hydration mismatch).
   */
  locale?: string;
  /**
   * A first, unlabeled item for the panel home (Filament's "Dashboard"); it shares the unlabeled
   * group with the ungrouped resources. It is `exact`: active on the home page only, never on a
   * page under it that no item matches (a 404, a hidden resource, a custom route). Omit for none.
   */
  home?: { label: string; href: string; icon?: ReactNode };
}

/** Sort: finite `navigation.sort` ascending, unsorted after sorted, then deterministic label/name. */
function compareItems(
  a: { sort: number | undefined; label: string; resource: AnyResource },
  b: { sort: number | undefined; label: string; resource: AnyResource },
  locale: string,
): number {
  if (a.sort !== b.sort) {
    if (a.sort === undefined) return 1;
    if (b.sort === undefined) return -1;
    return a.sort - b.sort;
  }
  const byLabelBase = a.label.localeCompare(b.label, locale, { sensitivity: 'base' });
  if (byLabelBase !== 0) return byLabelBase;
  const byLabelExact = a.label.localeCompare(b.label, locale);
  if (byLabelExact !== 0) return byLabelExact;
  if (a.resource.name < b.resource.name) return -1;
  if (a.resource.name > b.resource.name) return 1;
  return 0;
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
  const locale = options.locale ?? 'en';

  const entries = resources
    .filter((resource) => resource.navigation.hidden !== true)
    .map((resource) => {
      const rawSort = resource.navigation.sort;
      const rawGroup = resource.navigation.group?.trim();
      return {
        resource,
        label: labelOf(resource),
        sort: typeof rawSort === 'number' && Number.isFinite(rawSort) ? rawSort : undefined,
        group: rawGroup === '' ? undefined : rawGroup,
      };
    })
    .sort((a, b) => compareItems(a, b, locale));

  const ungrouped: NavItem[] = [];
  const grouped = new Map<string, NavItem[]>();
  for (const { resource, label, group } of entries) {
    const item: NavItem = {
      key: resource.name,
      label,
      href: options.href(resource),
      icon: resolveNavigationIcon(resource.navigation.icon, icons, resource.name),
    };
    if (group === undefined) {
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
    if (ia === -1 && ib === -1) return 0; // stable: order of first sorted item
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  return [
    ...(first.length > 0 ? [{ key: '$main', items: first }] : []),
    ...labeled.map((label) => ({
      key: `$group:${label}`,
      label,
      items: grouped.get(label) ?? [],
    })),
  ];
}
