import { describe, expect, it } from 'vitest';
import type { FilaErrorBody } from './errors.ts';
import { type IdCodec, intId, stringId, uuidId } from './ids.ts';
import { MAX_IN_VALUES, MAX_SEARCH_TERMS, MAX_STRING_LENGTH } from './limits.ts';
import {
  type ParsedOptionsQuery,
  parseOptionsQuery,
  serializeOptionsQuery,
} from './options-query.ts';
import type { QueryParams } from './query-string.ts';

const int: IdCodec = intId();

function parse(
  params: QueryParams | string,
  codec = int,
  splitTerms?: boolean,
): ParsedOptionsQuery {
  const result = parseOptionsQuery(
    typeof params === 'string' ? new URLSearchParams(params) : params,
    codec,
    splitTerms === undefined ? {} : { splitTerms },
  );
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.value;
}

function fail(params: QueryParams | string, codec = int): FilaErrorBody {
  const result = parseOptionsQuery(
    typeof params === 'string' ? new URLSearchParams(params) : params,
    codec,
  );
  if (result.ok) throw new Error(`expected an error, got ${JSON.stringify(result.value)}`);
  return result.error;
}

describe('parseOptionsQuery', () => {
  it('without parameters lists the first options', () => {
    expect(parse('')).toEqual({ searchTerms: [] });
    expect(parse('search=&ids=')).toEqual({ searchTerms: [] });
  });

  it('a blank search is absent, also next to ids (WP1.2 review N1)', () => {
    expect(parse('search=%20%20&ids=1')).toEqual({ searchTerms: [], ids: [1] });
    expect(parse('search=&ids=1')).toEqual({ searchTerms: [], ids: [1] });
  });

  it('search: trimmed, split into unique terms (or one term)', () => {
    expect(parse('search=%20Ada%20%20love%20ada%20')).toEqual({
      search: 'Ada  love ada',
      searchTerms: ['Ada', 'love'],
    });
    expect(parse('search=ada%20love', int, false).searchTerms).toEqual(['ada love']);
    expect(parse({ search: 'x' })).toEqual({ search: 'x', searchTerms: ['x'] });
  });

  it('search: limits and NUL → 400', () => {
    expect(fail(`search=${'a'.repeat(MAX_STRING_LENGTH + 1)}`).errors?.search).toHaveLength(1);
    expect(fail('search=a%00b').errors?.search).toHaveLength(1);
    const many = Array.from({ length: MAX_SEARCH_TERMS + 1 }, (_, i) => `t${i}`).join(' ');
    expect(fail(new URLSearchParams({ search: many })).errors?.search).toEqual([
      `At most ${MAX_SEARCH_TERMS} search terms are allowed`,
    ]);
    expect(fail('search=a&search=b').errors?.search).toEqual(['Must appear at most once']);
  });

  it('ids: repeated parameter, canonical spelling of the codec, de-duplicated', () => {
    expect(parse('ids=3&ids=7&ids=3')).toEqual({ searchTerms: [], ids: [3, 7] });
    expect(parse({ ids: ['1', '2'] }).ids).toEqual([1, 2]);
    expect(parse({ ids: '5' }).ids).toEqual([5]);
    // A comma is part of a string id, never a separator.
    expect(parse('ids=a%2Cb&ids=c', stringId()).ids).toEqual(['a,b', 'c']);
    expect(parse('ids=0F8FAD5B-D9CB-469F-A165-70867728950E', uuidId()).ids).toEqual([
      '0f8fad5b-d9cb-469f-a165-70867728950e',
    ]);
  });

  it('ids: anything but the canonical spelling → 400 per id', () => {
    const error = fail('ids=1&ids=007&ids=1,2&ids=x');
    expect(error).toMatchObject({ statusCode: 400, code: 'invalid_query' });
    expect(Object.keys(error.errors ?? {})).toEqual(['ids.1', 'ids.2', 'ids.3']);
    expect(fail('ids=%201', stringId()).errors?.['ids.0']).toHaveLength(1);
  });

  it(`ids: at most MAX_IN_VALUES (${MAX_IN_VALUES})`, () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `ids=${i + 1}`).join('&');
    expect(parse(ids(MAX_IN_VALUES)).ids).toHaveLength(MAX_IN_VALUES);
    expect(fail(ids(MAX_IN_VALUES + 1)).errors?.ids).toEqual([
      `At most ${MAX_IN_VALUES} ids are allowed`,
    ]);
  });

  it('search and ids together, unknown parameters and non-strings → 400', () => {
    expect(fail('search=a&ids=1').errors?.ids).toEqual(['`search` and `ids` cannot be combined']);
    expect(fail('page=2').errors?.page).toHaveLength(1);
    expect(fail('__proto__=1').errors).toHaveProperty('__proto__');
    expect(fail({ search: { a: 1 } }).errors?.search).toEqual(['Must be a string value']);
    expect(fail('ids=1&perPage=3').message).toMatch(/^Invalid query: Unknown query parameter/);
  });
});

describe('serializeOptionsQuery', () => {
  it('round-trips through parseOptionsQuery', () => {
    const params = serializeOptionsQuery({ ids: [3, 7] });
    expect(params.toString()).toBe('ids=3&ids=7');
    expect(parse(params).ids).toEqual([3, 7]);
    expect(serializeOptionsQuery({ search: '  ada ' }).toString()).toBe('search=ada');
    expect(serializeOptionsQuery({ search: ' ', ids: [] }).toString()).toBe('');
    const commas = serializeOptionsQuery({ ids: ['a,b', 'c'] });
    expect(parse(commas, stringId()).ids).toEqual(['a,b', 'c']);
  });
});
