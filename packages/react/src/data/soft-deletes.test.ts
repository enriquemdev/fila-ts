import { defineResource, deriveWhitelist } from '@fila-ts/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { readTableQuery, toCrudFilters, writeTableQuery } from '../table/table-query.ts';
import { createFilaDataProvider } from './data-provider.ts';
import { TRASHED_FILTER_FIELD, toListQuery } from './list-query.ts';

const softCustomers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    deletedAt: z.iso.datetime().nullable(),
  }),
  input: z.object({ name: z.string() }),
  softDeletes: true,
  table: {
    columns: [{ type: 'text', field: 'name' }],
  },
});

const hardProducts = defineResource('products', {
  model: 'Product',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
  }),
  input: z.object({ name: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name' }],
  },
});

function mockFetch(rows: unknown[] = []) {
  const urls: string[] = [];
  const fetchFn = vi.fn(async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ data: rows, total: rows.length }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { fetchFn, urls };
}

describe('soft deletes in data provider and query serialization (§18.2)', () => {
  it('getMany sends trashed=with ONLY when resource.softDeletes is defined', async () => {
    const { fetchFn, urls } = mockFetch([
      { id: 1, name: 'Ada', deletedAt: '2026-01-01T00:00:00Z' },
    ]);
    const provider = createFilaDataProvider({
      apiUrl: 'https://api.example.test/api/admin',
      resources: [softCustomers, hardProducts],
      fetch: fetchFn,
      validateQueries: false,
    });

    await provider.getMany({ resource: 'customers', ids: [1] });
    await provider.getMany({ resource: 'products', ids: [1] });

    expect(new URL(urls[0] ?? '').searchParams.get('trashed')).toBe('with');
    expect(new URL(urls[1] ?? '').searchParams.has('trashed')).toBe(false);
  });

  it('toListQuery extracts $trashed for soft-delete resources and drops it otherwise', () => {
    const ok = toListQuery(
      { filters: [{ field: TRASHED_FILTER_FIELD, operator: 'eq', value: 'only' }] },
      softCustomers,
    );
    expect(ok.query.trashed).toBe('only');
    expect(ok.query.filters).toBeUndefined();
    expect(ok.warnings).toEqual([]);

    const def = toListQuery(
      { filters: [{ field: TRASHED_FILTER_FIELD, operator: 'eq', value: 'without' }] },
      softCustomers,
    );
    expect(def.query.trashed).toBeUndefined();

    const unsupported = toListQuery(
      { filters: [{ field: TRASHED_FILTER_FIELD, operator: 'eq', value: 'only' }] },
      hardProducts,
    );
    expect(unsupported.query.trashed).toBeUndefined();
    expect(unsupported.warnings.map((w) => w.key)).toContain('trashed-unsupported');

    const nested = toListQuery(
      {
        filters: [
          {
            operator: 'or',
            value: [{ field: TRASHED_FILTER_FIELD, operator: 'eq', value: 'only' }],
          },
        ],
      },
      softCustomers,
    );
    expect(nested.query.trashed).toBeUndefined();
    expect(nested.warnings.map((w) => w.key)).toContain('filter-nested-trashed');
  });

  it('readTableQuery / writeTableQuery / toCrudFilters round-trip trashed', () => {
    const softWhitelist = deriveWhitelist(softCustomers);
    const hardWhitelist = deriveWhitelist(hardProducts);

    const parsedOnly = readTableQuery({ trashed: 'only' }, softCustomers, softWhitelist);
    expect(parsedOnly.trashed).toBe('only');
    expect(writeTableQuery(parsedOnly, softCustomers).toString()).toBe('trashed=only');
    expect(toCrudFilters(parsedOnly, softCustomers)).toEqual([
      { field: TRASHED_FILTER_FIELD, operator: 'eq', value: 'only' },
    ]);

    const parsedWithout = readTableQuery({ trashed: 'without' }, softCustomers, softWhitelist);
    expect(parsedWithout.trashed).toBeUndefined();
    expect(writeTableQuery(parsedWithout, softCustomers).toString()).toBe('');

    const parsedInvalid = readTableQuery({ trashed: 'bogus' }, softCustomers, softWhitelist);
    expect(parsedInvalid.trashed).toBeUndefined();

    const parsedHard = readTableQuery({ trashed: 'only' }, hardProducts, hardWhitelist);
    expect(parsedHard.trashed).toBeUndefined();
  });
});
