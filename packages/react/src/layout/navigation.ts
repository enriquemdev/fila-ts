import type { NavBadge, NavGroup, NavItem } from './types.ts';

function stripPath(path: string): string {
  const clean = path.split(/[?#]/, 1)[0] ?? '';
  return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean;
}

/** `true` when `path` is `href` or below it (`/admin/orders` matches `/admin/orders/3/edit`). */
export function pathMatches(href: string, path: string): boolean {
  const base = stripPath(href);
  const current = stripPath(path);
  if (base === '' || current === '') return false;
  if (current === base) return true;
  return current.startsWith(base === '/' ? '/' : `${base}/`);
}

function* walk(items: readonly NavItem[]): Generator<NavItem> {
  for (const item of items) {
    yield item;
    if (item.items) yield* walk(item.items);
  }
}

/** Whether one item matches `path`: its own `href` for an `exact` item, else `pathMatches`. */
function itemMatches(item: NavItem, path: string): boolean {
  if (!item.exact) return pathMatches(item.href, path);
  const base = stripPath(item.href);
  return base !== '' && base === stripPath(path);
}

/**
 * The `href` of the navigation item that best matches `currentPath`: the longest `href` that is the
 * path itself or one of its ancestors (only the path itself for `exact` items). `undefined` when
 * nothing matches.
 */
export function resolveActiveHref(
  groups: readonly NavGroup[],
  currentPath: string | undefined,
): string | undefined {
  if (!currentPath) return undefined;
  let best: string | undefined;
  for (const group of groups) {
    for (const item of walk(group.items)) {
      if (!itemMatches(item, currentPath)) continue;
      if (best === undefined || stripPath(item.href).length > stripPath(best).length) {
        best = item.href;
      }
    }
  }
  return best;
}

/** Active state of one item: its explicit `isActive`, else whether it is the resolved best match. */
export function isNavItemActive(item: NavItem, activeHref: string | undefined): boolean {
  if (item.isActive !== undefined) return item.isActive;
  return activeHref !== undefined && item.href === activeHref;
}

/** An item whose children contain the active one (keeps its sub-menu open). */
export function hasActiveChild(item: NavItem, activeHref: string | undefined): boolean {
  return (item.items ?? []).some(
    (child) => isNavItemActive(child, activeHref) || hasActiveChild(child, activeHref),
  );
}

/** Normalizes the `badge` shorthand. */
export function normalizeBadge(badge: NavItem['badge']): NavBadge | undefined {
  if (badge === undefined || badge === null || badge === '') return undefined;
  if (typeof badge === 'string' || typeof badge === 'number') {
    return { content: badge, variant: 'secondary', label: String(badge) };
  }
  const label =
    badge.label ??
    (typeof badge.content === 'string' || typeof badge.content === 'number'
      ? String(badge.content)
      : undefined);
  return { ...badge, label };
}

export function navItemKey(item: NavItem): string {
  return item.key ?? item.href;
}

export function navGroupKey(group: NavGroup, index: number): string {
  return group.key ?? group.label ?? `group-${index}`;
}
