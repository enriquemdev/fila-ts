import { describe, expect, it } from 'vitest';
import { deriveWhitelist } from '../resource/whitelist.ts';
import { people } from '../test/fixtures.ts';
import {
  asciiFilename,
  contentDisposition,
  exportFilename,
  filenameFromContentDisposition,
  parseExportQuery,
  serializeExportQuery,
} from './export.ts';
import { parseListQuery } from './query-string.ts';

const whitelist = deriveWhitelist(people);

describe('export query (docs/protocol.md §20.1)', () => {
  it('parses exactly what the list parses, without pagination', () => {
    const params = new URLSearchParams({
      sort: '-name',
      search: 'ada',
      filters: JSON.stringify([{ field: 'status', operator: 'eq', value: 'active' }]),
    });
    const exported = parseExportQuery(params, whitelist);
    const listed = parseListQuery(params, whitelist);
    expect(exported.ok && listed.ok).toBe(true);
    if (!exported.ok || !listed.ok) return;
    const { page: _p, perPage: _pp, ...rest } = listed.value;
    expect(exported.value).toEqual(rest);
    expect(exported.value).not.toHaveProperty('page');
  });

  it('rejects page and perPage (an export has no pages), with the list errors too', () => {
    const result = parseExportQuery(
      new URLSearchParams({ page: '1', perPage: '10', sort: 'nope' }),
      whitelist,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.statusCode).toBe(400);
    expect(result.error.code).toBe('invalid_query');
    expect(Object.keys(result.error.errors ?? {})).toEqual(['page', 'perPage', 'sort']);
    expect(result.error.message).toBe('Invalid query: An export has no pagination');
  });

  it('rejects unknown and repeated parameters like the list', () => {
    const unknown = parseExportQuery(new URLSearchParams({ q: 'x' }), whitelist);
    expect(!unknown.ok && unknown.error.errors?.q).toBeTruthy();
    const repeated = parseExportQuery(new URLSearchParams('sort=name&sort=-name'), whitelist);
    expect(!repeated.ok && repeated.error.errors?.sort).toEqual(['Must appear at most once']);
    const object = parseExportQuery({ page: '2' }, whitelist);
    expect(!object.ok && object.error.errors?.page).toBeTruthy();
    expect(parseExportQuery({ page: undefined }, whitelist).ok).toBe(true);
  });

  it('serializes without page and perPage', () => {
    const params = serializeExportQuery({
      sort: [{ field: 'name', order: 'desc' }],
      search: ' ada ',
      filters: [],
      ...({ page: 3, perPage: 50 } as object),
    });
    expect(params.toString()).toBe('sort=-name&search=ada');
  });
});

describe('export file name and Content-Disposition (§20.7)', () => {
  const date = new Date('2026-12-07T09:05:03.123Z');

  it('stamps the UTC time', () => {
    expect(exportFilename('orders', date)).toBe('orders-2026-12-07T09-05-03Z.csv');
  });

  it('keeps only safe ASCII in filename= and the full name in filename*', () => {
    const header = contentDisposition('pedidos "año" 2026\r\n/../x.csv');
    expect(header).toBe(
      `attachment; filename="pedidos_a_o_2026_.._x.csv"; filename*=UTF-8''pedidos%20%22a%C3%B1o%22%202026%0D%0A%2F..%2Fx.csv`,
    );
    expect(header).not.toMatch(/[\r\n]/);
    expect(asciiFilename('...')).toBe('export.csv');
    expect(contentDisposition("it's (1)*.csv")).toContain(
      `filename*=UTF-8''it%27s%20%281%29%2A.csv`,
    );
  });

  it('reads the file name back on the client, never a path', () => {
    expect(filenameFromContentDisposition(contentDisposition('año.csv'))).toBe('año.csv');
    expect(filenameFromContentDisposition('attachment; filename="plain.csv"')).toBe('plain.csv');
    expect(filenameFromContentDisposition('attachment; filename=bare.csv')).toBe('bare.csv');
    expect(
      filenameFromContentDisposition(`attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd`),
    ).toBe('passwd');
    expect(filenameFromContentDisposition('attachment; filename=".."')).toBeUndefined();
    expect(filenameFromContentDisposition(null)).toBeUndefined();
    expect(filenameFromContentDisposition(`attachment; filename*=UTF-8''%E0%A4%A`)).toBeUndefined();
  });
});
