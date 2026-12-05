import { MAX_OPTIONS, MAX_STRING_LENGTH, protocolString } from '@fila-ts/core';
import { describe, expect, it, vi } from 'vitest';
import { createFilaDataProvider } from './data-provider.ts';
import { fetchRelationOptions, relationOptionsParams } from './relation-options.ts';

describe('I4: relationOptionsParams hardening', () => {
  it('returns null for ids: [] so callers explicitly disable the query and send nothing', () => {
    expect(relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [] })).toBeNull();
  });

  it('still rejects ids: [] combined with search as invalid_request', () => {
    expect(() =>
      relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [], search: 'ada' }),
    ).toThrow(expect.objectContaining({ statusCode: 0, code: 'invalid_request' }));
  });

  it('bounds search to MAX_STRING_LENGTH Unicode code points (not UTF-16 units)', () => {
    const exactEmoji = '😀'.repeat(MAX_STRING_LENGTH); // 255 code points, 510 UTF-16 units
    const exactParams = relationOptionsParams({
      resource: 'orders',
      relation: 'customer',
      search: exactEmoji,
    });
    expect(exactParams).not.toBeNull();
    expect(exactParams?.query.search).toBe(exactEmoji);
    expect(protocolString().safeParse(exactParams?.query.search).success).toBe(true);

    const tooManyEmoji = '😀'.repeat(MAX_STRING_LENGTH + 10);
    const boundedParams = relationOptionsParams({
      resource: 'orders',
      relation: 'customer',
      search: tooManyEmoji,
    });
    expect(boundedParams?.query.search).toBe(exactEmoji);
    expect(protocolString().safeParse(boundedParams?.query.search).success).toBe(true);

    const longAscii = `${'a'.repeat(MAX_STRING_LENGTH - 2)}  extra words`;
    const trimmedAfterSlice = relationOptionsParams({
      resource: 'orders',
      relation: 'customer',
      search: longAscii,
    });
    expect(trimmedAfterSlice?.query.search).toBe('a'.repeat(MAX_STRING_LENGTH - 2));
  });

  it('strips NUL characters from search', () => {
    expect(
      relationOptionsParams({
        resource: 'orders',
        relation: 'customer',
        search: '  ada\u0000lovelace  ',
      }),
    ).toEqual({
      url: 'orders/options/customer',
      method: 'get',
      query: { search: 'adalovelace' },
    });

    expect(
      relationOptionsParams({
        resource: 'orders',
        relation: 'customer',
        search: '\u0000   \u0000',
      }),
    ).toEqual({
      url: 'orders/options/customer',
      method: 'get',
      query: {},
    });

    // NULs are stripped before applying the code-point cap.
    expect(
      relationOptionsParams({
        resource: 'orders',
        relation: 'customer',
        search: `${'\u0000'.repeat(MAX_STRING_LENGTH + 50)}ada`,
      }),
    ).toEqual({
      url: 'orders/options/customer',
      method: 'get',
      query: { search: 'ada' },
    });
  });

  it('rejects > MAX_OPTIONS ids and dot/empty path segments', () => {
    const tooMany = Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => i + 1);
    expect(() =>
      relationOptionsParams({ resource: 'orders', relation: 'customer', ids: tooMany }),
    ).toThrow(expect.objectContaining({ code: 'invalid_request' }));

    for (const bad of ['', '.', '..']) {
      expect(() => relationOptionsParams({ resource: bad, relation: 'customer' })).toThrow(
        expect.objectContaining({ code: 'invalid_request' }),
      );
      expect(() => relationOptionsParams({ resource: 'orders', relation: bad })).toThrow(
        expect.objectContaining({ code: 'invalid_request' }),
      );
    }
  });

  it('fetchRelationOptions sends zero requests for ids: [] and rejects ids + search together', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      fetch: fetchMock,
    });

    expect(
      await fetchRelationOptions(dp, { resource: 'orders', relation: 'customer', ids: [] }),
    ).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      fetchRelationOptions(dp, {
        resource: 'orders',
        relation: 'customer',
        ids: [],
        search: 'ada',
      }),
    ).rejects.toMatchObject({ statusCode: 0, code: 'invalid_request' });
  });
});
