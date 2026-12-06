import {
  belongsTo,
  defineResource,
  MAX_FILTERS,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_IN_VALUES,
  MAX_PER_PAGE,
  MAX_STRING_LENGTH,
  parseListQuery,
  serializeListQuery,
  type TableFilter,
} from '@fila-ts/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { fromFilterCondition, fromFilterConditions, toFilterCondition } from './filters.ts';
import {
  badgeLabel,
  formatDateValue,
  formatMoneyValue,
  formatNumberValue,
  formatTextValue,
} from './format.ts';
import { boundOptionsSearch } from './relation-options.ts';
import {
  boundSearchInput,
  defaultTableQuery,
  nextSort,
  readTableQuery,
  toCrudFilters,
  writeTableQuery,
} from './table-query.ts';
import { clientWhitelist } from './use-resource-table.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), phone: z.string().nullable() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name'] },
  form: { fields: [] },
});

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(['pending', 'paid']),
    paid: z.boolean(),
    stock: z.number().int(),
    customerId: z.number().int(),
    notes: z.string().nullable(),
    createdAt: z.iso.datetime(),
    dueOn: z.iso.date(),
  }),
  input: z.object({ reference: z.string() }),
  relations: { customer: belongsTo(() => customers, { foreignKey: 'customerId' }) },
  table: {
    columns: [
      { type: 'text', field: 'reference', sortable: true },
      { type: 'number', field: 'stock', sortable: true },
      { type: 'datetime', field: 'createdAt', sortable: true },
    ],
    filters: [
      { type: 'select', field: 'status', multiple: true },
      { type: 'select', field: 'stock', options: [{ value: 0, label: 'Out of stock' }] },
      { type: 'select', field: 'customerId', relation: 'customer', multiple: true },
      { type: 'ternary', field: 'paid' },
      { type: 'ternary', field: 'notes', name: 'hasNotes', nullable: true },
      { type: 'dateRange', field: 'createdAt' },
      { type: 'text', field: 'reference', operator: 'startswith' },
    ],
    search: ['reference', 'customer.name'],
    defaultSort: [{ field: 'createdAt', order: 'desc' }],
    defaultPerPage: 25,
  },
  form: { fields: [] },
});
const whitelist = clientWhitelist(orders);
const read = (query: string) => readTableQuery(new URLSearchParams(query), orders, whitelist);
const filtersParam = (filters: unknown[]) =>
  `filters=${encodeURIComponent(JSON.stringify(filters))}`;

describe('readTableQuery / writeTableQuery', () => {
  it('a table in its default state has no query, and defaults come back', () => {
    expect(writeTableQuery(defaultTableQuery(orders), orders).toString()).toBe('');
    expect(read('')).toEqual(defaultTableQuery(orders));
  });

  it('round-trips every filter type, the search, the sort and the pagination', () => {
    const state = {
      page: 3,
      perPage: 50,
      sort: [{ field: 'stock', order: 'asc' as const }],
      search: 'ada & co #1',
      filters: {
        status: ['pending', 'paid'],
        stock: [0],
        customerId: [3, 7],
        paid: false,
        hasNotes: true,
        createdAt: { from: '2026-12-01', to: '2026-12-04' },
        reference: 'ORD-',
      },
    };
    const params = writeTableQuery(state, orders);
    expect(params.get('search')).toBe('ada & co #1');
    expect(read(params.toString())).toEqual(state);
    // What the URL holds is a query the server accepts as is.
    expect(parseListQuery(params, whitelist).ok).toBe(true);
  });

  it('clamps perPage to MAX_PER_PAGE (review WP1.3 I2) and ignores invalid numbers', () => {
    expect(read('perPage=500').perPage).toBe(MAX_PER_PAGE);
    expect(read('perPage=0').perPage).toBe(25);
    expect(read('perPage=1e3&page=-1').perPage).toBe(25);
    expect(read('page=abc').page).toBe(1);
  });

  it('drops what the whitelist rejects, part by part', () => {
    const state = read(
      `sort=-nope,stock,stock,reference&${filtersParam([
        { field: 'password', operator: 'eq', value: 'x' },
        { field: 'status', operator: 'in', value: ['pending', 'nope'] },
        { field: 'status', operator: 'in', value: ['paid'] },
        { field: 'stock', operator: 'eq', value: '0' },
        { field: 'paid', operator: 'eq', value: 'true' },
        { field: '$search', operator: 'contains', value: 'x' },
      ])}`,
    );
    expect(state.sort).toEqual([
      { field: 'stock', order: 'asc' },
      { field: 'reference', order: 'asc' },
    ]);
    // `status in [pending, nope]` is invalid for the enum; the second status condition is kept.
    expect(state.filters).toEqual({ status: ['paid'], stock: [0], paid: true });
    expect(read('filters=not-json').filters).toEqual({});
  });

  it('only shows what a declared filter produces', () => {
    const state = read(
      filtersParam([
        { field: 'stock', operator: 'eq', value: 5 }, // not one of the options
        { field: 'reference', operator: 'contains', value: 'x' }, // filter is startswith
        { field: 'createdAt', operator: 'between', value: ['2026-12-01T10:00:00Z', null] },
        { field: 'createdAt', operator: 'between', value: [null, '2026-12-04'] },
      ]),
    );
    expect(state.filters).toEqual({});
  });

  it('bounds the search and ignores it on resources without search fields', () => {
    expect(read(`search=${'a'.repeat(300)}`).search).toHaveLength(255);
    expect(boundSearchInput('a\u0000b')).toBe('ab');
    const plain = defineResource('plain', {
      model: 'Plain',
      schema: z.object({ id: z.number().int(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: { columns: [] },
      form: { fields: [] },
    });
    expect(
      readTableQuery(new URLSearchParams('search=x'), plain, clientWhitelist(plain)).search,
    ).toBe('');
  });
});

describe('search and text bounds in the URL and the request (review WP1.5 I2)', () => {
  const nine = 'w1 w2 w3 w4 w5 w6 w7 w8 w9';
  it('the URL always passes parseListQuery and carries what the request sends', () => {
    const state = { ...defaultTableQuery(orders), search: `${'é'.repeat(300)}\u0000` };
    const written = writeTableQuery(state, orders);
    expect(Array.from(written.get('search') ?? '')).toHaveLength(255);
    expect(parseListQuery(written, whitelist).ok).toBe(true);

    const many = { ...defaultTableQuery(orders), search: nine };
    const manyWritten = writeTableQuery(many, orders);
    expect(manyWritten.get('search')).toBe('w1 w2 w3 w4 w5 w6 w7 w8');
    expect(parseListQuery(manyWritten, whitelist).ok).toBe(true);
    expect(toCrudFilters(many, orders)).toEqual([
      { field: '$search', operator: 'contains', value: 'w1 w2 w3 w4 w5 w6 w7 w8' },
    ]);
  });

  it('reads a hand-written search with too many terms as the server would take it', () => {
    expect(read(`search=${encodeURIComponent(nine)}`).search).toBe('w1 w2 w3 w4 w5 w6 w7 w8');
  });

  it('bounds a text filter value', () => {
    const reference = orders.table.filters[6] as TableFilter;
    expect(toFilterCondition(reference, `${'a'.repeat(300)}\u0000`)).toEqual({
      field: 'reference',
      operator: 'startswith',
      value: 'a'.repeat(255),
    });
    expect(toFilterCondition(reference, '\u0000')).toBeUndefined();
    // Spaces are part of the value.
    expect(toFilterCondition(reference, 'ORD ')?.value).toBe('ORD ');
  });
});

describe('toCrudFilters', () => {
  it('gives null/nnull a dummy value (Refine drops conditions without one) and adds $search', () => {
    const filters = toCrudFilters(
      { ...defaultTableQuery(orders), search: '  ada ', filters: { hasNotes: false } },
      orders,
    );
    expect(filters).toEqual([
      { field: 'notes', operator: 'null', value: true },
      { field: '$search', operator: 'contains', value: 'ada' },
    ]);
  });
});

describe('filters', () => {
  const [status, stock, customer, paid, hasNotes, created, reference] = orders.table
    .filters as unknown as [
    TableFilter,
    TableFilter,
    TableFilter,
    TableFilter,
    TableFilter,
    TableFilter,
    TableFilter,
  ];
  it('maps each filter type to its condition', () => {
    expect(toFilterCondition(status, ['pending'])).toEqual({
      field: 'status',
      operator: 'in',
      value: ['pending'],
    });
    expect(toFilterCondition(stock, [0])).toEqual({ field: 'stock', operator: 'eq', value: 0 });
    expect(toFilterCondition(customer, [])).toBeUndefined();
    expect(toFilterCondition(paid, true)).toEqual({ field: 'paid', operator: 'eq', value: true });
    expect(toFilterCondition(hasNotes, true)).toEqual({ field: 'notes', operator: 'nnull' });
    expect(toFilterCondition(created, { from: '2026-12-01' })).toEqual({
      field: 'createdAt',
      operator: 'between',
      value: ['2026-12-01', null],
    });
    expect(toFilterCondition(reference, '')).toBeUndefined();
  });

  it('never reads a date range from instants or backwards ranges', () => {
    const field = whitelist.fields.get('createdAt');
    const read = (value: unknown) =>
      fromFilterCondition(created, { field: 'createdAt', operator: 'between', value }, field);
    expect(read(['2026-12-01', '2026-12-04'])).toEqual({ from: '2026-12-01', to: '2026-12-04' });
    expect(read(['2026-12-01', null])).toEqual({ from: '2026-12-01' });
    expect(read(['2026-12-04', '2026-12-01'])).toBeUndefined();
    expect(read(['2026-12-01T00:00:00Z', null])).toBeUndefined();
  });
});

describe('protocol filter bounds (Gate F1 Gemini I4)', () => {
  const wideFieldCount = MAX_FILTERS + 5;
  const wideShape = Object.fromEntries([
    ['id', z.number().int()],
    ...Array.from({ length: wideFieldCount }, (_, i) => [`f${i}`, z.string()]),
  ]);
  const wideResource = defineResource('wide', {
    model: 'Wide',
    schema: z.object(wideShape),
    input: z.object({ f0: z.string() }),
    table: {
      columns: [{ type: 'text', field: 'f0' }],
      filters: Array.from({ length: wideFieldCount }, (_, i) => ({
        type: 'text' as const,
        field: `f${i}`,
      })),
    },
    form: { fields: [] },
  });
  const wideWhitelist = clientWhitelist(wideResource);

  it('caps multi-select and relation filter values at MAX_IN_VALUES', () => {
    const customerFilter = orders.table.filters[2] as TableFilter;
    const tooManyIds = Array.from({ length: MAX_IN_VALUES + 5 }, (_, i) => i + 1);

    const condition = toFilterCondition(customerFilter, tooManyIds);
    expect(condition?.operator).toBe('in');
    expect(condition?.value).toHaveLength(MAX_IN_VALUES);
    expect(
      parseListQuery(
        serializeListQuery({ filters: condition ? [condition as never] : [] }),
        whitelist,
      ).ok,
    ).toBe(true);

    const parsed = fromFilterCondition(
      customerFilter,
      { field: 'customerId', operator: 'in', value: tooManyIds },
      whitelist.fields.get('customerId'),
    );
    expect(parsed).toHaveLength(MAX_IN_VALUES);
  });

  it('ignores ?filters= longer than MAX_FILTERS_PARAM_LENGTH before JSON.parse', () => {
    const fortyFive = Array.from({ length: 45 }, (_, i) => ({
      field: `f${i}`,
      operator: 'contains',
      value: 'a'.repeat(MAX_STRING_LENGTH),
    }));
    const raw = JSON.stringify(fortyFive);
    expect(raw.length).toBeGreaterThan(MAX_FILTERS_PARAM_LENGTH);

    const parseSpy = vi.spyOn(JSON, 'parse');
    const state = readTableQuery(
      new URLSearchParams({ filters: raw }),
      wideResource,
      wideWhitelist,
    );
    expect(parseSpy).not.toHaveBeenCalled();
    parseSpy.mockRestore();

    expect(state.filters).toEqual({});
    expect(parseListQuery(writeTableQuery(state, wideResource), wideWhitelist).ok).toBe(true);
  });

  it('caps readTableQuery at MAX_FILTERS when raw filters fit in MAX_FILTERS_PARAM_LENGTH', () => {
    const fiftyFive = Array.from({ length: wideFieldCount }, (_, i) => ({
      field: `f${i}`,
      operator: 'contains',
      value: 'x',
    }));
    const raw = JSON.stringify(fiftyFive);
    expect(raw.length).toBeLessThanOrEqual(MAX_FILTERS_PARAM_LENGTH);

    const state = readTableQuery(
      new URLSearchParams({ filters: raw }),
      wideResource,
      wideWhitelist,
    );
    expect(Object.keys(state.filters)).toHaveLength(MAX_FILTERS);
    const params = writeTableQuery(state, wideResource);
    expect(parseListQuery(params, wideWhitelist).ok).toBe(true);
  });

  it('bounds writeTableQuery and toCrudFilters to MAX_FILTERS and MAX_FILTERS_PARAM_LENGTH', () => {
    const oversizedValues = Object.fromEntries(
      Array.from({ length: 45 }, (_, i) => [`f${i}`, 'a'.repeat(MAX_STRING_LENGTH)]),
    );
    const state = { ...defaultTableQuery(wideResource), filters: oversizedValues };

    const written = writeTableQuery(state, wideResource);
    const filtersJson = written.get('filters') ?? '';
    expect(filtersJson.length).toBeGreaterThan(0);
    expect(filtersJson.length).toBeLessThanOrEqual(MAX_FILTERS_PARAM_LENGTH);
    expect(parseListQuery(written, wideWhitelist).ok).toBe(true);

    const crudFilters = toCrudFilters(state, wideResource);
    const viaCrud = serializeListQuery({ filters: crudFilters as never });
    expect((viaCrud.get('filters') ?? '').length).toBeLessThanOrEqual(MAX_FILTERS_PARAM_LENGTH);
    expect(parseListQuery(viaCrud, wideWhitelist).ok).toBe(true);

    const tooManyFilters = Object.fromEntries(
      Array.from({ length: wideFieldCount }, (_, i) => [`f${i}`, 'x']),
    );
    const writtenCount = writeTableQuery(
      { ...defaultTableQuery(wideResource), filters: tooManyFilters },
      wideResource,
    );
    expect(JSON.parse(writtenCount.get('filters') ?? '[]')).toHaveLength(MAX_FILTERS);
    expect(parseListQuery(writtenCount, wideWhitelist).ok).toBe(true);
  });
});

describe('filters named like Object.prototype members (review WP1.5 I3)', () => {
  const named = (name: string) =>
    defineResource('tricky', {
      model: 'Tricky',
      schema: z.object({ id: z.number().int(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: {
        columns: [{ type: 'text', field: 'name' }],
        filters: [{ type: 'text', field: 'name', name, operator: 'startswith' }],
      },
      form: { fields: [] },
    });

  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'hydrates a filter named "%s" from its condition',
    (name) => {
      const resource = named(name);
      const values = fromFilterConditions(resource, clientWhitelist(resource), [
        { field: 'name', operator: 'startswith', value: 'ada' },
      ]);
      expect(Object.hasOwn(values, name)).toBe(true);
      expect(Object.getOwnPropertyDescriptor(values, name)?.value).toBe('ada');
      expect(Object.getPrototypeOf(values)).not.toBe('ada');
    },
  );
});

describe('nextSort', () => {
  const defaults = [{ field: 'createdAt', order: 'desc' as const }];
  it('cycles asc → desc → default, starting from the default column the other way', () => {
    expect(nextSort('stock', [], defaults)).toEqual([{ field: 'stock', order: 'asc' }]);
    expect(nextSort('stock', [{ field: 'stock', order: 'asc' }], defaults)).toEqual([
      { field: 'stock', order: 'desc' },
    ]);
    expect(nextSort('stock', [{ field: 'stock', order: 'desc' }], defaults)).toEqual([]);
    expect(nextSort('createdAt', [], defaults)).toEqual([{ field: 'createdAt', order: 'asc' }]);
  });
});

describe('format', () => {
  it('formats days without shifting them and instants in the viewer zone', () => {
    expect(formatDateValue('2026-12-04', 'date', 'en-US')).toBe('Dec 4, 2026');
    expect(formatDateValue('not a date', 'datetime', 'en-US')).toBeUndefined();
    expect(formatDateValue('2026-12-04T10:00:00.000Z', 'datetime', 'en-US')).toMatch(/2026/);
  });

  it('formats decimal strings exactly', () => {
    expect(formatMoneyValue('12345678901234567.89', 'EUR', 'en-US')).toBe(
      '€12,345,678,901,234,567.89',
    );
    expect(formatNumberValue('1.5', 'en-US', 2)).toBe('1.50');
    expect(formatNumberValue('abc', 'en-US')).toBeUndefined();
  });

  it('truncates text by code points and labels badges', () => {
    expect(formatTextValue('😀😀😀', 2)).toBe('😀😀…');
    expect(badgeLabel({ type: 'badge', field: 'status' }, 'in_progress')).toBe('In progress');
  });

  it('bounds an options search to MAX_SEARCH_TERMS unique words (Gate F1 Gemini N3)', () => {
    expect(boundOptionsSearch('a b c d e f g h i j', customers)).toBe('a b c d e f g h');
    expect(boundOptionsSearch('a A b c d e f g h', customers)).toBe('a A b c d e f g h');
    expect(boundOptionsSearch('a A b c d e f g h i', customers)).toBe('a b c d e f g h');
  });
});
