import { describe, expect, it } from 'vitest';
import { extractSearchFilter, normalizeFilters, SEARCH_FILTER_FIELD } from './filters.ts';
import type { Filter } from './types.ts';

describe('normalizeFilters', () => {
  it.each<[string, Filter[], Filter[]]>([
    [
      'keeps real conditions',
      [{ field: 'a', operator: 'eq', value: 1 }],
      [{ field: 'a', operator: 'eq', value: 1 }],
    ],
    ['drops undefined', [{ field: 'a', operator: 'eq', value: undefined }], []],
    ['drops null', [{ field: 'a', operator: 'contains', value: null }], []],
    ["drops ''", [{ field: 'a', operator: 'eq', value: '' }], []],
    [
      'keeps false and 0',
      [
        { field: 'a', operator: 'eq', value: false },
        { field: 'b', operator: 'eq', value: 0 },
      ],
      [
        { field: 'a', operator: 'eq', value: false },
        { field: 'b', operator: 'eq', value: 0 },
      ],
    ],
    [
      'keeps in: [] (matches nothing)',
      [{ field: 'a', operator: 'in', value: [] }],
      [{ field: 'a', operator: 'in', value: [] }],
    ],
    [
      'keeps nin: [] (matches everything)',
      [{ field: 'a', operator: 'nin', value: [] }],
      [{ field: 'a', operator: 'nin', value: [] }],
    ],
    ['drops an all-empty between', [{ field: 'a', operator: 'between', value: [null, ''] }], []],
    [
      'keeps a half-open between',
      [{ field: 'a', operator: 'between', value: ['2026-01-01', null] }],
      [{ field: 'a', operator: 'between', value: ['2026-01-01', null] }],
    ],
    [
      'strips the value of null/nnull',
      [{ field: 'a', operator: 'null', value: true }],
      [{ field: 'a', operator: 'null' }],
    ],
    [
      'drops empty groups and group keys',
      [
        { key: 'g1', operator: 'or', value: [{ field: 'a', operator: 'eq', value: '' }] },
        { key: 'g2', operator: 'and', value: [{ field: 'a', operator: 'eq', value: 'x' }] },
      ],
      [{ operator: 'and', value: [{ field: 'a', operator: 'eq', value: 'x' }] }],
    ],
  ])('%s', (_label, input, expected) => {
    expect(normalizeFilters(input)).toEqual(expected);
  });
});

describe('extractSearchFilter', () => {
  it('moves top-level $search conditions to search', () => {
    const filters: Filter[] = [
      { field: SEARCH_FILTER_FIELD, operator: 'contains', value: '  ada ' },
      { field: 'status', operator: 'eq', value: 'active' },
    ];
    expect(extractSearchFilter(filters)).toEqual({
      search: 'ada',
      filters: [{ field: 'status', operator: 'eq', value: 'active' }],
    });
  });

  it('omits an empty search', () => {
    expect(
      extractSearchFilter([{ field: SEARCH_FILTER_FIELD, operator: 'contains', value: ' ' }]),
    ).toEqual({
      filters: [],
    });
  });
});
