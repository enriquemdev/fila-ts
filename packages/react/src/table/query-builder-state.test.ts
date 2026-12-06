import {
  type ConditionalFilter,
  decimalString,
  defineResource,
  type Filter,
  MAX_FILTERS,
  normalizeFilters,
  parseListQuery,
} from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { QUERY_BUILDER_FILTER_KEY } from './query-builder-model.ts';
import { readTableQuery, toCrudFilters, writeTableQuery } from './table-query.ts';
import { clientWhitelist } from './use-resource-table.ts';

/** The table state ↔ URL ↔ Refine round trip of the query builder (WP2.8). */
const products = defineResource('products', {
  model: 'Product',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    price: decimalString(),
    stock: z.number().int(),
    active: z.boolean(),
    createdAt: z.iso.datetime(),
  }),
  input: z.object({ name: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name' }],
    filters: [
      { type: 'ternary', field: 'active' },
      { type: 'select', field: 'stock', options: [{ value: 0, label: 'Out of stock' }] },
    ],
    queryBuilder: ['price', 'stock', 'active', 'createdAt'],
    search: ['name'],
  },
  form: { fields: [] },
});
const whitelist = clientWhitelist(products);

const nested: ConditionalFilter = {
  operator: 'and',
  value: [
    { field: 'active', operator: 'eq', value: true },
    {
      operator: 'or',
      value: [
        { field: 'price', operator: 'gte', value: '100' },
        { field: 'stock', operator: 'lt', value: 5 },
      ],
    },
  ],
};

function read(filters: readonly Filter[]) {
  return readTableQuery({ filters: JSON.stringify(filters) }, products, whitelist);
}

describe('query builder in the table state', () => {
  it('reads a nested and/or tree from the URL next to the declared filters', () => {
    const state = read([{ field: 'active', operator: 'eq', value: false }, nested]);
    expect(state.filters).toEqual({ active: false });
    expect(state.queryBuilder).toEqual(nested);
  });

  it('writes the tree after the declared filters and the URL passes parseListQuery', () => {
    const state = { ...read([]), filters: { stock: [0] }, queryBuilder: nested };
    const params = writeTableQuery(state, products);
    expect(JSON.parse(params.get('filters') ?? '')).toEqual([
      { field: 'stock', operator: 'eq', value: 0 },
      nested,
    ]);
    expect(parseListQuery(params, whitelist).ok).toBe(true);
    // Reading what was written gives the same state back.
    expect(readTableQuery(params, products, whitelist)).toEqual(state);
  });

  it('hands Refine the root group with its UI key and dummy values for null/nnull', () => {
    const tree: ConditionalFilter = {
      operator: 'or',
      value: [{ field: 'price', operator: 'between', value: ['1', null] }],
    };
    const crud = toCrudFilters({ ...read([]), queryBuilder: tree }, products);
    expect(crud).toEqual([{ ...tree, key: QUERY_BUILDER_FILTER_KEY }]);
    // What Refine holds normalizes back to the protocol tree.
    expect(normalizeFilters(crud as Filter[])).toEqual([tree]);
  });

  it('drops a tree for fields outside table.queryBuilder, invalid values and deep nesting', () => {
    const outside = read([
      { operator: 'and', value: [{ field: 'name', operator: 'eq', value: 'x' }] },
    ]);
    expect(outside.queryBuilder).toBeUndefined();
    const invalid = read([
      { operator: 'and', value: [{ field: 'stock', operator: 'gt', value: 'lots' }] },
    ]);
    expect(invalid.queryBuilder).toBeUndefined();
    const tooDeep = read([
      {
        operator: 'and',
        value: [
          {
            operator: 'or',
            value: [{ operator: 'and', value: [{ field: 'stock', operator: 'eq', value: 1 }] }],
          },
        ],
      },
    ]);
    expect(tooDeep.queryBuilder).toBeUndefined();
  });

  it('a table without table.queryBuilder never sends a tree', () => {
    const plain = defineResource('plain', {
      model: 'Plain',
      recordTitle: 'name',
      schema: z.object({ id: z.number().int(), name: z.string(), stock: z.number().int() }),
      input: z.object({ name: z.string() }),
      table: { columns: [{ type: 'text', field: 'name' }], filters: [] },
      form: { fields: [] },
    });
    const state = { ...readTableQuery({}, plain, clientWhitelist(plain)), queryBuilder: nested };
    expect(writeTableQuery(state, plain).get('filters')).toBeNull();
    expect(toCrudFilters(state, plain)).toEqual([]);
  });

  it('bounds the tree so declared filters + tree stay within MAX_FILTERS', () => {
    const many: ConditionalFilter = {
      operator: 'or',
      value: Array.from({ length: MAX_FILTERS + 5 }, (_, i) => ({
        field: 'stock',
        operator: 'eq' as const,
        value: i,
      })),
    };
    const params = writeTableQuery(
      { ...read([]), filters: { active: true }, queryBuilder: many },
      products,
    );
    const parsed = parseListQuery(params, whitelist);
    expect(parsed.ok).toBe(true);
    const sent = JSON.parse(params.get('filters') ?? '[]') as Filter[];
    expect(sent[0]).toEqual({ field: 'active', operator: 'eq', value: true });
    // 1 declared condition + 1 group + (MAX_FILTERS - 2) conditions.
    expect((sent[1] as ConditionalFilter).value).toHaveLength(MAX_FILTERS - 2);
  });
});
