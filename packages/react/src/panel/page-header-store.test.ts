import { defineResource } from '@fila-ts/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaUrls, type FilaRoute } from '../routing/routes.ts';
import { defaultBreadcrumbs, recordTitleOf } from './breadcrumbs.ts';
import { createPageHeaderStore } from './page-header-store.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), visits: z.number() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: [{ type: 'text', name: 'name' }] },
});
const urls = createFilaUrls('/admin');
const list: FilaRoute = { page: 'list', resource: customers };
const edit: FilaRoute = { page: 'edit', resource: customers, id: 7 };

describe('page header store', () => {
  it('shows the most recently registered page, and the previous one when it leaves', () => {
    const store = createPageHeaderStore();
    expect(store.getSnapshot()).toBeNull();
    store.mountPage('a', list);
    store.mountPage('b', edit);
    expect(store.getSnapshot()?.route).toBe(edit);
    store.unmountPage('b');
    expect(store.getSnapshot()?.route).toBe(list);
    store.unmountPage('a');
    expect(store.getSnapshot()).toBeNull();
  });

  it('attaches publications to their page only, merging publishers field by field', () => {
    const store = createPageHeaderStore();
    // A view publishes before its page registers (child effects run first).
    store.publish('view-b', 'b', { recordTitle: 'Ada' });
    store.mountPage('a', list);
    store.publish('view-a', 'a', { recordTitle: 'Hidden' });
    store.mountPage('b', edit);
    store.publish('toolbar-b', 'b', { breadcrumbs: [{ label: 'Custom' }] });
    expect(store.getSnapshot()).toEqual({
      route: edit,
      header: { recordTitle: 'Ada', breadcrumbs: [{ label: 'Custom' }] },
    });
    store.publish('toolbar-b', 'b', { recordTitle: 'Override' });
    expect(store.getSnapshot()?.header).toEqual({ recordTitle: 'Override' });
    store.withdraw('toolbar-b');
    expect(store.getSnapshot()?.header).toEqual({ recordTitle: 'Ada' });
  });

  it('notifies only on real changes and keeps the snapshot identity otherwise', () => {
    const store = createPageHeaderStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.mountPage('a', edit);
    store.publish('v', 'a', { recordTitle: 'Ada', breadcrumbs: [{ label: 'X', href: '/x' }] });
    const snapshot = store.getSnapshot();
    expect(listener).toHaveBeenCalledTimes(2);
    // New array, same content (an inline literal on every render): no update.
    store.publish('v', 'a', { recordTitle: 'Ada', breadcrumbs: [{ label: 'X', href: '/x' }] });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toBe(snapshot);
    // Publishing for a page that is not the visible one changes nothing visible.
    store.publish('other', 'hidden', { recordTitle: 'Nope' });
    expect(listener).toHaveBeenCalledTimes(2);
    store.publish('v', 'a', { recordTitle: 'Ada L.' });
    expect(listener).toHaveBeenCalledTimes(3);
  });
  it('ref-counts shared page mounts until the last holder unmounts', () => {
    const store = createPageHeaderStore();
    store.mountPage('$unscoped', undefined);
    store.publish('h1', '$unscoped', { breadcrumbs: [{ label: 'Reports' }] });
    store.mountPage('$unscoped', undefined);
    store.publish('h2', '$unscoped', { recordTitle: 'Q4' });
    expect(store.getSnapshot()).toEqual({
      route: undefined,
      header: { breadcrumbs: [{ label: 'Reports' }], recordTitle: 'Q4' },
    });
    store.withdraw('h2');
    store.unmountPage('$unscoped');
    expect(store.getSnapshot()).toEqual({
      route: undefined,
      header: { breadcrumbs: [{ label: 'Reports' }] },
    });
    store.withdraw('h1');
    store.unmountPage('$unscoped');
    expect(store.getSnapshot()).toBeNull();
  });

  it('tracks the actions slot independently from header listeners', () => {
    const store = createPageHeaderStore();
    const headerListener = vi.fn();
    const slotListener = vi.fn();
    store.subscribe(headerListener);
    store.subscribeSlot(slotListener);

    const slotA = {} as HTMLElement;
    const slotB = {} as HTMLElement;
    expect(store.getActionsSlot()).toBeNull();
    store.setActionsSlot(slotA);
    expect(store.getActionsSlot()).toBe(slotA);
    expect(slotListener).toHaveBeenCalledTimes(1);
    expect(headerListener).not.toHaveBeenCalled();

    // Setting the same slot is a no-op; clearing a stale slot does not wipe a newer slot.
    store.setActionsSlot(slotA);
    expect(slotListener).toHaveBeenCalledTimes(1);
    store.setActionsSlot(slotB);
    expect(store.getActionsSlot()).toBe(slotB);
    store.clearActionsSlot(slotA);
    expect(store.getActionsSlot()).toBe(slotB);
    store.clearActionsSlot(slotB);
    expect(store.getActionsSlot()).toBeNull();
  });
});

describe('default breadcrumbs', () => {
  it.each<[string, FilaRoute, string | undefined, unknown]>([
    ['home', { page: 'home' }, undefined, []],
    ['list', list, undefined, [{ label: 'Customers' }]],
    [
      'create',
      { page: 'create', resource: customers },
      undefined,
      [{ label: 'Customers', href: '/admin/customers' }, { label: 'Create' }],
    ],
    [
      'show (loading: the id stands in)',
      { page: 'show', resource: customers, id: 7 },
      undefined,
      [{ label: 'Customers', href: '/admin/customers' }, { label: '7' }],
    ],
    [
      'edit with the record title',
      edit,
      'Ada Lovelace',
      [
        { label: 'Customers', href: '/admin/customers' },
        { label: 'Ada Lovelace', href: '/admin/customers/7' },
        { label: 'Edit' },
      ],
    ],
    [
      'not found under a resource',
      { page: 'not-found', reason: 'invalid-id', resource: customers },
      undefined,
      [{ label: 'Customers', href: '/admin/customers' }, { label: 'Not found' }],
    ],
    [
      'not found',
      { page: 'not-found', reason: 'unknown-resource' },
      undefined,
      [{ label: 'Not found' }],
    ],
  ])('%s', (_, route, title, expected) => {
    expect(defaultBreadcrumbs(route, urls, title)).toEqual(expected);
  });

  it('takes labels (i18n)', () => {
    expect(
      defaultBreadcrumbs(edit, urls, 'Ada', { create: 'Crear', edit: 'Editar', notFound: 'No' }),
    ).toContainEqual({ label: 'Editar' });
  });

  it('recordTitleOf reads the recordTitle field and ignores blank strings and non-finite numbers', () => {
    expect(recordTitleOf(customers, { id: 1, name: 'Ada' })).toBe('Ada');
    expect(recordTitleOf(customers, { id: 1, name: '  Ada  ' })).toBe('Ada');
    expect(recordTitleOf(customers, { id: 1, name: '' })).toBeUndefined();
    expect(recordTitleOf(customers, { id: 1, name: '   ' })).toBeUndefined();
    expect(recordTitleOf(customers, undefined)).toBeUndefined();
    expect(recordTitleOf({ recordTitle: 'visits' }, { visits: 3 })).toBe('3');
    expect(recordTitleOf({ recordTitle: 'visits' }, { visits: Number.NaN })).toBeUndefined();
    expect(
      recordTitleOf({ recordTitle: 'visits' }, { visits: Number.POSITIVE_INFINITY }),
    ).toBeUndefined();
    expect(recordTitleOf({ recordTitle: undefined }, { name: 'Ada' })).toBeUndefined();
    expect(recordTitleOf(customers, Object.create({ name: 'inherited' }))).toBeUndefined();
  });
});
