import { type AnyResource, defineResource } from '@fila-ts/core';
import { LayoutListIcon, PackageIcon, ShoppingCartIcon, UsersIcon } from 'lucide-react';
import { isValidElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  defaultNavigationIcons,
  fallbackNavigationIcon,
  resetIconWarnings,
  resolveNavigationIcon,
} from './icon-registry.tsx';
import { navigationFromResources } from './resource-navigation.tsx';
import type { NavGroup } from './types.ts';

function resource(name: string, navigation: AnyResource['navigation'], pluralLabel?: string) {
  return defineResource(name, {
    model: name,
    ...(pluralLabel ? { pluralLabel } : {}),
    schema: z.object({ id: z.number().int(), name: z.string() }),
    input: z.object({ name: z.string() }),
    table: { columns: [{ type: 'text', field: 'name' }] },
    form: { fields: [{ type: 'text', name: 'name' }] },
    navigation,
  });
}

const href = (r: AnyResource) => `/admin/${r.name}`;

/** Group label → item labels, to compare structure at a glance. */
function shape(groups: readonly NavGroup[]) {
  return groups.map((group) => [group.label ?? null, group.items.map((item) => item.label)]);
}

function iconType(icon: ReactNode) {
  return isValidElement(icon) ? icon.type : undefined;
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetIconWarnings();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('navigationFromResources', () => {
  const customers = resource('customers', { group: 'Shop', sort: 1, icon: 'users' });
  const orders = resource('orders', { group: 'Shop', sort: 3, icon: 'shopping-cart' });
  const products = resource('products', { group: 'Shop', sort: 2, icon: 'package' });
  const users = resource('users', { group: 'Settings', icon: 'user' });
  const roles = resource('roles', { group: 'Settings', sort: 1 });
  const tokens = resource('tokens', { group: 'Settings', hidden: true });
  const pages = resource('pages', { sort: 5 });
  const media = resource('media', {}, 'Media library');

  it('groups by navigation.group, sorts by sort then label, leaves hidden ones out', () => {
    const groups = navigationFromResources(
      [users, orders, tokens, media, customers, roles, pages, products],
      { href },
    );
    expect(shape(groups)).toEqual([
      // Ungrouped first, unlabeled: sorted ones before unsorted ones.
      [null, ['Pages', 'Media library']],
      // Labeled groups in order of appearance after sorting (Customers, sort 1, before Roles).
      ['Shop', ['Customers', 'Products', 'Orders']],
      ['Settings', ['Roles', 'Users']],
    ]);
    expect(groups[1]?.items.map((item) => [item.key, item.href])).toEqual([
      ['customers', '/admin/customers'],
      ['products', '/admin/products'],
      ['orders', '/admin/orders'],
    ]);
  });

  it('orders groups by `groups`, puts the home item first and accepts a label function', () => {
    const groups = navigationFromResources([customers, users, pages], {
      href,
      groups: ['Shop', 'Settings'],
      home: { label: 'Dashboard', href: '/admin' },
      label: (r) => r.name.toUpperCase(),
    });
    expect(shape(groups)).toEqual([
      [null, ['Dashboard', 'PAGES']],
      ['Shop', ['CUSTOMERS']],
      ['Settings', ['USERS']],
    ]);
    expect(groups[0]?.items[0]).toMatchObject({ key: '$home', href: '/admin', exact: true });
  });

  it('resolves icon keys with the registry, and falls back to a generic icon', () => {
    const unknown = resource('things', { icon: 'no-such-icon' });
    const [main, shop] = navigationFromResources([customers, orders, products, unknown, media], {
      href,
    });
    expect(shop?.items.map((item) => iconType(item.icon))).toEqual([
      UsersIcon,
      PackageIcon,
      ShoppingCartIcon,
    ]);
    // Unknown key and no key: the generic icon (so the icon rail never has a blank item).
    expect(main?.items.map((item) => iconType(item.icon))).toEqual([
      LayoutListIcon,
      LayoutListIcon,
    ]);
    expect(fallbackNavigationIcon).toBe(LayoutListIcon);
  });

  it('warns once per unknown key in development, never for a missing key', () => {
    const a = resource('a', { icon: 'nope' });
    const b = resource('b', { icon: 'nope' });
    const c = resource('c', {});
    navigationFromResources([a, b, c], { href });
    navigationFromResources([a], { href });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/Unknown navigation icon "nope" \(resource "a"\)/);
  });

  it('does not warn in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      navigationFromResources([resource('a', { icon: 'nope' })], { href });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('sorts deterministically across locales and ignores non-finite sort values (I3)', () => {
    const zeta = resource('zeta', { sort: 2 }, 'Zeta');
    const brokenNan = resource('broken', { sort: Number.NaN }, 'Broken');
    const brokenInf = resource('endless', { sort: Number.POSITIVE_INFINITY }, 'Endless');
    const alpha = resource('alpha', { sort: 1 }, 'Alpha');
    expect(shape(navigationFromResources([zeta, brokenNan, brokenInf, alpha], { href }))).toEqual([
      [null, ['Alpha', 'Zeta', 'Broken', 'Endless']],
    ]);

    // Fixed default locale ('en') sorts 'Öl' before 'Zebra'; explicit 'sv' sorts 'Zebra' before 'Öl'.
    const oil = resource('oil', {}, 'Öl');
    const zebra = resource('zebra', {}, 'Zebra');
    expect(shape(navigationFromResources([zebra, oil], { href }))).toEqual([
      [null, ['Öl', 'Zebra']],
    ]);
    expect(shape(navigationFromResources([zebra, oil], { href, locale: 'sv' }))).toEqual([
      [null, ['Zebra', 'Öl']],
    ]);

    // Equal labels tie-break by resource.name.
    const dupB = resource('dupb', {}, 'Same');
    const dupA = resource('dupa', {}, 'Same');
    const groups = navigationFromResources([dupB, dupA], { href });
    expect(groups[0]?.items.map((item) => item.key)).toEqual(['dupa', 'dupb']);
  });

  it('handles edge groups: blank/whitespace, all-hidden listed groups, and "$main" collision (N7)', () => {
    const blank = resource('blank', { group: '' }, 'Blank');
    const spaces = resource('spaces', { group: '   ' }, 'Spaces');
    const hiddenInListed = resource('secret', { group: 'EmptyGroup', hidden: true });
    const literalMain = resource('literal', { group: '$main' }, 'Literal');
    const groups = navigationFromResources([blank, spaces, hiddenInListed, literalMain], {
      href,
      groups: ['EmptyGroup', '$main'],
    });
    expect(shape(groups)).toEqual([
      [null, ['Blank', 'Spaces']],
      ['$main', ['Literal']],
    ]);
    // Group keys are distinct even when a labeled group is named "$main".
    expect(new Set(groups.map((g) => g.key)).size).toBe(2);
    expect(groups[0]?.key).toBe('$main');
    expect(groups[1]?.key).toBe('$group:$main');
  });
});

const Custom = () => <svg data-custom />;

describe('icon registry', () => {
  it('lets a registry extend and override the defaults', () => {
    const element = <svg data-element />;
    const icons = { ...defaultNavigationIcons, users: Custom, 'my-logo': element };
    const groups = navigationFromResources(
      [
        resource('customers', { icon: 'users' }),
        resource('brands', { icon: 'my-logo' }),
        resource('products', { icon: 'package' }),
      ],
      { href, icons },
    );
    // Sorted by label: Brands, Customers, Products.
    const [brandsItem, customersItem, productsItem] = groups[0]?.items ?? [];
    expect(iconType(customersItem?.icon)).toBe(Custom);
    expect(brandsItem?.icon).toBe(element); // elements are used as they are
    expect(iconType(productsItem?.icon)).toBe(PackageIcon); // defaults still there
    expect(warn).not.toHaveBeenCalled();
  });

  it('renders component icons hidden from assistive technology', () => {
    const icon = resolveNavigationIcon('users');
    expect(isValidElement(icon) && icon.props).toEqual({ 'aria-hidden': true });
  });

  it('ignores inherited keys', () => {
    expect(iconType(resolveNavigationIcon('constructor'))).toBe(LayoutListIcon);
    expect(iconType(resolveNavigationIcon('toString'))).toBe(LayoutListIcon);
  });
});
