import {
  intId,
  MAX_IN_VALUES,
  MAX_SEARCH_TERMS,
  MAX_STRING_LENGTH,
  parseOptionsQuery,
  protocolString,
  serializeOptionsQuery,
  stringId,
} from '@fila-ts/core';
import { describe, expect, it, vi } from 'vitest';
import { createFilaDataProvider, toSearchParams } from './data-provider.ts';
import { fetchRelationOptions, relationOptionsParams } from './relation-options.ts';

describe('relationOptionsParams & serializeOptionsQuery alignment (WP1.6 / WP1.3c I1)', () => {
  it('returns null for ids: [] so callers explicitly disable the query and send nothing', () => {
    expect(relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [] })).toBeNull();
  });

  it('still rejects ids: [] combined with search as invalid_request', () => {
    expect(() =>
      relationOptionsParams({ resource: 'orders', relation: 'customer', ids: [], search: 'ada' }),
    ).toThrow(expect.objectContaining({ statusCode: 0, code: 'invalid_request' }));
  });

  it('encodes repeated ids via serializeOptionsQuery (preserving commas in string ids) and passes parseOptionsQuery', () => {
    const params = relationOptionsParams({
      resource: 'orders',
      relation: 'customer',
      ids: [3, 1, 7],
    });
    expect(params).toEqual({
      url: 'orders/options/customer',
      method: 'get',
      query: { ids: ['3', '1', '7'] },
    });
    const searchParams = toSearchParams(params?.query);
    expect(searchParams.toString()).toBe('ids=3&ids=1&ids=7');
    const parsedInt = parseOptionsQuery(searchParams, intId());
    expect(parsedInt).toEqual({ ok: true, value: { searchTerms: [], ids: [3, 1, 7] } });

    // String ids containing commas never get split.
    const commaParams = relationOptionsParams({
      resource: 'orders',
      relation: 'country',
      ids: ['us,ca', 'es'],
    });
    const commaSearchParams = toSearchParams(commaParams?.query);
    expect(commaSearchParams.getAll('ids')).toEqual(['us,ca', 'es']);
    const parsedStr = parseOptionsQuery(commaSearchParams, stringId());
    expect(parsedStr).toEqual({ ok: true, value: { searchTerms: [], ids: ['us,ca', 'es'] } });
  });

  it('accepts URLSearchParams directly in custom() (including serializeOptionsQuery output)', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ data: [{ value: 1, label: 'Ada' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const dp = createFilaDataProvider({
      apiUrl: 'http://api.test/api/admin',
      fetch: fetchMock,
    });
    await dp.custom({
      url: 'orders/options/customer',
      method: 'get',
      query: serializeOptionsQuery({ ids: [1, 2, 3] }),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/admin/orders/options/customer?ids=1&ids=2&ids=3',
    );
  });

  it('caps search to MAX_SEARCH_TERMS when splitTerms is true (default) and keeps all terms when false', () => {
    const twentyWords = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ');

    const splitParams = relationOptionsParams({
      resource: 'orders',
      relation: 'customer',
      search: twentyWords,
    });
    expect(splitParams?.query.search).toBe('w0 w1 w2 w3 w4 w5 w6 w7');
    const parsedSplit = parseOptionsQuery(toSearchParams(splitParams?.query), intId(), {
      splitTerms: true,
    });
    expect(parsedSplit).toEqual({
      ok: true,
      value: {
        search: 'w0 w1 w2 w3 w4 w5 w6 w7',
        searchTerms: ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'],
      },
    });
    expect(parsedSplit.ok && parsedSplit.value.searchTerms.length).toBe(MAX_SEARCH_TERMS);

    // When target disables splitSearchTerms, all words stay as one term and parseOptionsQuery accepts it.
    const unsplitParams = relationOptionsParams({
      resource: 'orders',
      relation: 'customer',
      search: twentyWords,
      splitTerms: false,
    });
    expect(unsplitParams?.query.search).toBe(twentyWords);
    const parsedUnsplit = parseOptionsQuery(toSearchParams(unsplitParams?.query), intId(), {
      splitTerms: false,
    });
    expect(parsedUnsplit).toEqual({
      ok: true,
      value: { search: twentyWords, searchTerms: [twentyWords] },
    });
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

  it('allows up to MAX_IN_VALUES ids, rejects > MAX_IN_VALUES, empty ids, and dot/empty segments', () => {
    const maxIds = Array.from({ length: MAX_IN_VALUES }, (_, i) => i + 1);
    const okParams = relationOptionsParams({
      resource: 'orders',
      relation: 'customer',
      ids: maxIds,
    });
    expect(okParams?.query.ids).toHaveLength(MAX_IN_VALUES);

    const tooMany = Array.from({ length: MAX_IN_VALUES + 1 }, (_, i) => i + 1);
    expect(() =>
      relationOptionsParams({ resource: 'orders', relation: 'customer', ids: tooMany }),
    ).toThrow(expect.objectContaining({ code: 'invalid_request' }));

    expect(() =>
      relationOptionsParams({ resource: 'orders', relation: 'customer', ids: ['', 1] }),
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

  it('fetchRelationOptions sends zero requests for ids: [], rejects ids + search and empty ids', async () => {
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

    await expect(
      fetchRelationOptions(dp, {
        resource: 'orders',
        relation: 'customer',
        ids: ['', 1],
      }),
    ).rejects.toMatchObject({ statusCode: 0, code: 'invalid_request' });
  });
});
