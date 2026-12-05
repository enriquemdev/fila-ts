import { defineResource } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { routeKey } from '../routing/routes.ts';
import { routeFromPathname } from './route-from-pathname.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: [{ type: 'text', name: 'name' }] },
});
const byName = new Map([[customers.name, customers]]);

const key = (pathname: string, basePath = '/admin') => {
  const route = routeFromPathname(pathname, basePath, byName);
  return route ? routeKey(route) : undefined;
};

describe('routeFromPathname', () => {
  it('resolves the panel pages under basePath', () => {
    expect(key('/admin')).toBe('home');
    expect(key('/admin/')).toBe('home');
    expect(key('/admin/customers')).toBe('list:customers');
    expect(key('/admin/customers?page=2#top')).toBe('list:customers');
    expect(key('/admin/customers/create')).toBe('create:customers');
    expect(key('/admin/customers/7')).toBe('show:customers:7');
    expect(key('/admin/customers/7/edit')).toBe('edit:customers:7');
  });

  it('never claims "not found": custom routes and 404s under basePath give undefined', () => {
    expect(key('/admin/settings')).toBeUndefined(); // custom route or unknown resource
    expect(key('/admin/customers/analytics')).toBeUndefined(); // custom route or invalid id
    expect(key('/admin/customers/7/history')).toBeUndefined();
    expect(key('/admin/customers/7/edit/more')).toBeUndefined();
  });

  it('is undefined outside basePath, including look-alike prefixes', () => {
    expect(key('/')).toBeUndefined();
    expect(key('/administration')).toBeUndefined();
    expect(key('/other/customers')).toBeUndefined();
    expect(key('')).toBeUndefined();
  });

  it('decodes segments and gives undefined for a malformed escape', () => {
    expect(key('/admin/%63ustomers')).toBe('list:customers');
    expect(key('/admin/customers/%E0%A4%A')).toBeUndefined();
    expect(key('/admin/%')).toBeUndefined();
  });

  it('works with a panel at the root (basePath "/", normalized to "")', () => {
    expect(key('/', '')).toBe('home');
    expect(key('/customers/7/edit', '')).toBe('edit:customers:7');
    expect(key('/settings', '')).toBeUndefined();
    expect(key('customers', '')).toBeUndefined();
  });
});
