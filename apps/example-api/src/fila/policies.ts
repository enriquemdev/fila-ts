/**
 * Policies of the example API (docs/protocol.md §12, WP2.1). Server-only: the shared resources in
 * `@fila-ts/example-resources` never see them; the panel only receives the resulting abilities
 * (`GET /_me`, `$abilities` on records).
 *
 * - `admin` (the default demo role) does everything, except deleting an order that is `shipped` or
 *   `delivered` (a record rule: the row's delete is disabled and the API answers 403), and
 *   cancelling a `shipped` order (skipped by the bulk `cancel`).
 * - Order actions (WP2.2): `exportSummary` (read-only) for everyone; `markDelivered` and `cancel`
 *   for admins. When each applies (`visible`) is part of the shared resource, not of the policy.
 * - CSV export (WP2.10) of customers and orders: admins only (with a policy, a missing `export`
 *   rule would deny everyone).
 * - `viewer` is read-only: it lists and opens customers, products and orders, and does not see
 *   `users` at all (`viewAny: false` removes it from the navigation; its API answers 403).
 *
 * Every policy lists every built-in it allows: with a policy, a missing rule denies (fail closed).
 */

import type { ResourcePolicy } from '@fila-ts/core';
import type { orders, users } from '@fila-ts/example-resources';
import type { DemoUser } from './demo-user.js';

const isAdmin = (user: DemoUser): boolean => user.role === 'admin';
const anyone = (): boolean => true;

/** Everyone reads; only admins write. */
export const readOnlyForViewers = {
  viewAny: anyone,
  view: anyone,
  create: isAdmin,
  update: isAdmin,
  delete: isAdmin,
  deleteAny: isAdmin,
  restore: isAdmin,
  restoreAny: isAdmin,
  forceDelete: isAdmin,
  forceDeleteAny: isAdmin,
} satisfies ResourcePolicy<never, DemoUser>;

/** `readOnlyForViewers` plus the CSV export (docs/protocol.md §20.2): admins only. */
export const exportableForAdmins = {
  ...readOnlyForViewers,
  export: isAdmin,
} satisfies ResourcePolicy<never, DemoUser>;

/** Shipped and delivered orders cannot be deleted, not even by an admin (also in bulk). */
export const UNDELETABLE_ORDER_STATUSES: ReadonlySet<string> = new Set(['shipped', 'delivered']);

export const orderPolicy: ResourcePolicy<typeof orders, DemoUser> = {
  ...exportableForAdmins,
  delete: (user, order) => isAdmin(user) && !UNDELETABLE_ORDER_STATUSES.has(order.status),
  actions: {
    markDelivered: (user) => isAdmin(user),
    exportSummary: anyone,
    // The gate (`_me`, the endpoint) and then each selected order: a shipped one is on its way.
    cancel: { any: isAdmin, record: (user, order) => isAdmin(user) && order.status !== 'shipped' },
  },
};

/** Admins only: viewers do not see the resource. */
export const adminOnly = {
  viewAny: isAdmin,
  view: isAdmin,
  create: isAdmin,
  update: isAdmin,
  delete: isAdmin,
  deleteAny: isAdmin,
} satisfies ResourcePolicy<never, DemoUser>;

/** `users` (WP2.9): admins only, including the "Set password" row action. */
export const userPolicy: ResourcePolicy<typeof users, DemoUser> = {
  ...adminOnly,
  actions: { setPassword: isAdmin },
};
