/**
 * Bridge between the WP0.2 data provider and the WP1.0 protocol: the query strings the current
 * customers list sends must be accepted by `parseListQuery` with the whitelist derived from the
 * shared `customers` resource (what the generic API will use from WP1.2 on).
 */
import { deriveWhitelist, parseListQuery, serializeListQuery } from '@fila-ts/core';
import { customers, exampleResources } from '@fila-ts/example-resources';
import type { CrudFilter, CrudSort } from '@refinedev/core';
import { describe, expect, it } from 'vitest';
import { listQuery } from './data-provider';

const whitelist = deriveWhitelist(customers);

describe('@fila-ts/example-resources', () => {
  it('derives a whitelist for every example resource', () => {
    for (const resource of exampleResources) {
      expect(deriveWhitelist(resource).resource).toBe(resource.name);
    }
  });

  it.each<[string, CrudSort[], CrudFilter[]]>([
    ['first page', [{ field: 'createdAt', order: 'desc' }], []],
    [
      'search + sort',
      [
        { field: 'name', order: 'asc' },
        { field: 'createdAt', order: 'desc' },
      ],
      [{ field: 'q', operator: 'contains', value: ' ada lovelace ' }],
    ],
    [
      'column filters',
      [],
      [
        { field: 'email', operator: 'contains', value: '100%_real' },
        { field: 'createdAt', operator: 'between', value: ['2026-01-01', '2026-01-31'] },
        { field: 'phone', operator: 'null', value: true },
      ],
    ],
  ])('the customers list query "%s" is valid', (_label, sorters, filters) => {
    const query = listQuery({ pagination: { currentPage: 2, pageSize: 25 }, sorters, filters });
    const parsed = parseListQuery(query, whitelist);
    expect(parsed.ok ? 'ok' : parsed.error).toBe('ok');
    if (!parsed.ok) return;
    expect(parsed.value.page).toBe(2);
    expect(parsed.value.perPage).toBe(25);
    // Serializing the parsed query gives a string the parser accepts again (stable round trip).
    const again = parseListQuery(serializeListQuery(parsed.value), whitelist);
    expect(again.ok ? again.value : again.error).toEqual(parsed.value);
  });
});
