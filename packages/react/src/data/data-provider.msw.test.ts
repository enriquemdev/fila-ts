import {
  defineResource,
  deriveWhitelist,
  MAX_IN_VALUES,
  MAX_PER_PAGE,
  MAX_STRING_LENGTH,
  type OptionsResponse,
  parseListQuery,
  uuidId,
} from '@fila-ts/core';
import type { UseCustomProps } from '@refinedev/core';
import { delay, HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createFilaDataProvider,
  type FilaDataProviderOptions,
  GET_MANY_MAX_CONCURRENCY,
} from './data-provider.ts';
import { type FilaHttpError, getFormErrors, isFilaHttpError } from './errors.ts';
import { fetchRelationOptions, relationOptionsParams } from './relation-options.ts';

const API = 'http://msw.fila.test/api/admin';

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

const invoices = defineResource('invoices', {
  model: 'Invoice',
  id: uuidId(),
  recordTitle: 'code',
  schema: z.object({
    id: z.string().uuid(),
    code: z.string(),
  }),
  input: z.object({ code: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'code', sortable: true }],
    search: ['code'],
  },
  form: { fields: [{ type: 'text', name: 'code' }] },
});

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function createProvider(options: Partial<FilaDataProviderOptions> = {}) {
  // Deliberately omits `fetch`: every call goes through global `fetch` intercepted by MSW.
  return createFilaDataProvider({
    apiUrl: API,
    resources: [customers, invoices],
    ...options,
  });
}

describe('MSW end-to-end provider methods (real fetch Request/Response)', () => {
  it('getList sends protocol query, headers and parses { data, total }', async () => {
    let seenRequest:
      | { url: URL; accept: string | null; contentType: string | null; auth: string | null }
      | undefined;
    server.use(
      http.get(`${API}/customers`, ({ request }) => {
        seenRequest = {
          url: new URL(request.url),
          accept: request.headers.get('accept'),
          contentType: request.headers.get('content-type'),
          auth: request.headers.get('authorization'),
        };
        return HttpResponse.json({
          data: [{ id: 1, name: 'Ada', email: 'ada@example.com' }],
          total: 42,
        });
      }),
    );

    const dp = createProvider({ headers: () => ({ authorization: 'Bearer msw-token' }) });
    const result = await dp.getList({
      resource: 'customers',
      pagination: { currentPage: 2, pageSize: 25, mode: 'server' },
      sorters: [
        { field: 'createdAt', order: 'desc' },
        { field: 'name', order: 'asc' },
      ],
      filters: [
        { field: '$search', operator: 'contains', value: 'ada\u0000 lovelace' },
        { field: 'email', operator: 'contains', value: '@example.com' },
      ],
    });

    expect(result).toEqual({
      data: [{ id: 1, name: 'Ada', email: 'ada@example.com' }],
      total: 42,
    });
    expect(seenRequest?.accept).toBe('application/json');
    expect(seenRequest?.contentType).toBeNull();
    expect(seenRequest?.auth).toBe('Bearer msw-token');
    expect(seenRequest?.url.searchParams.get('page')).toBe('2');
    expect(seenRequest?.url.searchParams.get('perPage')).toBe('25');
    expect(seenRequest?.url.searchParams.get('sort')).toBe('-createdAt,name');
    expect(seenRequest?.url.searchParams.get('search')).toBe('ada lovelace');
    expect(
      parseListQuery(
        seenRequest?.url.searchParams ?? new URLSearchParams(),
        deriveWhitelist(customers),
      ).ok,
    ).toBe(true);
  });

  it('getList with off/client pagination fails with too_many_records when total exceeds page', async () => {
    server.use(
      http.get(`${API}/customers`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        expect(params.get('page')).toBe('1');
        expect(params.get('perPage')).toBe(String(MAX_PER_PAGE));
        return HttpResponse.json({
          data: Array.from({ length: MAX_PER_PAGE }, (_, i) => ({ id: i + 1 })),
          total: MAX_PER_PAGE + 1,
        });
      }),
    );

    await expect(
      createProvider().getList({ resource: 'customers', pagination: { mode: 'off' } }),
    ).rejects.toMatchObject({ statusCode: 0, code: 'too_many_records' });
  });

  it('getOne GETs an encoded id, maps 404 protocol error and refuses dot segments (N3)', async () => {
    server.use(
      http.get(`${API}/customers/:id`, ({ params, request }) => {
        expect(request.headers.get('accept')).toBe('application/json');
        if (params.id === '999') {
          return HttpResponse.json(
            { statusCode: 404, code: 'not_found', message: 'Customer not found' },
            { status: 404 },
          );
        }
        return HttpResponse.json({ id: params.id, name: 'Ada' });
      }),
    );

    const dp = createProvider();
    const ok = await dp.getOne({ resource: 'customers', id: 'a/b' });
    expect(ok).toEqual({ data: { id: 'a/b', name: 'Ada' } });

    await expect(dp.getOne({ resource: 'customers', id: 999 })).rejects.toEqual({
      statusCode: 404,
      code: 'not_found',
      message: 'Customer not found',
    });

    for (const badId of ['', '.', '..']) {
      await expect(dp.getOne({ resource: 'customers', id: badId })).rejects.toMatchObject({
        statusCode: 0,
        code: 'invalid_request',
      });
    }
  });

  it('getMany chunks ids, bounds concurrency (N2), reorders and canonicalizes UUIDs (N6)', async () => {
    let active = 0;
    let peak = 0;
    let requests = 0;

    server.use(
      http.get(`${API}/customers`, async ({ request }) => {
        requests++;
        active++;
        peak = Math.max(peak, active);
        await delay(10);
        const filters = JSON.parse(new URL(request.url).searchParams.get('filters') ?? '[]');
        const chunk: number[] = filters[0].value;
        active--;
        const data = chunk
          .filter((id) => id !== 13)
          .map((id) => ({ id, name: `C${id}` }))
          .reverse();
        return HttpResponse.json({ data, total: data.length });
      }),
      http.get(`${API}/invoices`, ({ request }) => {
        const filters = JSON.parse(new URL(request.url).searchParams.get('filters') ?? '[]');
        const chunk: string[] = filters[0].value;
        // Server always returns canonical lowercase UUIDs.
        const data = chunk.map((id) => ({ id: id.toLowerCase(), code: 'INV-1' }));
        return HttpResponse.json({ data, total: data.length });
      }),
    );

    const dp = createProvider();
    // 6 chunks (550 ids) exercises the concurrency cap (4).
    const ids = Array.from({ length: 5 * MAX_IN_VALUES + 50 }, (_, i) => i + 1);
    const { data } = await dp.getMany({ resource: 'customers', ids });
    expect(requests).toBe(6);
    expect(peak).toBeLessThanOrEqual(GET_MANY_MAX_CONCURRENCY);
    expect(data.map((r) => r.id)).toEqual(ids.filter((id) => id !== 13));

    // N6: uppercase UUID requested matches lowercase UUID returned by server, and deduplicates.
    const upper = '550E8400-E29B-41D4-A716-446655440000';
    const lower = upper.toLowerCase();
    const uuidResult = await dp.getMany({ resource: 'invoices', ids: [upper, lower] });
    expect(uuidResult.data).toEqual([{ id: lower, code: 'INV-1' }]);
  });

  it('create POSTs JSON, reads 201 record and preserves 422 errors + _form', async () => {
    server.use(
      http.post(`${API}/customers`, async ({ request }) => {
        expect(request.headers.get('content-type')).toBe('application/json');
        expect(request.headers.get('accept')).toBe('application/json');
        const body = (await request.json()) as { name?: string; email?: string };
        if (body.email === 'taken@example.com') {
          return HttpResponse.json(
            {
              statusCode: 422,
              code: 'unique',
              message: 'Validation failed',
              errors: {
                email: ['Email already exists'],
                _form: ['Account limit reached'],
              },
            },
            { status: 422 },
          );
        }
        return HttpResponse.json({ id: 10, ...body }, { status: 201 });
      }),
    );

    const dp = createProvider();
    const created = await dp.create({
      resource: 'customers',
      variables: { name: 'Grace', email: 'grace@example.com' },
    });
    expect(created).toEqual({
      data: { id: 10, name: 'Grace', email: 'grace@example.com' },
    });

    const err = await dp
      .create({
        resource: 'customers',
        variables: { name: 'Grace', email: 'taken@example.com' },
      })
      .catch((e: unknown) => e);
    expect(err).toEqual({
      statusCode: 422,
      code: 'unique',
      message: 'Validation failed',
      errors: {
        email: ['Email already exists'],
        _form: ['Account limit reached'],
      },
    });
    expect(getFormErrors(err, ['name', 'email'])).toEqual({
      fieldErrors: { email: ['Email already exists'] },
      formErrors: ['Account limit reached'],
    });
  });

  it('update PATCHes partial JSON body and returns updated record', async () => {
    server.use(
      http.patch(`${API}/customers/:id`, async ({ params, request }) => {
        expect(request.headers.get('content-type')).toBe('application/json');
        const body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: Number(params.id), ...body });
      }),
    );

    const updated = await createProvider().update({
      resource: 'customers',
      id: 7,
      variables: { name: 'Grace Hopper' },
    });
    expect(updated).toEqual({ data: { id: 7, name: 'Grace Hopper' } });
  });

  it('deleteOne DELETEs without a body and maps 409 conflict', async () => {
    server.use(
      http.delete(`${API}/customers/:id`, ({ params, request }) => {
        expect(request.headers.get('content-type')).toBeNull();
        if (params.id === '99') {
          return HttpResponse.json(
            { statusCode: 409, code: 'conflict', message: 'Customer has orders' },
            { status: 409 },
          );
        }
        return HttpResponse.json({ id: Number(params.id), name: 'Deleted' });
      }),
    );

    const dp = createProvider();
    expect(await dp.deleteOne({ resource: 'customers', id: 7 })).toEqual({
      data: { id: 7, name: 'Deleted' },
    });
    await expect(dp.deleteOne({ resource: 'customers', id: 99 })).rejects.toEqual({
      statusCode: 409,
      code: 'conflict',
      message: 'Customer has orders',
    });
  });

  it('deleteMany POSTs bulk/delete and returns both data and actual count (N9)', async () => {
    server.use(
      http.post(`${API}/customers/bulk/delete`, async ({ request }) => {
        expect(request.headers.get('content-type')).toBe('application/json');
        const body = (await request.json()) as { ids: number[] };
        expect(body).toEqual({ ids: [1, 2, 3] });
        return HttpResponse.json({ count: 2 });
      }),
    );

    const result = await createProvider().deleteMany({ resource: 'customers', ids: [1, 2, 3] });
    expect(result).toEqual({
      data: [{ id: 1 }, { id: 2 }, { id: 3 }],
      count: 2,
    });
  });

  it('custom sends query, payload, headers, ignores meta.headers (B1) and refuses GET body (N4)', async () => {
    let seenHeaders:
      | { auth: string | null; action: string | null; accept: string | null }
      | undefined;
    let seenUrl = '';
    let seenBody: unknown;

    server.use(
      http.post(`${API}/orders/actions/archive`, async ({ request }) => {
        seenUrl = request.url;
        seenHeaders = {
          auth: request.headers.get('authorization'),
          action: request.headers.get('x-action'),
          accept: request.headers.get('accept'),
        };
        seenBody = await request.json();
        return HttpResponse.json({ archived: 2 });
      }),
    );

    const dp = createProvider({ headers: { authorization: 'Bearer host-token' } });
    const response = await dp.custom({
      url: 'orders/actions/archive',
      method: 'post',
      query: { dryRun: false, tags: ['urgent', 'vip'] },
      payload: { ids: [1, 2] },
      headers: { 'x-action': 'archive' },
      sorters: [
        { field: 'a', order: 'asc' },
        { field: 'b', order: 'desc' },
        { field: 'c', order: 'asc' },
        { field: 'd', order: 'asc' }, // capped to 3
      ],
      meta: { headers: { authorization: 'Bearer attacker', accept: 'text/plain' } },
    });

    expect(response).toEqual({ data: { archived: 2 } });
    expect(seenBody).toEqual({ ids: [1, 2] });
    expect(seenHeaders).toEqual({
      auth: 'Bearer host-token',
      action: 'archive',
      accept: 'application/json',
    });
    const url = new URL(seenUrl);
    expect(url.searchParams.get('dryRun')).toBe('false');
    expect(url.searchParams.getAll('tags')).toEqual(['urgent', 'vip']);
    expect(url.searchParams.get('sort')).toBe('a,-b,c');

    // N4: GET with payload fails as invalid_request before fetch (MSW never receives it).
    await expect(
      dp.custom({ url: 'orders/options/customer', method: 'get', payload: { bad: true } }),
    ).rejects.toMatchObject({ statusCode: 0, code: 'invalid_request' });
  });

  it('relation options go over real fetch: search sanitized, repeated ids chunked by MAX_IN_VALUES, ids: [] makes zero calls', async () => {
    const receivedUrls: string[] = [];
    server.use(
      http.get(`${API}/orders/options/customer`, ({ request }) => {
        receivedUrls.push(request.url);
        const params = new URL(request.url).searchParams;
        const idsParams = params.getAll('ids');
        if (idsParams.length > 0) {
          const ids = idsParams.filter((id) => id !== '12');
          return HttpResponse.json({
            data: ids.reverse().map((id) => ({ value: Number(id), label: `Customer #${id}` })),
          });
        }
        return HttpResponse.json({
          data: [{ value: 1, label: `Match:${params.get('search') ?? ''}` }],
        });
      }),
    );

    const dp = createProvider();

    // Empty ids: zero network requests.
    expect(relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [] })).toBeNull();
    expect(
      await fetchRelationOptions(dp, { resource: 'orders', relation: 'customer', ids: [] }),
    ).toEqual([]);
    expect(receivedUrls).toHaveLength(0);

    // Search with NUL and > MAX_STRING_LENGTH code points.
    const emojiSearch = `${'😀'.repeat(MAX_STRING_LENGTH + 3)}\u0000`;
    const searched = await fetchRelationOptions(dp, {
      resource: 'orders',
      relation: 'customer',
      search: emojiSearch,
    });
    expect(searched).toEqual([{ value: 1, label: `Match:${'😀'.repeat(MAX_STRING_LENGTH)}` }]);

    // > MAX_IN_VALUES ids: chunked and reordered, each id as its own `ids` parameter.
    const ids = Array.from({ length: MAX_IN_VALUES + 5 }, (_, i) => i + 1);
    const byIds = await fetchRelationOptions(dp, {
      resource: 'orders',
      relation: 'customer',
      ids,
    });
    expect(receivedUrls).toHaveLength(3); // 1 search + 2 id chunks
    expect(new URL(receivedUrls[1] ?? '').searchParams.getAll('ids')).toHaveLength(MAX_IN_VALUES);
    expect(new URL(receivedUrls[2] ?? '').searchParams.getAll('ids')).toHaveLength(5);
    expect(byIds.map((o) => o.value)).toEqual(ids.filter((id) => id !== 12));

    // Type-level check: WP1.6's `useCustom` pattern compiles cleanly with `relationOptionsParams`.
    const params = relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [1, 2] });
    const customProps: UseCustomProps<
      OptionsResponse,
      FilaHttpError,
      Record<string, string | string[]>,
      unknown,
      OptionsResponse
    > = {
      url: params?.url ?? '',
      method: 'get',
      config: params ? { query: params.query } : undefined,
      queryOptions: { enabled: params !== null },
    };
    expect(customProps.queryOptions?.enabled).toBe(true);
  });

  it('maps protocol errors, non-protocol HTML, network failures, aborts and throwing headers (N1, N5)', async () => {
    server.use(
      http.get(`${API}/customers/400`, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            code: 'invalid_query',
            message: 'Invalid query: bad sort',
            errors: { sort: ['Bad sort'] },
          },
          { status: 400 },
        ),
      ),
      http.get(`${API}/customers/401`, () =>
        HttpResponse.json(
          { statusCode: 401, code: 'unauthorized', message: 'Sign in required' },
          { status: 401 },
        ),
      ),
      http.get(`${API}/customers/403`, () =>
        HttpResponse.json(
          { statusCode: 403, code: 'forbidden', message: 'Forbidden' },
          { status: 403 },
        ),
      ),
      http.get(`${API}/customers/500`, () =>
        HttpResponse.json(
          { statusCode: 500, code: 'internal', message: 'Internal error' },
          { status: 500 },
        ),
      ),
      http.get(`${API}/customers/502`, () =>
        HttpResponse.html('<html>Upstream 10.0.0.5 down</html>', { status: 502 }),
      ),
      http.get(`${API}/customers/network`, () => HttpResponse.error()),
      http.get(`${API}/customers/slow`, async () => {
        await delay(500);
        return HttpResponse.json({ id: 1 });
      }),
      http.get(`${API}/customers/broken-stream`, () => {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"id":'));
            controller.error(new TypeError('connection reset'));
          },
        });
        return new HttpResponse(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const dp = createProvider();

    await expect(dp.getOne({ resource: 'customers', id: 400 })).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_query',
      errors: { sort: ['Bad sort'] },
    });
    await expect(dp.getOne({ resource: 'customers', id: 401 })).rejects.toMatchObject({
      statusCode: 401,
      code: 'unauthorized',
    });
    await expect(dp.getOne({ resource: 'customers', id: 403 })).rejects.toMatchObject({
      statusCode: 403,
      code: 'forbidden',
    });
    await expect(dp.getOne({ resource: 'customers', id: 500 })).rejects.toMatchObject({
      statusCode: 500,
      code: 'internal',
    });
    await expect(dp.getOne({ resource: 'customers', id: 502 })).rejects.toEqual({
      statusCode: 502,
      message: 'The server could not complete the request',
    });
    await expect(dp.getOne({ resource: 'customers', id: 'network' })).rejects.toMatchObject({
      statusCode: 0,
      code: 'network',
    });

    // Real AbortController cancellation stays an AbortError.
    const controller = new AbortController();
    const pending = dp.getOne({
      resource: 'customers',
      id: 'slow',
      meta: { signal: controller.signal },
    });
    controller.abort();
    const abortErr = await pending.catch((e: unknown) => e);
    expect((abortErr as { name?: string })?.name).toBe('AbortError');

    // N5: mid-body stream drop on 2xx becomes retryable `network` error, not `invalid_response`.
    await expect(dp.getOne({ resource: 'customers', id: 'broken-stream' })).rejects.toMatchObject({
      statusCode: 0,
      code: 'network',
    });

    // N1: throwing `headers()` is wrapped as a FilaHttpError.
    const failingHeadersDp = createProvider({
      headers: async () => {
        throw new Error('token refresh failed');
      },
    });
    const headerErr = await failingHeadersDp
      .getOne({ resource: 'customers', id: 1 })
      .catch((e: unknown) => e);
    expect(isFilaHttpError(headerErr)).toBe(true);
    expect(headerErr).toMatchObject({ statusCode: 0, code: 'network' });

    // N1: if `headers()` throws a FilaHttpError (e.g. 401), it is preserved as-is.
    const authHeaderDp = createProvider({
      headers: async () => {
        throw { statusCode: 401, code: 'unauthorized', message: 'Session expired' };
      },
    });
    await expect(authHeaderDp.getOne({ resource: 'customers', id: 1 })).rejects.toEqual({
      statusCode: 401,
      code: 'unauthorized',
      message: 'Session expired',
    });
  });
});
