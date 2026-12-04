import {
  belongsTo,
  decimalString,
  defineResource,
  deriveWhitelist,
  MAX_PER_PAGE,
  MAX_SEARCH_TERMS,
  MAX_SORTERS,
  MAX_STRING_LENGTH,
  parseListQuery,
  SEARCH_FILTER_FIELD,
  serializeListQuery,
} from '@fila-ts/core';
import type { CrudFilter, CrudSort, GetListParams } from '@refinedev/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaDataProvider } from './data-provider.ts';
import { boundSearch, toListQuery } from './list-query.ts';

const accounts = defineResource('accounts', {
  model: 'Account',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
  }),
  input: z.object({ name: z.string(), email: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    search: ['name'],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(['draft', 'paid', 'cancelled']),
    total: decimalString(),
    quantity: z.number().int(),
    vip: z.boolean().nullable(),
    dueDate: z.iso.date(),
    createdAt: z.iso.datetime(),
    accountId: z.number().int().nullable(),
    notes: z.string().nullable(),
  }),
  input: z.object({
    reference: z.string(),
    status: z.enum(['draft', 'paid', 'cancelled']),
    total: decimalString(),
    quantity: z.number().int(),
    vip: z.boolean().nullable(),
    dueDate: z.iso.date(),
    accountId: z.number().int().nullable(),
    notes: z.string().nullable(),
  }),
  relations: {
    account: belongsTo(() => accounts, { foreignKey: 'accountId' }),
  },
  table: {
    columns: [
      { type: 'text', field: 'reference', sortable: true },
      { type: 'badge', field: 'status', sortable: true },
      { type: 'money', field: 'total', currency: 'USD', sortable: true },
      { type: 'number', field: 'quantity', sortable: true },
      { type: 'datetime', field: 'createdAt', sortable: true },
      { type: 'text', field: 'account.name', sortable: true },
    ],
    filters: [
      { type: 'text', field: 'reference' },
      { type: 'select', field: 'status' },
      { type: 'ternary', field: 'vip' },
      { type: 'dateRange', field: 'dueDate' },
      { type: 'dateRange', field: 'createdAt' },
      { type: 'select', field: 'accountId', relation: 'account' },
      { type: 'text', field: 'account.name' },
    ],
    search: ['reference', 'account.name'],
  },
  form: { fields: [{ type: 'text', name: 'reference' }] },
});

const unsearchable = defineResource('audit-logs', {
  model: 'AuditLog',
  recordTitle: 'action',
  schema: z.object({
    id: z.number().int(),
    action: z.string(),
    createdAt: z.iso.datetime(),
  }),
  input: z.object({ action: z.string() }),
  table: {
    columns: [
      { type: 'text', field: 'action' },
      { type: 'datetime', field: 'createdAt', sortable: true },
    ],
    filters: [{ type: 'text', field: 'action' }],
    // No `search` fields declared.
  },
  form: { fields: [{ type: 'text', name: 'action' }] },
});

const phraseNotes = defineResource('phrase-notes', {
  model: 'PhraseNote',
  recordTitle: 'title',
  schema: z.object({ id: z.number().int(), title: z.string() }),
  input: z.object({ title: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'title', sortable: true }],
    search: ['title'],
    splitSearchTerms: false,
  },
  form: { fields: [{ type: 'text', name: 'title' }] },
});

function captureFetch() {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ data: [], total: 0 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetcher, urls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('I3: client-side list query bounds', () => {
  it('caps sorters at MAX_SORTERS (first win), drops duplicates and drops non-sortable fields', async () => {
    const { fetcher, urls } = captureFetch();
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      resources: [orders],
      fetch: fetcher,
    });

    await dp.getList({
      resource: 'orders',
      sorters: [
        { field: 'notes', order: 'asc' }, // not sortable
        { field: 'reference', order: 'desc' },
        { field: 'reference', order: 'asc' }, // duplicate
        { field: 'status', order: 'asc' },
        { field: 'total', order: 'desc' },
        { field: 'quantity', order: 'asc' }, // 4th distinct sortable → dropped
        { field: 'createdAt', order: 'desc' }, // 5th → dropped
      ],
    });

    const params = new URL(urls[0] ?? 'http://x').searchParams;
    expect(params.get('sort')).toBe('-reference,status,-total');
    expect(parseListQuery(params, deriveWhitelist(orders)).ok).toBe(true);
  });

  it('caps sorters at MAX_SORTERS even when no resource definition is supplied', () => {
    const { query } = toListQuery({
      sorters: [
        { field: 'a', order: 'asc' },
        { field: 'b', order: 'desc' },
        { field: 'a', order: 'desc' },
        { field: 'c', order: 'asc' },
        { field: 'd', order: 'desc' },
      ],
    });
    expect(query.sort).toEqual([
      { field: 'a', order: 'asc' },
      { field: 'b', order: 'desc' },
      { field: 'c', order: 'asc' },
    ]);
    expect(query.sort?.length).toBeLessThanOrEqual(MAX_SORTERS);
  });

  it('strips NUL characters from $search and bounds by Unicode code points', async () => {
    const { fetcher, urls } = captureFetch();
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      resources: [orders],
      fetch: fetcher,
    });

    const searches = [
      'ada\u0000lovelace',
      '\u0000\u0000   \u0000',
      `${'\u0000'.repeat(300)}ok`,
      '😀'.repeat(MAX_STRING_LENGTH), // 255 code points (510 UTF-16 units) → fits
      '😀'.repeat(MAX_STRING_LENGTH + 4), // 259 code points → truncated to 255 code points
    ];
    for (const value of searches) {
      await dp.getList({
        resource: 'orders',
        filters: [{ field: SEARCH_FILTER_FIELD, operator: 'contains', value }],
      });
    }

    const paramsList = urls.map((u) => new URL(u).searchParams);
    expect(paramsList[0]?.get('search')).toBe('adalovelace');
    expect(paramsList[1]?.has('search')).toBe(false);
    expect(paramsList[2]?.get('search')).toBe('ok');
    expect(paramsList[3]?.get('search')).toBe('😀'.repeat(MAX_STRING_LENGTH));
    expect(paramsList[4]?.get('search')).toBe('😀'.repeat(MAX_STRING_LENGTH));

    const whitelist = deriveWhitelist(orders);
    for (const params of paramsList) {
      expect(parseListQuery(params, whitelist).ok).toBe(true);
    }
  });

  it('does not send $search for a resource without searchable fields', async () => {
    const { fetcher, urls } = captureFetch();
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      resources: [unsearchable],
      fetch: fetcher,
    });

    await dp.getList({
      resource: 'audit-logs',
      filters: [
        { field: SEARCH_FILTER_FIELD, operator: 'contains', value: 'login' },
        { field: 'action', operator: 'eq', value: 'created' },
      ],
    });

    const params = new URL(urls[0] ?? 'http://x').searchParams;
    expect(params.has('search')).toBe(false);
    expect(parseListQuery(params, deriveWhitelist(unsearchable)).ok).toBe(true);
  });

  it('drops filter conditions without a field (top-level and inside logical groups)', async () => {
    const { fetcher, urls } = captureFetch();
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      resources: [orders],
      fetch: fetcher,
    });

    const hostileFilters: CrudFilter[] = [
      { operator: 'eq', value: 'orphan' } as unknown as CrudFilter,
      { field: undefined, operator: 'contains', value: 'x' } as unknown as CrudFilter,
      { field: '', operator: 'eq', value: 'y' } as unknown as CrudFilter,
      {
        operator: 'or',
        value: [
          { operator: 'eq', value: 'nested-orphan' } as unknown as CrudFilter,
          { field: 'status', operator: 'eq', value: 'paid' },
        ],
      },
      {
        operator: 'and',
        value: [{ operator: 'eq', value: 'only-orphan' } as unknown as CrudFilter],
      },
    ];

    await dp.getList({ resource: 'orders', filters: hostileFilters });

    const params = new URL(urls[0] ?? 'http://x').searchParams;
    expect(params.get('filters')).toBe(
      '[{"operator":"or","value":[{"field":"status","operator":"eq","value":"paid"}]}]',
    );
    expect(parseListQuery(params, deriveWhitelist(orders)).ok).toBe(true);
  });

  it('warns once per dropped issue when validateQueries is enabled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fetcher } = captureFetch();
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      resources: [orders, unsearchable],
      fetch: fetcher,
      validateQueries: true,
    });

    // Trigger same dropped conditions twice: each distinct warning must fire only once.
    for (let i = 0; i < 2; i++) {
      await dp.getList({
        resource: 'orders',
        sorters: [
          { field: 'reference', order: 'asc' },
          { field: 'status', order: 'asc' },
          { field: 'total', order: 'asc' },
          { field: 'quantity', order: 'asc' },
        ],
        filters: [
          { field: SEARCH_FILTER_FIELD, operator: 'contains', value: 'a\u0000b' },
          { operator: 'eq', value: 'no-field' } as unknown as CrudFilter,
        ],
      });
    }

    const firstCount = warn.mock.calls.length;
    expect(firstCount).toBeGreaterThanOrEqual(3);

    // Repeating the same call produces zero additional warnings.
    await dp.getList({
      resource: 'orders',
      sorters: [
        { field: 'reference', order: 'asc' },
        { field: 'status', order: 'asc' },
        { field: 'total', order: 'asc' },
        { field: 'quantity', order: 'asc' },
      ],
      filters: [
        { field: SEARCH_FILTER_FIELD, operator: 'contains', value: 'a\u0000b' },
        { operator: 'eq', value: 'no-field' } as unknown as CrudFilter,
      ],
    });
    expect(warn.mock.calls.length).toBe(firstCount);

    // Unsearchable resource warns once about dropped $search.
    await dp.getList({
      resource: 'audit-logs',
      filters: [{ field: SEARCH_FILTER_FIELD, operator: 'contains', value: 'x' }],
    });
    await dp.getList({
      resource: 'audit-logs',
      filters: [{ field: SEARCH_FILTER_FIELD, operator: 'contains', value: 'y' }],
    });
    expect(warn.mock.calls.length).toBe(firstCount + 1);
  });

  it('defaults validateQueries to true in development and respects explicit validateQueries: false', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const { fetcher } = captureFetch();
      const defaultDev = createFilaDataProvider({
        apiUrl: 'http://api.test/api/admin',
        resources: [unsearchable],
        fetch: fetcher,
      });
      await defaultDev.getList({
        resource: 'audit-logs',
        filters: [{ field: SEARCH_FILTER_FIELD, operator: 'contains', value: 'x' }],
      });
      expect(warn).toHaveBeenCalledTimes(1);

      warn.mockClear();
      const silenced = createFilaDataProvider({
        apiUrl: 'http://api.test/api/admin',
        resources: [unsearchable],
        fetch: fetcher,
        validateQueries: false,
      });
      await silenced.getList({
        resource: 'audit-logs',
        filters: [{ field: SEARCH_FILTER_FIELD, operator: 'contains', value: 'x' }],
      });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('boundSearch strips NUL and keeps code points accurate', () => {
    expect(boundSearch('a\u0000b', true)).toBe('ab');
    expect(boundSearch('\u0000', true)).toBeUndefined();
    expect(boundSearch('😀'.repeat(MAX_STRING_LENGTH + 2), false)).toBe(
      '😀'.repeat(MAX_STRING_LENGTH),
    );
  });
});

// ── Seeded property-style test ───────────────────────────────────────────────────────────────────

/** Mulberry32 PRNG: deterministic, zero dependencies. */
function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed: number) {
  const next = mulberry32(seed);
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;
  const bool = (prob = 0.5) => next() < prob;
  return { next, int, pick, bool };
}

type Rng = ReturnType<typeof makeRng>;

function randomSearch(rng: Rng): string {
  const kind = rng.int(0, 6);
  switch (kind) {
    case 0:
      return '';
    case 1:
      return '   \t\n  ';
    case 2:
      return `ada\u0000lovelace\u0000${rng.int(1, 99)}`;
    case 3:
      return '\u0000'.repeat(rng.int(1, 300));
    case 4:
      return Array.from({ length: rng.int(1, MAX_SEARCH_TERMS + 6) }, (_, i) => `term${i}`).join(
        '  ',
      );
    case 5:
      return '😀'.repeat(rng.int(MAX_STRING_LENGTH - 5, MAX_STRING_LENGTH + 15));
    default:
      return `${'x'.repeat(rng.int(1, MAX_STRING_LENGTH + 40))} 100%_\\`;
  }
}

function randomOrderCondition(rng: Rng): CrudFilter {
  const kind = rng.int(0, 10);
  switch (kind) {
    case 0:
      return { operator: 'eq', value: 'orphan' } as unknown as CrudFilter;
    case 1:
      return { field: undefined, operator: 'contains', value: 'x' } as unknown as CrudFilter;
    case 2:
      return { field: '', operator: 'eq', value: 'empty-field' } as unknown as CrudFilter;
    case 3:
      return {
        field: 'reference',
        operator: rng.pick(['eq', 'ne', 'contains', 'ncontains', 'startswith', 'endswith']),
        value: rng.pick(['ORD-1', '100%_\\', '', undefined, null]),
      };
    case 4:
      return {
        field: 'status',
        operator: rng.pick(['eq', 'ne']),
        value: rng.pick(['draft', 'paid', 'cancelled', '']),
      };
    case 5:
      return {
        field: 'status',
        operator: rng.pick(['in', 'nin']),
        value: rng.pick([['draft', 'paid'], [], null]),
      };
    case 6: {
      const op = rng.pick(['eq', 'ne', 'in', 'nin'] as const);
      return {
        field: 'id',
        operator: op,
        value: op === 'in' || op === 'nin' ? rng.pick([[1, 2], [], null]) : rng.pick([1, '7', '']),
      };
    }
    case 7:
      return {
        field: 'vip',
        operator: rng.pick(['eq', 'ne', 'null', 'nnull']),
        value: rng.pick([true, false, 'true', 'false', null]),
      };
    case 8:
      return {
        field: 'dueDate',
        operator: rng.pick(['eq', 'gte', 'lte']),
        value: rng.pick(['2026-01-15', '2026-12-31', '']),
      };
    case 9:
      return {
        field: 'createdAt',
        operator: 'between',
        value: rng.pick([
          ['2026-01-01', '2026-06-01'],
          ['2026-01-01T00:00:00Z', null],
          [null, null],
        ]),
      };
    default: {
      if (rng.bool(0.5)) {
        const op = rng.pick(['eq', 'in'] as const);
        return {
          field: 'accountId',
          operator: op,
          value: op === 'in' ? rng.pick([[1, 2, 3], []]) : rng.pick([1, '42', null]),
        };
      }
      return {
        field: 'account.name',
        operator: rng.pick(['contains', 'null', 'nnull']),
        value: rng.pick(['Ada', '', undefined]),
      };
    }
  }
}

function randomFilters(rng: Rng, resourceName: string, depth = 1): CrudFilter[] {
  const count = rng.int(0, depth === 1 ? 6 : 3);
  const filters: CrudFilter[] = [];
  for (let i = 0; i < count; i++) {
    if (rng.bool(0.25)) {
      filters.push({
        field: SEARCH_FILTER_FIELD,
        operator: 'contains',
        value: randomSearch(rng),
      });
      continue;
    }
    if (depth < 3 && rng.bool(0.25)) {
      filters.push({
        operator: rng.pick(['and', 'or']),
        ...(rng.bool(0.5) ? { key: `grp-${depth}-${i}` } : {}),
        value: randomFilters(rng, resourceName, depth + 1),
      });
      continue;
    }
    if (resourceName === 'orders') {
      filters.push(randomOrderCondition(rng));
    } else if (resourceName === 'audit-logs') {
      filters.push(
        rng.bool(0.5)
          ? { field: 'action', operator: rng.pick(['eq', 'contains']), value: rng.pick(['x', '']) }
          : ({ operator: 'eq', value: 'orphan' } as unknown as CrudFilter),
      );
    } else {
      filters.push(
        rng.bool(0.5)
          ? { field: 'id', operator: 'in', value: [1, 2] }
          : ({ field: undefined, operator: 'eq', value: 'x' } as unknown as CrudFilter),
      );
    }
  }
  return filters;
}

describe('I3 property-style: every generated getList URL passes parseListQuery', () => {
  const resources = [orders, unsearchable, phraseNotes] as const;
  const whitelists = new Map(resources.map((r) => [r.name, deriveWhitelist(r)]));
  const sortCandidates: Record<string, readonly string[]> = {
    orders: [
      'reference',
      'status',
      'total',
      'quantity',
      'createdAt',
      'account.name',
      'notes', // not sortable
      'vip', // not sortable
      'unknownField',
      '__proto__',
      '',
      'a,b',
    ],
    'audit-logs': ['createdAt', 'action', 'id', 'nope'],
    'phrase-notes': ['title', 'id', 'nonexistent'],
  };

  it('holds across 250 seeded random Refine getList inputs', async () => {
    const rng = makeRng(0x5eed13c);
    const { fetcher, urls } = captureFetch();
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      resources,
      fetch: fetcher,
    });

    for (let trial = 0; trial < 250; trial++) {
      const resource = rng.pick(resources);
      const candidates = sortCandidates[resource.name] ?? [];
      const sorters: CrudSort[] = Array.from({ length: rng.int(0, 7) }, () => ({
        field: rng.pick(candidates),
        order: rng.pick(['asc', 'desc']),
      }));

      const pagination: GetListParams['pagination'] = rng.bool(0.85)
        ? {
            mode: rng.pick(['server', 'off', 'client', undefined]),
            currentPage: rng.pick([
              undefined,
              -5,
              0,
              1,
              2.9,
              50,
              999_999,
              Number.NaN,
              Number.POSITIVE_INFINITY,
            ]),
            pageSize: rng.pick([undefined, -1, 0, 1, 10, MAX_PER_PAGE, 500, Number.NaN]),
          }
        : undefined;

      const filters = randomFilters(rng, resource.name);

      await dp.getList({
        resource: resource.name,
        pagination,
        sorters,
        filters,
      });

      const url = urls[urls.length - 1];
      expect(url).toBeDefined();
      const params = new URL(url as string).searchParams;
      const whitelist = whitelists.get(resource.name);
      expect(whitelist).toBeDefined();
      const parsed = parseListQuery(params, whitelist as NonNullable<typeof whitelist>);
      expect(
        parsed.ok,
        `trial ${trial} (${resource.name}): ${url} -> ${!parsed.ok ? JSON.stringify(parsed.error) : ''}`,
      ).toBe(true);

      // Also verify direct `toListQuery` + `serializeListQuery` agrees.
      const direct = serializeListQuery(
        toListQuery({ pagination, sorters, filters }, resource).query,
      );
      expect(parseListQuery(direct, whitelist as NonNullable<typeof whitelist>).ok).toBe(true);
    }
  });
});
