import {
  defineResource,
  deriveWhitelist,
  MAX_IN_VALUES,
  MAX_PER_PAGE,
  MAX_SEARCH_TERMS,
  MAX_STRING_LENGTH,
  parseListQuery,
} from '@fila-ts/core';
import type { CrudFilter, DataProvider } from '@refinedev/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  chunkIds,
  createFilaDataProvider,
  type FilaDataProviderOptions,
  GET_MANY_MAX_ENCODED_FILTER_LENGTH,
  resolveCustomUrl,
} from './data-provider.ts';
import { getFormErrors, shouldRetryRequest } from './errors.ts';
import { createFilaQueryClient } from './query-client.ts';
import { fetchRelationOptions, relationOptionsParams } from './relation-options.ts';

const API = 'http://api.test/api/admin';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    createdAt: z.iso.datetime(),
  }),
  input: z.object({ name: z.string(), email: z.string() }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'datetime', field: 'createdAt', sortable: true },
    ],
    filters: [{ type: 'text', field: 'email' }],
    search: ['name', 'email'],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

const notes = defineResource('notes', {
  model: 'Note',
  recordTitle: 'title',
  schema: z.object({ id: z.number().int(), title: z.string() }),
  input: z.object({ title: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'title' }],
    search: ['title'],
    splitSearchTerms: false,
  },
  form: { fields: [{ type: 'text', name: 'title' }] },
});

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
  credentials: RequestCredentials | undefined;
  signal: AbortSignal | undefined;
}

type Reply = Response | Error | ((call: Call) => Response);

function json(body: unknown, status = 200, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

/** A fake `fetch` that records every call and answers from a queue (or a default reply). */
function mockFetch(...replies: Reply[]) {
  const calls: Call[] = [];
  const queue = [...replies];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call: Call = {
      url: String(input),
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      credentials: init.credentials,
      signal: init.signal ?? undefined,
    };
    calls.push(call);
    const reply = queue.length > 1 ? queue.shift() : queue[0];
    if (reply === undefined) throw new Error('no reply queued');
    if (reply instanceof Error) throw reply;
    return typeof reply === 'function' ? reply(call) : reply.clone();
  });
  return { fetch: fetchMock as unknown as typeof fetch, calls };
}

function provider(
  fake: ReturnType<typeof mockFetch>,
  options: Partial<FilaDataProviderOptions> = {},
) {
  return createFilaDataProvider({
    apiUrl: `${API}/`,
    resources: [customers, notes],
    fetch: fake.fetch,
    ...options,
  });
}

const query = (call: Call | undefined) => new URL(call?.url ?? 'http://x').searchParams;
const emptyList = () => json({ data: [], total: 0 });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getList', () => {
  it('serializes pagination, sort, search and filters exactly (docs/protocol.md §4)', async () => {
    const fake = mockFetch(json({ data: [{ id: 1 }], total: 31 }));
    const result = await provider(fake).getList({
      resource: 'customers',
      pagination: { currentPage: 2, pageSize: 25, mode: 'server' },
      sorters: [
        { field: 'createdAt', order: 'desc' },
        { field: 'name', order: 'asc' },
      ],
      filters: [
        { field: '$search', operator: 'contains', value: '  ada lovelace ' },
        { field: 'email', operator: 'contains', value: '100%' },
        { field: 'phone', operator: 'eq', value: '' },
      ],
    });

    expect(result).toEqual({ data: [{ id: 1 }], total: 31 });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.method).toBe('GET');
    expect(fake.calls[0]?.url).toBe(
      `${API}/customers?page=2&perPage=25&sort=-createdAt%2Cname&search=ada+lovelace&filters=${encodeURIComponent(
        '[{"field":"email","operator":"contains","value":"100%"}]',
      )}`,
    );
    expect(fake.calls[0]?.headers.get('accept')).toBe('application/json');
    expect(fake.calls[0]?.headers.has('content-type')).toBe(false);
  });

  it('sends what the server parser accepts', async () => {
    const fake = mockFetch(emptyList());
    await provider(fake).getList({
      resource: 'customers',
      pagination: { currentPage: 3, pageSize: 10 },
      sorters: [{ field: 'name', order: 'asc' }],
      filters: [
        { field: '$search', operator: 'contains', value: 'ada' },
        {
          operator: 'or',
          key: 'ui-only',
          value: [
            { field: 'email', operator: 'endswith', value: '@example.com' },
            { field: 'email', operator: 'eq', value: undefined },
          ],
        },
      ],
    });
    const parsed = parseListQuery(query(fake.calls[0]), deriveWhitelist(customers));
    expect(parsed.ok).toBe(true);
    expect(query(fake.calls[0]).get('filters')).toBe(
      '[{"operator":"or","value":[{"field":"email","operator":"endswith","value":"@example.com"}]}]',
    );
  });

  it('omits what is absent and clamps page and pageSize to the protocol limits', async () => {
    const fake = mockFetch(emptyList());
    const dp = provider(fake);
    await dp.getList({ resource: 'customers' });
    await dp.getList({ resource: 'customers', pagination: { currentPage: 0, pageSize: 500 } });
    await dp.getList({ resource: 'customers', pagination: { currentPage: 2.7, pageSize: -1 } });
    expect(fake.calls.map((call) => call.url)).toEqual([
      `${API}/customers?page=1`,
      `${API}/customers?page=1&perPage=${MAX_PER_PAGE}`,
      `${API}/customers?page=2&perPage=1`,
    ]);
  });

  it('de-duplicates sorters (the server rejects repeated sort keys)', async () => {
    const fake = mockFetch(emptyList());
    await provider(fake).getList({
      resource: 'customers',
      sorters: [
        { field: 'name', order: 'desc' },
        { field: 'name', order: 'asc' },
      ],
    });
    expect(query(fake.calls[0]).get('sort')).toBe('-name');
  });

  it('bounds search to MAX_STRING_LENGTH characters and MAX_SEARCH_TERMS terms', async () => {
    const fake = mockFetch(emptyList());
    const dp = provider(fake);
    const words = Array.from({ length: MAX_SEARCH_TERMS + 3 }, (_, i) => `w${i}`);
    const search = (resource: string, value: string) =>
      dp.getList({ resource, filters: [{ field: '$search', operator: 'contains', value }] });

    await search('customers', words.join(' '));
    await search('notes', words.join(' ')); // splitSearchTerms: false → one term, kept whole
    await search('customers', 'x'.repeat(MAX_STRING_LENGTH + 20));
    await search('customers', `${'x'.repeat(MAX_STRING_LENGTH - 1)}😀`); // 255 code points: fits
    await search('customers', `${'x'.repeat(MAX_STRING_LENGTH)}😀`); // 256 code points: never half an emoji
    await search('customers', '   ');

    expect(query(fake.calls[0]).get('search')).toBe(words.slice(0, MAX_SEARCH_TERMS).join(' '));
    expect(query(fake.calls[1]).get('search')).toBe(words.join(' '));
    expect(query(fake.calls[2]).get('search')).toBe('x'.repeat(MAX_STRING_LENGTH));
    expect(query(fake.calls[3]).get('search')).toBe(`${'x'.repeat(MAX_STRING_LENGTH - 1)}😀`);
    expect(query(fake.calls[4]).get('search')).toBe('x'.repeat(MAX_STRING_LENGTH));
    expect(query(fake.calls[5]).has('search')).toBe(false);
    for (const call of [fake.calls[0], fake.calls[2], fake.calls[3], fake.calls[4]]) {
      expect(parseListQuery(query(call), deriveWhitelist(customers)).ok).toBe(true);
    }
    expect(parseListQuery(query(fake.calls[1]), deriveWhitelist(notes)).ok).toBe(true);
  });

  it('rejects filter operators outside the protocol without sending the request', async () => {
    const fake = mockFetch(emptyList());
    const filters: CrudFilter[] = [{ field: 'email', operator: 'eqs', value: 'a' }];
    await expect(provider(fake).getList({ resource: 'customers', filters })).rejects.toMatchObject({
      statusCode: 0,
      code: 'invalid_request',
    });
    expect(fake.calls).toHaveLength(0);
  });

  it.each(['off', 'client'] as const)(
    'asks for one page of MAX_PER_PAGE with pagination %s and fails if there are more (N7)',
    async (mode) => {
      const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
      const fake = mockFetch(
        json({ data: rows(3), total: 3 }),
        json({ data: rows(100), total: 101 }),
      );
      const dp = provider(fake);

      const ok = await dp.getList({ resource: 'customers', pagination: { mode, currentPage: 4 } });
      expect(ok.total).toBe(3);
      expect(fake.calls[0]?.url).toBe(`${API}/customers?page=1&perPage=${MAX_PER_PAGE}`);

      await expect(
        dp.getList({ resource: 'customers', pagination: { mode } }),
      ).rejects.toMatchObject({ statusCode: 0, code: 'too_many_records' });
    },
  );

  it('rejects a 2xx that is not a list', async () => {
    const fake = mockFetch(json([{ id: 1 }]));
    await expect(provider(fake).getList({ resource: 'customers' })).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('warns about queries the server would reject when validateQueries is on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = mockFetch(emptyList());
    const dp = provider(fake, { validateQueries: true });
    await dp.getList({ resource: 'customers', sorters: [{ field: 'email', order: 'asc' }] });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('Sorting by "email" is not allowed');
    expect(query(fake.calls[0]).has('sort')).toBe(false);
    expect(fake.calls).toHaveLength(1);

    // Non-filterable field still reaches `parseListQuery` validation and warns once.
    await dp.getList({
      resource: 'customers',
      filters: [{ field: 'name', operator: 'eq', value: 'Ada' }],
    });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1]?.[0])).toContain('Filtering by "name" is not allowed');
  });
});

describe('getMany', () => {
  it('lists by `id in`, chunked by MAX_IN_VALUES, reordered and without missing ids', async () => {
    const fake = mockFetch((call) => {
      const filters = JSON.parse(query(call).get('filters') ?? '[]');
      const ids: number[] = filters[0].value;
      // The server answers in its own order and omits unknown ids.
      const data = ids
        .filter((id) => id !== 7)
        .map((id) => ({ id }))
        .reverse();
      return json({ data, total: data.length });
    });
    const ids = Array.from({ length: 2 * MAX_IN_VALUES + 50 }, (_, i) => i + 1);
    const { data } = await provider(fake).getMany({ resource: 'customers', ids: [...ids, 3] });

    expect(fake.calls).toHaveLength(3);
    const sizes = fake.calls.map(
      (call) => JSON.parse(query(call).get('filters') ?? '')[0].value.length,
    );
    expect(sizes).toEqual([MAX_IN_VALUES, MAX_IN_VALUES, 50]);
    for (const call of fake.calls) {
      expect([...query(call).keys()]).toEqual(['page', 'perPage', 'filters']);
      expect(query(call).get('page')).toBe('1');
      expect(query(call).get('perPage')).toBe(String(MAX_PER_PAGE));
      expect(JSON.parse(query(call).get('filters') ?? '')[0]).toMatchObject({
        field: 'id',
        operator: 'in',
      });
      expect(parseListQuery(query(call), deriveWhitelist(customers)).ok).toBe(true);
    }
    expect(data.map((record) => record.id)).toEqual(ids.filter((id) => id !== 7));
  });

  it('does not call the API without ids', async () => {
    const fake = mockFetch(emptyList());
    expect(await provider(fake).getMany({ resource: 'customers', ids: [] })).toEqual({ data: [] });
    expect(fake.calls).toHaveLength(0);
  });

  it('chunks long string ids by encoded URL length', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `${'é'.repeat(40)}-${i}`);
    const chunks = chunkIds(ids);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toEqual(ids);
    for (const chunk of chunks) {
      const encoded = encodeURIComponent(
        JSON.stringify([{ field: 'id', operator: 'in', value: chunk }]),
      );
      expect(encoded.length).toBeLessThanOrEqual(GET_MANY_MAX_ENCODED_FILTER_LENGTH);
    }
  });
});

describe('one-record methods', () => {
  it('getOne GETs the record, encoding the id', async () => {
    const fake = mockFetch(json({ id: 'a/b', name: 'Ada' }));
    const { data } = await provider(fake).getOne({ resource: 'customers', id: 'a/b' });
    expect(data).toEqual({ id: 'a/b', name: 'Ada' });
    expect(fake.calls[0]?.url).toBe(`${API}/customers/a%2Fb`);
  });

  it('create POSTs JSON', async () => {
    const fake = mockFetch(json({ id: 9, name: 'Ada' }, 201));
    const { data } = await provider(fake).create({
      resource: 'customers',
      variables: { name: 'Ada' },
    });
    expect(data).toEqual({ id: 9, name: 'Ada' });
    expect(fake.calls[0]).toMatchObject({
      url: `${API}/customers`,
      method: 'POST',
      body: { name: 'Ada' },
    });
    expect(fake.calls[0]?.headers.get('content-type')).toBe('application/json');
  });

  it('update PATCHes JSON', async () => {
    const fake = mockFetch(json({ id: 9, name: 'Grace' }));
    await provider(fake).update({ resource: 'customers', id: 9, variables: { name: 'Grace' } });
    expect(fake.calls[0]).toMatchObject({
      url: `${API}/customers/9`,
      method: 'PATCH',
      body: { name: 'Grace' },
    });
  });

  it('never sends the $abilities of a record back in a write body (WP2.1)', async () => {
    const abilities = { view: true, update: true, delete: true, actions: {} };
    const fake = mockFetch(json({ id: 9, name: 'Ada' }, 201), json({ id: 9, name: 'Grace' }));
    await provider(fake).create({
      resource: 'customers',
      variables: { name: 'Ada', $abilities: abilities },
    });
    await provider(fake).update({
      resource: 'customers',
      id: 9,
      variables: { id: 9, name: 'Grace', $abilities: abilities },
    });
    expect(fake.calls[0]?.body).toEqual({ name: 'Ada' });
    expect(fake.calls[1]?.body).toEqual({ id: 9, name: 'Grace' });
  });

  it('deleteOne DELETEs and returns the deleted record', async () => {
    const fake = mockFetch(json({ id: 9, name: 'Grace' }));
    const { data } = await provider(fake).deleteOne({ resource: 'customers', id: 9 });
    expect(data).toEqual({ id: 9, name: 'Grace' });
    expect(fake.calls[0]).toMatchObject({
      url: `${API}/customers/9`,
      method: 'DELETE',
      body: undefined,
    });
  });

  it('deleteMany POSTs bulk/delete with the ids (docs/protocol.md §10.3)', async () => {
    const fake = mockFetch(json({ count: 2 }));
    const { data } = await provider(fake).deleteMany({ resource: 'customers', ids: [1, 2, 3] });
    expect(fake.calls[0]).toMatchObject({
      url: `${API}/customers/bulk/delete`,
      method: 'POST',
      body: { ids: [1, 2, 3] },
    });
    expect(data).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  });

  it('rejects a bulk response without count', async () => {
    const fake = mockFetch(json({ ok: true }));
    await expect(
      provider(fake).deleteMany({ resource: 'customers', ids: [1] }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

describe('custom and relation options', () => {
  it('resolves URLs relative to the API and refuses URLs outside it', () => {
    expect(resolveCustomUrl(API, 'orders/options/customer')).toBe(`${API}/orders/options/customer`);
    expect(resolveCustomUrl(API, '/orders/options/customer')).toBe(
      `${API}/orders/options/customer`,
    );
    expect(resolveCustomUrl(API, `${API}/orders/x`)).toBe(`${API}/orders/x`);
    for (const outside of [
      'https://evil.test/api/admin/orders',
      '//evil.test/x',
      `${API}-other/orders`,
      'javascript:alert(1)',
      '../../x',
      'orders/../../x',
      '%2e%2e/%2e%2e/x',
      `${API}/../x`,
      'orders\\..\\..\\x',
    ]) {
      expect(() => resolveCustomUrl(API, outside)).toThrow(
        expect.objectContaining({ code: 'invalid_request' }),
      );
    }
    // Inside the API after normalisation is fine.
    expect(resolveCustomUrl(API, 'orders/../customers')).toBe(`${API}/customers`);
  });

  it('keeps custom() inside a same-origin apiUrl, including the origin root (review I1)', () => {
    expect(resolveCustomUrl('/api', 'orders/x?y=1')).toBe('/api/orders/x?y=1');
    expect(resolveCustomUrl('', 'orders/x')).toBe('/orders/x');
    expect(resolveCustomUrl('', '/orders/x')).toBe('/orders/x');
    for (const [base, outside] of [
      ['', '//evil.example/x'],
      ['', 'https://evil.example/x'],
      ['/api', '//evil.example/api/x'],
      ['/api', '../x'],
    ] as const) {
      expect(() => resolveCustomUrl(base, outside)).toThrow(
        expect.objectContaining({ code: 'invalid_request' }),
      );
    }
  });

  it('sends method, query, payload, sorters, filters and headers', async () => {
    const fake = mockFetch(json({ ok: true }));
    const { data } = await provider(fake).custom({
      url: 'orders/actions/archive',
      method: 'post',
      query: { dryRun: true, tags: ['a', 'b'], skip: undefined },
      payload: { ids: [1] },
      headers: { 'x-action': 'archive' },
      sorters: [{ field: 'name', order: 'desc' }],
      filters: [{ field: 'email', operator: 'eq', value: 'a@b.c' }],
    });
    expect(data).toEqual({ ok: true });
    expect(fake.calls[0]).toMatchObject({ method: 'POST', body: { ids: [1] } });
    expect(fake.calls[0]?.url).toBe(
      `${API}/orders/actions/archive?dryRun=true&tags=a&tags=b&sort=-name&filters=${encodeURIComponent(
        '[{"field":"email","operator":"eq","value":"a@b.c"}]',
      )}`,
    );
    expect(fake.calls[0]?.headers.get('x-action')).toBe('archive');
  });

  it('places custom() query params before #hash and rejects duplicate search/sort/filters keys (N2)', async () => {
    const fake = mockFetch(json({ ok: true }));
    await provider(fake).custom({
      url: 'orders/options/customer#section?not-a-query',
      method: 'get',
      query: { ids: ['1', '2'] },
    });
    expect(fake.calls[0]?.url).toBe(
      `${API}/orders/options/customer?ids=1&ids=2#section?not-a-query`,
    );

    const relativeFake = mockFetch(json({ ok: true }));
    const relativeProvider = createFilaDataProvider({ apiUrl: '/api', fetch: relativeFake.fetch });
    await relativeProvider.custom({
      url: 'orders/x?existing=1#frag',
      method: 'get',
      query: { extra: '2' },
    });
    expect(relativeFake.calls[0]?.url).toBe('/api/orders/x?existing=1&extra=2#frag');

    await expect(
      provider(mockFetch(json({}))).custom({
        url: 'orders/options/customer?search=ada',
        method: 'get',
        query: { search: 'grace' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });

    await expect(
      provider(mockFetch(json({}))).custom({
        url: 'orders?sort=id',
        method: 'get',
        sorters: [{ field: 'name', order: 'asc' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });

    await expect(
      provider(mockFetch(json({}))).custom({
        url: 'orders?filters=[]',
        method: 'get',
        filters: [{ field: 'status', operator: 'eq', value: 'pending' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('builds options requests by search or by repeated ids (docs/protocol.md §10.4)', async () => {
    expect(
      relationOptionsParams({ resource: 'orders', relation: 'customer', search: ' ada ' }),
    ).toEqual({
      url: 'orders/options/customer',
      method: 'get',
      query: { search: 'ada' },
    });
    expect(
      relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [3, 1] }),
    ).toEqual({
      url: 'orders/options/customer',
      method: 'get',
      query: { ids: ['3', '1'] },
    });
    expect(() =>
      relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [1], search: 'a' }),
    ).toThrow(expect.objectContaining({ code: 'invalid_request' }));

    const fake = mockFetch(json({ data: [{ value: 1, label: 'Ada' }] }));
    const options = await fetchRelationOptions(provider(fake), {
      resource: 'orders',
      relation: 'customer',
      search: 'ad',
    });
    expect(options).toEqual([{ value: 1, label: 'Ada' }]);
    expect(fake.calls[0]?.url).toBe(`${API}/orders/options/customer?search=ad`);
  });

  it('chunks option ids by MAX_IN_VALUES using repeated ids params and keeps their order', async () => {
    const fake = mockFetch((call) => {
      const ids = query(call)
        .getAll('ids')
        .filter((id) => id !== '5');
      return json({ data: ids.reverse().map((id) => ({ value: Number(id), label: `#${id}` })) });
    });
    const ids = Array.from({ length: MAX_IN_VALUES + 10 }, (_, i) => i + 1);
    const options = await fetchRelationOptions(provider(fake), {
      resource: 'orders',
      relation: 'customer',
      ids,
    });
    expect(fake.calls).toHaveLength(2);
    expect(query(fake.calls[0]).getAll('ids')).toHaveLength(MAX_IN_VALUES);
    expect(query(fake.calls[1]).getAll('ids')).toHaveLength(10);
    expect(options.map((option) => option.value)).toEqual(ids.filter((id) => id !== 5));
  });
});

describe('errors (docs/protocol.md §9)', () => {
  const body = (statusCode: number, code: string, extra: object = {}) =>
    json({ statusCode, code, message: `server says ${code}`, ...extra }, statusCode);

  it.each([
    [400, 'invalid_query', { errors: { sort: ['Sorting by "x" is not allowed'] } }],
    [401, 'unauthorized', {}],
    [403, 'forbidden', {}],
    [404, 'not_found', {}],
    [409, 'conflict', {}],
    [500, 'internal', {}],
  ])('forwards a %i %s body as the error', async (status, code, extra) => {
    const fake = mockFetch(body(status, code, extra));
    await expect(provider(fake).getOne({ resource: 'customers', id: 1 })).rejects.toEqual({
      statusCode: status,
      code,
      message: `server says ${code}`,
      ...extra,
    });
  });

  it('keeps _form and keys that name no field on a 422, for the form to show them (I7)', async () => {
    const errors = {
      email: ['Email already exists'],
      _form: ['Orders cannot be created on Sundays'],
      internalNote: ['Not editable here'],
    };
    const fake = mockFetch(body(422, 'validation', { errors }));
    const error = await provider(fake)
      .create({ resource: 'customers', variables: { email: 'a@b.c' } })
      .catch((e: unknown) => e);
    expect(error).toEqual({
      statusCode: 422,
      code: 'validation',
      message: 'server says validation',
      errors,
    });
    expect(getFormErrors(error, ['name', 'email'])).toEqual({
      fieldErrors: { email: ['Email already exists'] },
      formErrors: ['Orders cannot be created on Sundays', 'internalNote: Not editable here'],
    });
  });

  it('uses the status code over the body and never shows a non-protocol body', async () => {
    const html = new Response('<html>Bad gateway: upstream 10.0.0.3</html>', {
      status: 502,
      statusText: 'Bad Gateway',
    });
    const fake = mockFetch(html, json({ message: 'Unexpected token at line 3' }, 400));
    const dp = provider(fake);
    await expect(dp.getOne({ resource: 'customers', id: 1 })).rejects.toEqual({
      statusCode: 502,
      message: 'The server could not complete the request',
    });
    await expect(dp.getOne({ resource: 'customers', id: 1 })).rejects.toEqual({
      statusCode: 400,
      message: 'Bad request',
    });
  });

  it('turns a failed fetch into a network error and keeps aborts as aborts', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    const fake = mockFetch(new TypeError('Failed to fetch'), abort);
    const dp = provider(fake);
    await expect(dp.getOne({ resource: 'customers', id: 1 })).rejects.toMatchObject({
      statusCode: 0,
      code: 'network',
    });
    await expect(dp.getOne({ resource: 'customers', id: 1 })).rejects.toBe(abort);
  });

  it('rejects a 2xx with an unparsable body', async () => {
    const fake = mockFetch(new Response('not json', { status: 200 }));
    await expect(provider(fake).getOne({ resource: 'customers', id: 1 })).rejects.toMatchObject({
      statusCode: 0,
      code: 'invalid_response',
    });
  });

  it('getFormErrors falls back to the message when there are no field errors', () => {
    expect(getFormErrors({ statusCode: 409, message: 'In use' }, ['name'])).toEqual({
      fieldErrors: {},
      formErrors: ['In use'],
    });
    expect(getFormErrors(new Error('x'), ['name'])).toEqual({ fieldErrors: {}, formErrors: [] });
  });
});

describe('headers, credentials and cancellation', () => {
  it('sends static headers and credentials', async () => {
    const fake = mockFetch(emptyList());
    await provider(fake, {
      headers: { authorization: 'Bearer static' },
      credentials: 'include',
    }).getList({ resource: 'customers' });
    expect(fake.calls[0]?.headers.get('authorization')).toBe('Bearer static');
    expect(fake.calls[0]?.credentials).toBe('include');
  });

  it('computes headers per request and ignores meta.headers (Refine fills meta from the URL)', async () => {
    let token = 0;
    const fake = mockFetch(emptyList());
    const dp = provider(fake, {
      headers: async () => ({ authorization: `Bearer ${++token}`, 'x-tenant': 'a' }),
    });
    await dp.getList({ resource: 'customers' });
    // What Refine passes for `/panel/customers?headers[authorization]=Bearer%20attacker` (WP1.3 review B1).
    const fromUrl = {
      headers: { authorization: 'Bearer attacker', 'x-tenant': 'b', accept: 'text/csv' },
    };
    await dp.getList({ resource: 'customers', meta: fromUrl });
    await dp.create({ resource: 'customers', variables: { name: 'x' }, meta: fromUrl });
    expect(fake.calls.map((call) => call.headers.get('authorization'))).toEqual([
      'Bearer 1',
      'Bearer 2',
      'Bearer 3',
    ]);
    expect(fake.calls.map((call) => call.headers.get('x-tenant'))).toEqual(['a', 'a', 'a']);
    expect(fake.calls.map((call) => call.headers.get('accept'))).toEqual([
      'application/json',
      'application/json',
      'application/json',
    ]);
    expect(fake.calls[0]?.credentials).toBeUndefined();
  });

  it("passes React Query's abort signal to fetch (Refine 5: meta.signal; typed: meta.queryContext)", async () => {
    const fake = mockFetch(json({ id: 1 }));
    const dp = provider(fake);
    const a = new AbortController();
    const b = new AbortController();
    await dp.getOne({ resource: 'customers', id: 1, meta: { signal: a.signal } });
    await dp.getOne({
      resource: 'customers',
      id: 1,
      meta: { queryContext: { signal: b.signal } as never },
    });
    await dp.getOne({ resource: 'customers', id: 1, meta: { signal: 'nope' } });
    expect(fake.calls.map((call) => call.signal)).toEqual([a.signal, b.signal, undefined]);
  });
});

describe('retries (F0 gate I6)', () => {
  it.each([
    [{ statusCode: 400, message: '' }, 0, false],
    [{ statusCode: 404, message: '' }, 0, false],
    [{ statusCode: 422, message: '' }, 0, false],
    [{ statusCode: 0, message: '', code: 'invalid_response' }, 0, false],
    [{ statusCode: 0, message: '', code: 'too_many_records' }, 0, false],
    [{ statusCode: 0, message: '', code: 'network' }, 0, true],
    [{ statusCode: 503, message: '' }, 0, true],
    [{ statusCode: 503, message: '' }, 1, true],
    [{ statusCode: 503, message: '' }, 2, false],
    [new Error('boom'), 0, false],
  ])('shouldRetryRequest(%j, failures=%i) → %s', (error, failures, expected) => {
    expect(shouldRetryRequest(failures, error)).toBe(expected);
  });

  async function attempts(dp: DataProvider, fake: ReturnType<typeof mockFetch>) {
    const client = createFilaQueryClient({
      defaultOptions: { queries: { retryDelay: 0 } },
    });
    await client
      .fetchQuery({
        queryKey: ['customers', 1],
        queryFn: ({ signal }) => dp.getOne({ resource: 'customers', id: 1, meta: { signal } }),
      })
      .catch(() => {});
    return fake.calls.length;
  }

  it('the panel QueryClient does not retry a 404', async () => {
    const fake = mockFetch(json({ statusCode: 404, message: 'Not found', code: 'not_found' }, 404));
    expect(await attempts(provider(fake), fake)).toBe(1);
  });

  it('the panel QueryClient retries a 503 twice', async () => {
    const fake = mockFetch(json({ statusCode: 503, message: 'Unavailable' }, 503));
    expect(await attempts(provider(fake), fake)).toBe(3);
  });
});

describe('page cap (docs/protocol.md §20.10)', () => {
  const capped = defineResource('capped', {
    model: 'Capped',
    recordTitle: 'title',
    schema: z.object({ id: z.number().int(), title: z.string() }),
    input: z.object({ title: z.string() }),
    table: {
      columns: [{ type: 'text', field: 'title' }],
      maxPerPage: 30,
      perPageOptions: [10, 30],
      defaultPerPage: 10,
    },
    form: { fields: [{ type: 'text', name: 'title' }] },
  });

  it('getList clamps perPage to the panel cap, and the resource cap wins', async () => {
    const fake = mockFetch(emptyList());
    const dp = provider(fake, { resources: [customers, capped], maxPerPage: 500 });
    await dp.getList({ resource: 'customers', pagination: { currentPage: 1, pageSize: 900 } });
    await dp.getList({ resource: 'customers', pagination: { mode: 'off' } });
    await dp.getList({ resource: 'capped', pagination: { currentPage: 1, pageSize: 900 } });
    await dp.getList({ resource: 'unknown', pagination: { currentPage: 1, pageSize: 900 } });
    expect(fake.calls.map((call) => query(call).get('perPage'))).toEqual([
      '500',
      '500',
      '30',
      '500',
    ]);
  });

  it('an unpaginated list over the cap names the cap', async () => {
    const fake = mockFetch(json({ data: [{ id: 1, title: 'a' }], total: 31 }));
    const dp = provider(fake, { resources: [capped] });
    await expect(
      dp.getList({ resource: 'capped', pagination: { mode: 'off' } }),
    ).rejects.toMatchObject({
      code: 'too_many_records',
      message:
        '"capped" has 31 records; an unpaginated list shows at most 30. Use server-side pagination.',
    });
  });

  it('getMany never asks for more ids than one page returns', async () => {
    const fake = mockFetch(emptyList());
    const dp = provider(fake, { resources: [capped] });
    await dp.getMany({ resource: 'capped', ids: Array.from({ length: 70 }, (_, i) => i + 1) });
    expect(fake.calls).toHaveLength(3);
    for (const call of fake.calls) {
      expect(query(call).get('perPage')).toBe('30');
      const [filter] = JSON.parse(query(call).get('filters') ?? '[]');
      expect(filter.value.length).toBeLessThanOrEqual(30);
    }
    expect(chunkIds([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('exportCsvUrl', () => {
  it('serializes the table state like the list, without pagination', () => {
    const dp = provider(mockFetch(emptyList()));
    const url = new URL(
      dp.exportCsvUrl({
        resource: 'customers',
        sorters: [
          { field: 'name', order: 'desc' },
          { field: 'secret', order: 'asc' },
        ],
        filters: [
          { field: '$search', operator: 'contains', value: 'ada lovelace' },
          { field: 'email', operator: 'contains', value: '@example.com' },
        ],
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(`${API}/customers/export/csv`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      sort: '-name',
      search: 'ada lovelace',
      filters: JSON.stringify([{ field: 'email', operator: 'contains', value: '@example.com' }]),
    });
    expect(dp.exportCsvUrl({ resource: 'customers' })).toBe(`${API}/customers/export/csv`);
  });

  it('exportCsv needs a browser (no document on the server)', async () => {
    const dp = provider(mockFetch(emptyList()));
    await expect(dp.exportCsv({ resource: 'customers' })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });
});
