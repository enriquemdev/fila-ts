import { describe, expect, it } from 'vitest';
import { deriveWhitelist } from '../resource/whitelist.ts';
import { people, tickets } from '../test/fixtures.ts';
import type { FilaErrorBody } from './errors.ts';
import { DEFAULT_PER_PAGE, MAX_FILTERS, MAX_IN_VALUES, MAX_STRING_LENGTH } from './limits.ts';
import { parseListQuery, type QueryParams, serializeListQuery } from './query-string.ts';
import type { Filter, ListQuery, ParsedListQuery } from './types.ts';

const peopleWhitelist = deriveWhitelist(people);
const ticketsWhitelist = deriveWhitelist(tickets);

function parse(params: QueryParams | string, whitelist = peopleWhitelist): ParsedListQuery {
  const result = parseListQuery(
    typeof params === 'string' ? new URLSearchParams(params) : params,
    whitelist,
  );
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.value;
}

function fail(params: QueryParams | string, whitelist = peopleWhitelist): FilaErrorBody {
  const result = parseListQuery(
    typeof params === 'string' ? new URLSearchParams(params) : params,
    whitelist,
  );
  if (result.ok) throw new Error(`expected an error, got ${JSON.stringify(result.value)}`);
  return result.error;
}

const filters = (value: unknown) => new URLSearchParams({ filters: JSON.stringify(value) });
const one = (field: string, operator: string, value?: unknown) =>
  parse(filters([{ field, operator, value }])).filters;
const rejects = (field: string, operator: string, value?: unknown) =>
  fail(filters([{ field, operator, value }]));

describe('parseListQuery · parameters', () => {
  it('applies defaults', () => {
    expect(parse('')).toEqual({
      page: 1,
      perPage: DEFAULT_PER_PAGE,
      sort: [],
      filters: [],
      searchTerms: [],
    });
  });

  it('reads a full query', () => {
    expect(parse('page=3&perPage=25&sort=-createdAt,name&search=ada')).toEqual({
      page: 3,
      perPage: 25,
      sort: [
        { field: 'createdAt', order: 'desc' },
        { field: 'name', order: 'asc' },
      ],
      filters: [],
      search: 'ada',
      searchTerms: ['ada'],
    });
  });

  it('treats empty values as absent', () => {
    expect(parse('page=&perPage=&sort=&search=&filters=')).toEqual(parse(''));
  });

  it.each([
    ['page=0', 'page'],
    ['page=-1', 'page'],
    ['page=1.5', 'page'],
    ['page=01', 'page'],
    ['page=%2B1', 'page'],
    ['page=1e2', 'page'],
    ['page=abc', 'page'],
    ['page=100001', 'page'],
    ['page=99999999999999999999999', 'page'],
    ['perPage=0', 'perPage'],
    ['perPage=101', 'perPage'],
    ['perPage=abc', 'perPage'],
    ['perPage=%2010', 'perPage'],
    ['sort=a&sort=b', 'sort'],
    ['page=1&page=1', 'page'],
    ['foo=1', 'foo'],
    ['_=123', '_'],
    ['__proto__=1', '__proto__'],
    ['constructor=1', 'constructor'],
  ])('%s → 400 on %s', (query, key) => {
    const error = fail(query);
    expect(error).toMatchObject({ statusCode: 400, code: 'invalid_query' });
    expect(error.message).toMatch(/^Invalid query: /);
    expect(Object.hasOwn(error.errors ?? {}, key)).toBe(true);
  });

  it('accepts a framework-parsed object and rejects arrays and nested values in it', () => {
    expect(parse({ page: '2', sort: 'name', search: undefined }).page).toBe(2);
    expect(parse({ page: ['2'] }).page).toBe(2);
    expect(fail({ sort: ['a', 'b'] }).errors).toHaveProperty('sort');
    expect(fail({ page: { $gt: 1 } }).errors).toHaveProperty('page');
    expect(fail({ page: 2 }).errors).toHaveProperty('page');
  });

  it('reports at most 20 problems', () => {
    const query = Array.from({ length: 30 }, (_, i) => `x${i}=1`).join('&');
    const error = fail(query);
    expect(Object.keys(error.errors ?? {})).toHaveLength(20);
    expect(error.message).toMatch(/and 10 more problems/);
  });
});

describe('parseListQuery · sort', () => {
  it('accepts sortable fields and relation paths', () => {
    expect(parse('sort=-score,balance').sort).toEqual([
      { field: 'score', order: 'desc' },
      { field: 'balance', order: 'asc' },
    ]);
    expect(parse('sort=-assignee.name', ticketsWhitelist).sort).toEqual([
      { field: 'assignee.name', order: 'desc' },
    ]);
  });

  it.each([
    ['--name', /Invalid sort key/],
    ['name;drop table', /Invalid sort key/],
    ['name,,email', /Invalid sort key/],
    ['name,', /Invalid sort key/],
    [' name', /Invalid sort key/],
    ['a.b.c', /Invalid sort key/],
    ['name,email,score,createdAt', /At most 3 sort fields/],
    ['name,-name', /Duplicate sort field/],
    ['phone', /Sorting by "phone" is not allowed/],
    ['stock', /Sorting by "stock" is not allowed/], // column without sortable
    ['__proto__', /not allowed/],
    ['constructor', /not allowed/],
    ['toString', /not allowed/],
    ['assignee.email', /not allowed/],
  ])('sort=%s → 400', (sort, message) => {
    expect(fail(new URLSearchParams({ sort })).errors?.sort?.[0]).toMatch(message);
  });

  it('lists the sortable fields in the message', () => {
    expect(fail('sort=phone').errors?.sort?.[0]).toContain(
      'name, email, score, balance, birthday, createdAt',
    );
  });
});

describe('parseListQuery · search', () => {
  it('trims and splits into terms', () => {
    expect(parse(new URLSearchParams({ search: '  ada   LOVELACE ada ' }))).toMatchObject({
      search: 'ada   LOVELACE ada',
      searchTerms: ['ada', 'LOVELACE'],
    });
  });

  it.each([
    ['NUL', 'a\u0000b', /NUL/],
    ['too long', 'x'.repeat(MAX_STRING_LENGTH + 1), /at most 255/],
    ['too many terms', 'a b c d e f g h i', /At most 8 search terms/],
  ])('rejects %s', (_label, search, message) => {
    expect(fail(new URLSearchParams({ search })).errors?.search?.[0]).toMatch(message);
  });

  it('rejects search on a resource without searchable fields', () => {
    const whitelist = { ...peopleWhitelist, search: { fields: [], splitTerms: true } };
    expect(fail('search=x', whitelist).errors?.search?.[0]).toMatch(/does not support search/);
  });
});

describe('parseListQuery · filter structure', () => {
  it.each([
    ['not JSON', '[{', /valid JSON/],
    ['not an array', '{"field":"name"}', /JSON array/],
    ['null', 'null', /JSON array/],
    ['a string', '"x"', /JSON array/],
  ])('rejects %s', (_label, raw, message) => {
    expect(fail(new URLSearchParams({ filters: raw })).errors?.filters?.[0]).toMatch(message);
  });

  it.each([
    ['null entry', [null], 'filters.0', /filter object/],
    ['array entry', [[]], 'filters.0', /filter object/],
    [
      'unknown key on a condition',
      [{ field: 'name', operator: 'eq', value: 'x', mode: 'x' }],
      'filters.0',
      /Unknown keys "mode"/,
    ],
    [
      'unknown key on a group',
      [{ operator: 'or', value: [], where: {} }],
      'filters.0',
      /Unknown keys "where"/,
    ],
    [
      'group without array',
      [{ operator: 'and', value: {} }],
      'filters.0.value',
      /array of filters/,
    ],
    ['numeric group key', [{ key: 1, operator: 'and', value: [] }], 'filters.0.key', /string/],
    ['missing field', [{ operator: 'eq', value: 1 }], 'filters.0.field', /field name/],
    [
      'unknown field',
      [{ field: 'password', operator: 'eq', value: 'x' }],
      'filters.0.field',
      /Filtering by "password" is not allowed/,
    ],
    [
      '__proto__',
      [{ field: '__proto__', operator: 'eq', value: 'x' }],
      'filters.0.field',
      /not allowed/,
    ],
    [
      'constructor',
      [{ field: 'constructor', operator: 'eq', value: 'x' }],
      'filters.0.field',
      /not allowed/,
    ],
    [
      'toString',
      [{ field: 'toString', operator: 'eq', value: 'x' }],
      'filters.0.field',
      /not allowed/,
    ],
    [
      'undeclared relation path',
      [{ field: 'assignee.name', operator: 'eq', value: 'x' }],
      'filters.0.field',
      /not allowed/,
    ],
    [
      'column that is not a filter',
      [{ field: 'createdAtx', operator: 'eq', value: 'x' }],
      'filters.0.field',
      /not allowed/,
    ],
    [
      'the search pseudo-field',
      [{ field: '$search', operator: 'contains', value: 'x' }],
      'filters.0.field',
      /"search" parameter/,
    ],
    [
      'unknown operator',
      [{ field: 'name', operator: 'eqs', value: 'x' }],
      'filters.0.operator',
      /not supported/,
    ],
    [
      'regex-ish operator',
      [{ field: 'name', operator: '$regex', value: '.*' }],
      'filters.0.operator',
      /not supported/,
    ],
    [
      'operator of another type',
      [{ field: 'score', operator: 'contains', value: '1' }],
      'filters.0.operator',
      /not supported for "score" \(number\)/,
    ],
    [
      'null on a non-nullable field',
      [{ field: 'name', operator: 'null' }],
      'filters.0.operator',
      /not supported/,
    ],
  ])('rejects %s', (_label, value, key, message) => {
    const error = fail(filters(value));
    expect(error.errors?.[key]?.[0]).toMatch(message);
  });

  it('accepts nesting up to MAX_FILTER_DEPTH and rejects deeper trees', () => {
    const leaf = { field: 'name', operator: 'eq', value: 'x' };
    expect(
      parse(filters([{ operator: 'or', value: [{ operator: 'and', value: [leaf] }] }])).filters,
    ).toEqual([
      {
        operator: 'or',
        value: [{ operator: 'and', value: [{ field: 'name', operator: 'eq', value: 'x' }] }],
      },
    ]);
    const deep = [
      { operator: 'or', value: [{ operator: 'and', value: [{ operator: 'or', value: [leaf] }] }] },
    ];
    expect(fail(filters(deep)).errors?.['filters.0.value.0.value.0.value.0']?.[0]).toMatch(
      /at most 3 levels/,
    );
  });

  it('rejects more than MAX_FILTERS nodes', () => {
    const many = Array.from({ length: MAX_FILTERS + 1 }, () => ({
      field: 'name',
      operator: 'eq',
      value: 'x',
    }));
    expect(fail(filters(many)).errors?.filters?.[0]).toMatch(/At most 50 conditions/);
    expect(parse(filters(many.slice(1))).filters).toHaveLength(MAX_FILTERS);
  });

  it('rejects an oversized filters parameter before parsing it', () => {
    const raw = JSON.stringify([{ field: 'name', operator: 'eq', value: 'x'.repeat(10_000) }]);
    expect(fail(new URLSearchParams({ filters: raw })).errors?.filters?.[0]).toMatch(
      /at most 10000 characters/,
    );
  });

  it('never throws on hostile input', () => {
    const nested = `${'['.repeat(4000)}${']'.repeat(4000)}`;
    const inputs = [
      nested,
      '[{"operator":"and","value":[{"operator":"or","value":[{"operator":"and","value":[{"operator":"or","value":[]}]}]}]}]',
      '[{"field":{"toString":1},"operator":"eq","value":1}]',
      '[{"field":"name","operator":{"x":1},"value":1}]',
      '[{"__proto__":{"polluted":true},"field":"name","operator":"eq","value":"x"}]',
      '[{"field":"name","operator":"in","value":{"length":5}}]',
    ];
    for (const raw of inputs) {
      expect(() =>
        parseListQuery(new URLSearchParams({ filters: raw }), peopleWhitelist),
      ).not.toThrow();
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('drops empty conditions and empty groups', () => {
    expect(
      parse(
        filters([
          { field: 'name', operator: 'contains', value: '' },
          { field: 'name', operator: 'eq', value: null },
          { field: 'status', operator: 'in' },
          { operator: 'or', value: [{ field: 'name', operator: 'eq', value: '' }] },
          { field: 'createdAt', operator: 'between', value: ['', null] },
          { operator: 'and', value: [] },
        ]),
      ).filters,
    ).toEqual([]);
  });

  it('validates the field and operator even when the value is empty', () => {
    expect(rejects('password', 'eq', '').errors).toHaveProperty(['filters.0.field']);
    expect(rejects('name', 'gt', '').errors).toHaveProperty(['filters.0.operator']);
  });

  it('reports the path of a bad value in a nested group', () => {
    const error = fail(
      filters([{ operator: 'or', value: [{ field: 'status', operator: 'eq', value: 'x' }] }]),
    );
    expect(error.errors?.['filters.0.value.0.value']?.[0]).toMatch(/one of: active, blocked/);
  });
});

describe('parseListQuery · values per type', () => {
  it.each([
    // strings
    ['name', 'eq', 'Ada', 'Ada'],
    ['name', 'contains', '100%_\\', '100%_\\'], // literal: escaping is the compiler's job
    ['email', 'startswith', 'ada@', 'ada@'],
    ['name', 'in', ['a', 'b'], ['a', 'b']],
    ['name', 'nin', [], []],
    ['name', 'in', [], []],
    ['phone', 'null', undefined, undefined],
    ['phone', 'nnull', 'ignored', undefined],
    // numbers
    ['score', 'gt', 1.5, 1.5],
    ['score', 'gt', '1.5', 1.5],
    ['score', 'between', [1, '2'], [1, 2]],
    ['score', 'between', [null, 2], [null, 2]],
    ['stock', 'eq', '7', 7],
    ['stock', 'in', [1, '2'], [1, 2]],
    ['balance', 'gte', '49.90', '49.9'], // Decimal stays a canonical string (WP1.0 review I4)
    ['balance', 'eq', '12345678901234567890.12', '12345678901234567890.12'],
    // booleans
    ['active', 'eq', true, true],
    ['active', 'eq', 'false', false],
    ['active', 'ne', false, false],
    // enums
    ['status', 'eq', 'active', 'active'],
    ['status', 'in', ['active', 'blocked'], ['active', 'blocked']],
    // dates
    ['birthday', 'eq', '2026-11-01', '2026-11-01'],
    ['birthday', 'between', ['2026-01-01', '2026-12-31'], ['2026-01-01', '2026-12-31']],
    ['createdAt', 'gte', '2026-11-01', '2026-11-01'],
    ['createdAt', 'lt', '2026-11-01T10:00:00+01:00', '2026-11-01T09:00:00.000Z'],
    [
      'createdAt',
      'between',
      ['2026-11-01', '2026-11-02T00:00:00Z'],
      ['2026-11-01', '2026-11-02T00:00:00.000Z'],
    ],
    // ids
    ['id', 'eq', 7, 7],
    ['id', 'in', ['1', 2], [1, 2]],
  ])('%s %s %j → %j', (field, operator, value, expected) => {
    const [condition] = one(field, operator, value);
    if (expected === undefined) expect(condition).toEqual({ field, operator });
    else expect(condition).toEqual({ field, operator, value: expected });
  });

  it.each([
    // strings (I2)
    ['name', 'contains', 'a\u0000', /NUL/],
    ['name', 'eq', 'x'.repeat(MAX_STRING_LENGTH + 1), /at most 255/],
    ['name', 'eq', 5, /Expected a string/],
    ['name', 'contains', ['a'], /string/],
    ['name', 'in', 'a', /array of values/],
    [
      'name',
      'in',
      Array.from({ length: MAX_IN_VALUES + 1 }, (_, i) => `v${i}`),
      /at most 100 values/,
    ],
    ['name', 'in', ['a', ''], /Empty values/],
    ['name', 'in', ['a', null], /Empty values/],
    // numbers
    ['score', 'gt', 'abc', /finite number/],
    ['score', 'gt', '1e309', /finite number/],
    ['stock', 'eq', 1.5, /integer between/],
    ['stock', 'eq', 3_000_000_000, /integer between/],
    ['stock', 'eq', '0x10', /integer between/],
    ['score', 'between', [1], /\[from, to\]/],
    ['score', 'between', [1, 2, 3], /\[from, to\]/],
    ['score', 'between', 5, /\[from, to\]/],
    // booleans
    ['active', 'eq', 1, /true or false/],
    ['active', 'eq', 'yes', /true or false/],
    // enums
    ['status', 'eq', 'deleted', /one of: active, blocked/],
    ['status', 'in', ['active', 'ACTIVE'], /one of/],
    // dates (I3)
    ['createdAt', 'gte', '0000-01-01', /date/],
    ['createdAt', 'gte', '2026-11-01T10:00:00', /UTC offset/],
    ['createdAt', 'gte', '2026-02-30', /date/],
    ['createdAt', 'gte', 1_700_000_000_000, /date/],
    ['birthday', 'eq', '2026-11-01T00:00:00Z', /YYYY-MM-DD/],
    ['birthday', 'eq', '10000-01-01', /YYYY-MM-DD/],
    // ids (N2)
    ['id', 'eq', '0x2', /positive integer id/],
    ['id', 'eq', ' 1 ', /positive integer id/],
    ['id', 'in', [true], /positive integer id/],
    ['id', 'eq', 0, /positive integer id/],
  ])('%s %s %j → 400', (field, operator, value, message) => {
    const error = rejects(field, operator, value);
    const messages = Object.entries(error.errors ?? {}).filter(([key]) =>
      key.startsWith('filters.0.value'),
    );
    expect(messages.flatMap(([, list]) => list).join(' | ')).toMatch(message);
  });

  it('filters by a relation foreign key with the target id codec', () => {
    expect(
      parse(filters([{ field: 'assigneeId', operator: 'in', value: ['3', 4] }]), ticketsWhitelist)
        .filters,
    ).toEqual([{ field: 'assigneeId', operator: 'in', value: [3, 4] }]);
    expect(
      parse(filters([{ field: 'assigneeId', operator: 'null' }]), ticketsWhitelist).filters,
    ).toEqual([{ field: 'assigneeId', operator: 'null' }]);
  });
});

describe('serializeListQuery', () => {
  it('writes parameters in a fixed order and omits what is missing', () => {
    expect(serializeListQuery({}).toString()).toBe('');
    expect(
      serializeListQuery({
        filters: [{ field: 'name', operator: 'contains', value: 'ada' }],
        search: '  x ',
        sort: [{ field: 'createdAt', order: 'desc' }],
        perPage: 25,
        page: 2,
      }).toString(),
    ).toBe(
      `page=2&perPage=25&sort=-createdAt&search=x&filters=${encodeURIComponent('[{"field":"name","operator":"contains","value":"ada"}]')}`,
    );
  });

  it('normalizes filters and drops a blank search', () => {
    const params = serializeListQuery({
      search: '   ',
      filters: [
        { field: 'name', operator: 'eq', value: '' },
        { key: 'g', operator: 'or', value: [{ field: 'status', operator: 'eq', value: 'active' }] },
      ],
    });
    expect([...params.keys()]).toEqual(['filters']);
    expect(JSON.parse(params.get('filters') ?? '')).toEqual([
      { operator: 'or', value: [{ field: 'status', operator: 'eq', value: 'active' }] },
    ]);
  });

  it('serializes Date values as ISO date-times', () => {
    const params = serializeListQuery({
      filters: [{ field: 'createdAt', operator: 'gte', value: new Date('2026-11-01T10:00:00Z') }],
    });
    expect(parse(params).filters).toEqual([
      { field: 'createdAt', operator: 'gte', value: '2026-11-01T10:00:00.000Z' },
    ]);
  });
});

describe('round trip', () => {
  const cases: [string, ListQuery, Partial<ParsedListQuery>][] = [
    ['empty', {}, { page: 1, perPage: DEFAULT_PER_PAGE, sort: [], filters: [] }],
    [
      'everything',
      {
        page: 4,
        perPage: 50,
        sort: [
          { field: 'createdAt', order: 'desc' },
          { field: 'name', order: 'asc' },
        ],
        search: 'ada lovelace',
        filters: [
          { field: 'status', operator: 'in', value: ['active'] },
          { field: 'active', operator: 'eq', value: true },
          { field: 'phone', operator: 'nnull' },
          { field: 'score', operator: 'between', value: [1.5, null] },
          {
            field: 'createdAt',
            operator: 'between',
            value: ['2026-01-01', '2026-11-01T10:00:00.000Z'],
          },
          {
            operator: 'or',
            value: [
              { field: 'name', operator: 'contains', value: '50%_off' },
              { field: 'email', operator: 'endswith', value: '@example.org' },
              { field: 'id', operator: 'nin', value: [] },
            ],
          },
        ],
      },
      { page: 4, perPage: 50, search: 'ada lovelace', searchTerms: ['ada', 'lovelace'] },
    ],
  ];

  it.each(cases)(
    '%s: parse(serialize(q)) is q, and serializing again is stable',
    (_label, query, expected) => {
      const params = serializeListQuery(query);
      const parsed = parse(params);
      expect(parsed).toMatchObject(expected);
      expect(parsed.sort).toEqual(query.sort ?? []);
      expect(parsed.filters).toEqual(query.filters ?? []);
      const complete = serializeListQuery({ ...query, page: parsed.page, perPage: parsed.perPage });
      expect(serializeListQuery(parsed).toString()).toBe(complete.toString());
      expect(parse(serializeListQuery(parsed))).toEqual(parsed);
    },
  );

  it('normalizes values once and then stays fixed', () => {
    const loose: Filter[] = [
      { field: 'stock', operator: 'in', value: ['1', 2] },
      { field: 'active', operator: 'eq', value: 'true' },
      { field: 'createdAt', operator: 'lt', value: '2026-11-01T10:00:00+01:00' },
    ];
    const first = parse(serializeListQuery({ filters: loose }));
    expect(first.filters).toEqual([
      { field: 'stock', operator: 'in', value: [1, 2] },
      { field: 'active', operator: 'eq', value: true },
      { field: 'createdAt', operator: 'lt', value: '2026-11-01T09:00:00.000Z' },
    ]);
    expect(parse(serializeListQuery(first))).toEqual(first);
  });
});
