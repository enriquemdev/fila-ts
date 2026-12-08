import { type AnyResource, defineResource, uuidId } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toRefineResources } from '../panel/refine-resources.ts';
import {
  createFilaUrls,
  normalizeBasePath,
  resolveFilaRoute,
  resolveReturnPath,
  routeKey,
} from './routes.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: [{ type: 'text', name: 'name' }] },
  navigation: { group: 'Shop', sort: 2, icon: 'users' },
});

const tokens = defineResource('tokens', {
  model: 'Token',
  id: uuidId(),
  recordTitle: 'label',
  schema: z.object({ id: z.uuid(), label: z.string() }),
  input: z.object({ label: z.string() }),
  table: { columns: [{ type: 'text', field: 'label' }] },
  form: { fields: [{ type: 'text', name: 'label' }] },
  navigation: { hidden: true },
});

const byName = new Map<string, AnyResource>([
  ['customers', customers],
  ['tokens', tokens],
]);
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('resolveFilaRoute', () => {
  it.each([
    [[], { page: 'home' }],
    [['customers'], { page: 'list', resource: customers }],
    [['customers', 'create'], { page: 'create', resource: customers }],
    [['customers', '42'], { page: 'show', resource: customers, id: 42 }],
    [['customers', '42', 'edit'], { page: 'edit', resource: customers, id: 42 }],
    [['tokens', UUID.toUpperCase()], { page: 'show', resource: tokens, id: UUID }],
  ])('%j → %o', (slug, expected) => {
    expect(resolveFilaRoute(slug, byName)).toEqual(expected);
  });

  it.each([
    [['orders'], 'unknown-resource'],
    [['__proto__'], 'unknown-resource'],
    [['customers', 'create', 'edit'], 'invalid-id'],
    [['customers', '42', 'delete'], 'unknown-page'],
    [['customers', '42', 'edit', 'x'], 'unknown-page'],
    [['customers', '042'], 'invalid-id'],
    [['customers', 'abc', 'edit'], 'invalid-id'],
    [['customers', '99999999999'], 'invalid-id'],
    [['tokens', 'create-ish'], 'invalid-id'],
  ])('%j → not found (%s)', (slug, reason) => {
    expect(resolveFilaRoute(slug, byName)).toMatchObject({ page: 'not-found', reason });
  });

  it('keys routes by page, resource and id', () => {
    expect(routeKey(resolveFilaRoute(['customers', '7', 'edit'], byName))).toBe('edit:customers:7');
    expect(routeKey(resolveFilaRoute([], byName))).toBe('home');
    expect(routeKey(resolveFilaRoute(['x'], byName))).toBe('not-found:unknown-resource:');
  });
});

describe('panel URLs', () => {
  it.each([
    ['/admin', '/admin'],
    ['admin/', '/admin'],
    ['//panel//', '/panel'],
    ['/', ''],
    ['', ''],
    ['/a/b', '/a/b'],
  ])('normalizeBasePath(%j) → %j', (input, expected) => {
    expect(normalizeBasePath(input)).toBe(expected);
  });

  it('builds the URLs the routes resolve', () => {
    const urls = createFilaUrls('/panel/');
    expect(urls.home()).toBe('/panel');
    expect(urls.list(customers)).toBe('/panel/customers');
    expect(urls.create('customers')).toBe('/panel/customers/create');
    expect(urls.show(customers, 7)).toBe('/panel/customers/7');
    expect(urls.edit(tokens, UUID)).toBe(`/panel/tokens/${UUID}/edit`);
    expect(urls.show('things', 'a/b c')).toBe('/panel/things/a%2Fb%20c');
    expect(createFilaUrls('/').home()).toBe('/');
    expect(createFilaUrls('').list(customers)).toBe('/customers');
  });

  it('declares Refine resources with full paths under basePath (spike S3 §1)', () => {
    expect(toRefineResources('/panel', [customers, tokens])).toEqual([
      {
        name: 'customers',
        list: '/panel/customers',
        create: '/panel/customers/create',
        show: '/panel/customers/:id',
        edit: '/panel/customers/:id/edit',
        meta: {
          label: 'Customers',
          canDelete: true,
          hide: false,
          fila: { group: 'Shop', sort: 2, icon: 'users' },
        },
      },
      expect.objectContaining({
        name: 'tokens',
        list: '/panel/tokens',
        meta: { label: 'Tokens', canDelete: true, hide: true, fila: {} },
      }),
    ]);
  });
});

describe('resolveReturnPath (relation manager create → back to the parent, review WP2.5 M1)', () => {
  const urls = createFilaUrls('/admin');
  const resolve = (value: unknown, basePath = '/admin') =>
    resolveReturnPath(value, basePath, byName, createFilaUrls(basePath));

  it('accepts only show and edit pages of a known resource, rebuilt from the parsed route', () => {
    expect(resolve('/admin/customers/1')).toBe(urls.show(customers, 1));
    expect(resolve('/admin/customers/1/edit')).toBe(urls.edit(customers, 1));
    expect(resolve('/admin/customers/%31/edit')).toBe('/admin/customers/1/edit');
    expect(resolve('/customers/7', '')).toBe('/customers/7');
    for (const page of ['/admin', '/admin/', '/admin/customers', '/admin/customers/create']) {
      expect(resolve(page)).toBeUndefined();
    }
  });

  it('rejects anything that could leave the panel or name no record', () => {
    for (const forged of [
      undefined,
      42,
      ['/admin/customers/1'],
      '',
      'https://evil.test/admin/customers/1',
      '//evil.test/admin/customers/1',
      '/admin//evil.test',
      '/\\evil.test',
      '/admin\\customers\\1',
      'javascript:alert(1)',
      '/admin/customers/1?x=1',
      '/admin/customers/1#top',
      '/admin/customers/1/',
      '/admin/customers/1\n',
      '/admin/customers/abc',
      '/admin/customers/1/delete',
      '/admin/unknown/1',
      '/admin/customers/%E0%A4%A',
      '/other/customers/1',
      '/adminx/customers/1',
      `/admin/customers/${'1'.repeat(3000)}`,
    ]) {
      expect(resolve(forged)).toBeUndefined();
    }
  });
});
