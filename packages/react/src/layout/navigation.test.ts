import { describe, expect, it } from 'vitest';
import { userInitials } from './initials.ts';
import {
  hasActiveChild,
  isNavItemActive,
  normalizeBadge,
  pathMatches,
  resolveActiveHref,
} from './navigation.ts';
import type { NavGroup } from './types.ts';

const groups: NavGroup[] = [
  { items: [{ label: 'Dashboard', href: '/admin' }] },
  {
    label: 'Shop',
    items: [
      { label: 'Orders', href: '/admin/orders' },
      { label: 'Order items', href: '/admin/orders-items' },
      {
        label: 'Catalog',
        href: '/admin/catalog',
        items: [{ label: 'Products', href: '/admin/catalog/products' }],
      },
    ],
  },
];

describe('pathMatches', () => {
  it.each([
    ['/admin/orders', '/admin/orders', true],
    ['/admin/orders', '/admin/orders/3/edit', true],
    ['/admin/orders', '/admin/orders/', true],
    ['/admin/orders/', '/admin/orders/create', true],
    ['/admin/orders', '/admin/orders?page=2#top', true],
    ['/admin/orders', '/admin/orders-items', false],
    ['/admin/orders', '/admin', false],
    ['/', '/anything', true],
    ['', '/admin', false],
  ])('%s vs %s → %s', (href, path, expected) => {
    expect(pathMatches(href, path)).toBe(expected);
  });
});

describe('resolveActiveHref', () => {
  it('picks the longest matching href, so the dashboard is not active on child pages', () => {
    expect(resolveActiveHref(groups, '/admin')).toBe('/admin');
    expect(resolveActiveHref(groups, '/admin/orders/7')).toBe('/admin/orders');
    expect(resolveActiveHref(groups, '/admin/orders-items')).toBe('/admin/orders-items');
    expect(resolveActiveHref(groups, '/admin/catalog/products/1/edit')).toBe(
      '/admin/catalog/products',
    );
  });

  it('returns undefined without a path or a match', () => {
    expect(resolveActiveHref(groups, undefined)).toBeUndefined();
    expect(resolveActiveHref(groups, '/elsewhere')).toBeUndefined();
  });

  it('lets isActive override the computed state', () => {
    const active = resolveActiveHref(groups, '/admin/orders');
    expect(isNavItemActive({ label: 'x', href: '/admin/orders' }, active)).toBe(true);
    expect(isNavItemActive({ label: 'x', href: '/admin/orders', isActive: false }, active)).toBe(
      false,
    );
    expect(isNavItemActive({ label: 'x', href: '/nope', isActive: true }, active)).toBe(true);
  });

  it('matches an exact item on its own href only', () => {
    const home: NavGroup[] = [
      { items: [{ label: 'Dashboard', href: '/admin', exact: true }] },
      { items: [{ label: 'Orders', href: '/admin/orders' }] },
    ];
    expect(resolveActiveHref(home, '/admin')).toBe('/admin');
    expect(resolveActiveHref(home, '/admin/?tab=1')).toBe('/admin');
    expect(resolveActiveHref(home, '/admin/orders/3')).toBe('/admin/orders');
    expect(resolveActiveHref(home, '/admin/nope')).toBeUndefined();
    expect(resolveActiveHref(home, '/admin/settings')).toBeUndefined();
  });

  it('detects an active child', () => {
    const catalog = groups[1]?.items[2];
    if (!catalog) throw new Error('fixture');
    expect(hasActiveChild(catalog, '/admin/catalog/products')).toBe(true);
    expect(hasActiveChild(catalog, '/admin/orders')).toBe(false);
  });
});

describe('normalizeBadge', () => {
  it('expands the shorthand and derives the accessible label', () => {
    expect(normalizeBadge(12)).toEqual({ content: 12, variant: 'secondary', label: '12' });
    expect(normalizeBadge('new')).toEqual({ content: 'new', variant: 'secondary', label: 'new' });
    expect(normalizeBadge({ content: 3, variant: 'destructive' })).toEqual({
      content: 3,
      variant: 'destructive',
      label: '3',
    });
    expect(normalizeBadge({ content: 3, label: '3 failed jobs' })?.label).toBe('3 failed jobs');
    expect(normalizeBadge(undefined)).toBeUndefined();
    expect(normalizeBadge('')).toBeUndefined();
  });
});

describe('userInitials', () => {
  it.each([
    ['Ada Lovelace', 'AL'],
    ['  grace   brewster murray hopper ', 'GH'],
    ['ada', 'A'],
    ['', '?'],
    ['𝒜da 𝐿ovelace', '𝒜𝐿'],
  ])('%s → %s', (name, expected) => {
    expect(userInitials(name)).toBe(expected);
  });
});
