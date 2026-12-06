import { applyFormRules } from '@fila-ts/core';
import { describe, expect, it, vi } from 'vitest';
import { isFreePrice, products, skuFromName } from './products.ts';

const nodes = products.form.schema;
const create = (body: Record<string, unknown>) =>
  applyFormRules(nodes, body, { operation: 'create', values: body, schema: products.input });

describe('products: reactive form (WP2.4)', () => {
  it('a free item is never on sale and does not track stock', () => {
    expect(isFreePrice('0')).toBe(true);
    expect(isFreePrice(' 0.00 ')).toBe(true);
    expect(isFreePrice(0)).toBe(true);
    expect(isFreePrice('0.01')).toBe(false);
    expect(isFreePrice('')).toBe(false);
    expect(isFreePrice(null)).toBe(false);

    // `active` omitted: its schema default (`true`) is checked against the options too.
    expect(create({ name: 'Sample', sku: 'SAMPLE', price: '0' }).errors).toEqual({
      active: ['Invalid option'],
    });
    const free = create({ name: 'Sample', sku: 'SAMPLE', price: '0', active: false, stock: 9 });
    expect(free.errors).toEqual({});
    expect(free.dropped).toEqual(['stock']);
    expect(create({ name: 'Mug', sku: 'MUG', price: '4.50', stock: 9 }).errors).toEqual({});
  });

  it('suggests a SKU from the name on create until the user types their own', () => {
    expect(skuFromName('Blue mug 2')).toBe('BLUE-MUG-2');
    expect(skuFromName('  Crème brûlée! ')).toBe('CREME-BRULEE');
    expect(skuFromName('a')).toBe('');
    expect(skuFromName('x'.repeat(40))).toHaveLength(32);

    const name = products.form.fields.find((field) => field.name === 'name');
    const run = (operation: 'create' | 'edit', sku: string, old: string, state: string) => {
      const set = vi.fn();
      name?.afterStateUpdated?.({
        operation,
        state,
        old,
        get: (key: string) => (key === 'sku' ? sku : undefined),
        set,
        record: undefined,
        can: () => true,
      } as never);
      return set.mock.calls;
    };
    expect(run('create', '', 'Blue mu', 'Blue mug')).toEqual([['sku', 'BLUE-MUG']]);
    expect(run('create', 'BLUE-MU', 'Blue mu', 'Blue mug')).toEqual([['sku', 'BLUE-MUG']]);
    expect(run('create', 'MY-OWN', 'Blue mu', 'Blue mug')).toEqual([]);
    expect(run('edit', '', 'Blue mu', 'Blue mug')).toEqual([]);
  });
});
