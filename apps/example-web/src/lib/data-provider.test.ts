import type { CrudFilter } from '@refinedev/core';
import { describe, expect, it, vi } from 'vitest';
import { createDataProvider, listQuery } from './data-provider';

const API = 'http://api.test/api/admin';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function setup(status = 200, body: unknown = {}) {
  const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(status, body));
  return { fetcher, provider: createDataProvider(`${API}/`, fetcher) };
}

describe('listQuery', () => {
  it('maps pagination, sorters, search and filters to the protocol', () => {
    const filters: CrudFilter[] = [
      { field: 'q', operator: 'contains', value: '  ada ' },
      { field: 'email', operator: 'contains', value: '.org' },
      { field: 'name', operator: 'eq', value: '' },
      { field: 'createdAt', operator: 'between', value: [undefined, undefined] },
      { field: 'phone', operator: 'null', value: true },
      {
        operator: 'or',
        value: [
          { field: 'name', operator: 'startswith', value: 'a' },
          { field: 'name', operator: 'eq', value: undefined },
        ],
      },
      { key: 'empty', operator: 'and', value: [{ field: 'x', operator: 'eq', value: null }] },
    ];
    const query = listQuery({
      pagination: { currentPage: 3, pageSize: 25 },
      sorters: [
        { field: 'createdAt', order: 'desc' },
        { field: 'name', order: 'asc' },
      ],
      filters,
    });
    expect(Object.fromEntries(query)).toEqual({
      page: '3',
      perPage: '25',
      sort: '-createdAt,name',
      search: 'ada',
      filters: JSON.stringify([
        { field: 'email', operator: 'contains', value: '.org' },
        { field: 'phone', operator: 'null', value: true },
        { operator: 'or', value: [{ field: 'name', operator: 'startswith', value: 'a' }] },
      ]),
    });
  });

  it('omits pagination when it is off and everything else when empty', () => {
    expect(listQuery({ pagination: { mode: 'off' } }).toString()).toBe('');
  });
});

describe('createDataProvider', () => {
  it('getList → GET /resource?… and returns { data, total }', async () => {
    const { fetcher, provider } = setup(200, { data: [{ id: 1 }], total: 1 });
    await expect(
      provider.getList({ resource: 'customers', pagination: { currentPage: 1, pageSize: 10 } }),
    ).resolves.toEqual({ data: [{ id: 1 }], total: 1 });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${API}/customers?page=1&perPage=10`);
  });

  it('getOne / create / update / deleteOne use the REST routes', async () => {
    const { fetcher, provider } = setup(200, { id: 7 });
    await provider.getOne({ resource: 'customers', id: 7 });
    await provider.create({ resource: 'customers', variables: { name: 'A' } });
    await provider.update({ resource: 'customers', id: 7, variables: { name: 'B' } });
    await provider.deleteOne({ resource: 'customers', id: 7 });
    expect(
      fetcher.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url, init?.body]),
    ).toEqual([
      ['GET', `${API}/customers/7`, undefined],
      ['POST', `${API}/customers`, '{"name":"A"}'],
      ['PATCH', `${API}/customers/7`, '{"name":"B"}'],
      ['DELETE', `${API}/customers/7`, undefined],
    ]);
  });

  it('deleteMany → POST /resource/bulk/delete { ids }', async () => {
    const { fetcher, provider } = setup(200, { count: 2 });
    const result = await provider.deleteMany?.({ resource: 'customers', ids: [1, 2] });
    expect(result).toEqual({ data: [{ id: 1 }, { id: 2 }] });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${API}/customers/bulk/delete`);
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe('{"ids":[1,2]}');
  });

  it('rejects with a Refine HttpError carrying the field errors', async () => {
    const body = {
      statusCode: 422,
      message: 'Validation failed',
      errors: { email: ['Has already been taken'] },
    };
    const { provider } = setup(422, body);
    await expect(
      provider.create({ resource: 'customers', variables: { email: 'x@y.z' } }),
    ).rejects.toEqual(body);
  });

  it('maps errors without a JSON body and network failures', async () => {
    const { provider } = setup(502, null);
    await expect(provider.getOne({ resource: 'customers', id: 1 })).rejects.toMatchObject({
      statusCode: 502,
    });
    const offline = createDataProvider(API, async () => {
      throw new TypeError('fetch failed');
    });
    await expect(offline.getOne({ resource: 'customers', id: 1 })).rejects.toEqual({
      statusCode: 0,
      message: 'Network error: the API could not be reached',
    });
  });
});
