import {
  deriveWhitelist,
  type FilterOperator,
  MAX_STRING_LENGTH,
  type ModelMetadata,
  type ParsedFilter,
  type ParsedListQuery,
  parseListQuery,
  type QueryParams,
  type ResourceWhitelist,
  type Sort,
} from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import {
  andWhere,
  assertWhere,
  compileListQuery,
  compileSearchWhere,
  compileSelect,
  createListQueryCompiler,
  QueryCompileError,
} from './compile.ts';
import { fixtureMetadata, people, teams, tickets } from './test/fixtures.ts';

const whitelists = {
  teams: deriveWhitelist(teams, fixtureMetadata),
  people: deriveWhitelist(people, fixtureMetadata),
  tickets: deriveWhitelist(tickets, fixtureMetadata),
};
type Name = keyof typeof whitelists;
const compilers = {
  teams: createListQueryCompiler(whitelists.teams, fixtureMetadata),
  people: createListQueryCompiler(whitelists.people, fixtureMetadata),
  tickets: createListQueryCompiler(whitelists.tickets, fixtureMetadata),
};

/** parse → compile, as the server does. */
function compile(name: Name, params: QueryParams) {
  const parsed = parseListQuery(params, whitelists[name]);
  if (!parsed.ok) throw new Error(`parse failed: ${JSON.stringify(parsed.error)}`);
  return compilers[name].list(parsed.value);
}
const where = (name: Name, filters: unknown[]) =>
  compile(name, { filters: JSON.stringify(filters) }).findMany.where;
const f = (field: string, operator: string, value?: unknown) => ({ field, operator, value });

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const ci = (filter: Record<string, unknown>) => ({ ...filter, mode: 'insensitive' });

describe('operators by type (parse → compile)', () => {
  const cases: [string, Name, unknown, unknown][] = [
    // ── string ──
    [
      'string eq is literal and case-insensitive',
      'people',
      f('name', 'eq', 'Ada'),
      { name: ci({ equals: 'Ada' }) },
    ],
    [
      'string eq escapes % _ \\',
      'people',
      f('name', 'eq', '100%_\\x'),
      { name: ci({ equals: '100\\%\\_\\\\x' }) },
    ],
    [
      'string ne on a required field: NOT only',
      'people',
      f('name', 'ne', 'Ada'),
      { NOT: { name: ci({ equals: 'Ada' }) } },
    ],
    [
      'string ne on a nullable field also matches NULL',
      'people',
      f('nickname', 'ne', 'x'),
      { OR: [{ NOT: { nickname: ci({ equals: 'x' }) } }, { nickname: { equals: null } }] },
    ],
    [
      'string in: insensitive, not escaped',
      'people',
      f('nickname', 'in', ['A', 'b%']),
      { nickname: ci({ in: ['A', 'b%'] }) },
    ],
    [
      'string nin on a nullable field also matches NULL',
      'people',
      f('nickname', 'nin', ['a']),
      { OR: [{ NOT: { nickname: ci({ in: ['a'] }) } }, { nickname: { equals: null } }] },
    ],
    ['in: [] matches nothing', 'people', f('name', 'in', []), { id: { in: [] } }],
    ['nin: [] matches everything', 'people', f('nickname', 'nin', []), {}],
    [
      'contains escapes',
      'people',
      f('name', 'contains', '50%'),
      { name: ci({ contains: '50\\%' }) },
    ],
    ['startswith', 'people', f('name', 'startswith', 'a_'), { name: ci({ startsWith: 'a\\_' }) }],
    ['endswith', 'people', f('name', 'endswith', '\\'), { name: ci({ endsWith: '\\\\' }) }],
    [
      'ncontains on a nullable field also matches NULL',
      'people',
      f('nickname', 'ncontains', 'a'),
      { OR: [{ NOT: { nickname: ci({ contains: 'a' }) } }, { nickname: { equals: null } }] },
    ],
    ['null', 'people', f('nickname', 'null'), { nickname: { equals: null } }],
    [
      'nnull ignores value',
      'people',
      f('nickname', 'nnull', 'whatever'),
      { nickname: { not: null } },
    ],
    // ── enum ──
    [
      'enum eq: exact, no mode',
      'people',
      f('status', 'eq', 'active'),
      { status: { equals: 'active' } },
    ],
    [
      'enum ne on a nullable enum',
      'people',
      f('status', 'ne', 'blocked'),
      { OR: [{ NOT: { status: { equals: 'blocked' } } }, { status: { equals: null } }] },
    ],
    [
      'enum in',
      'people',
      f('status', 'in', ['active', 'blocked']),
      { status: { in: ['active', 'blocked'] } },
    ],
    // ── boolean ──
    ['boolean eq true', 'people', f('active', 'eq', true), { active: { equals: true } }],
    [
      'boolean eq "false" (URL form)',
      'people',
      f('active', 'eq', 'false'),
      { active: { equals: false } },
    ],
    [
      'boolean ne on a nullable boolean',
      'people',
      f('active', 'ne', true),
      { OR: [{ NOT: { active: { equals: true } } }, { active: { equals: null } }] },
    ],
    // ── number ──
    ['float gt', 'people', f('score', 'gt', 1.5), { score: { gt: 1.5 } }],
    ['float lte from a string', 'people', f('score', 'lte', '-2.5'), { score: { lte: -2.5 } }],
    ['between with an open end', 'people', f('score', 'between', [1, null]), { score: { gte: 1 } }],
    [
      'between with an open start',
      'people',
      f('score', 'between', ['', '2.5']),
      { score: { lte: 2.5 } },
    ],
    ['between both ends', 'people', f('score', 'between', [1, 2]), { score: { gte: 1, lte: 2 } }],
    ['between with no ends is ignored', 'people', f('score', 'between', [null, '']), {}],
    ['number in', 'people', f('score', 'in', [1, '2']), { score: { in: [1, 2] } }],
    [
      'bigint as a safe integer',
      'people',
      f('big', 'eq', '9007199254740991'),
      { big: { equals: 9007199254740991 } },
    ],
    [
      'decimal as a canonical string',
      'people',
      f('balance', 'eq', '49.90'),
      { balance: { equals: '49.9' } },
    ],
    [
      'decimal keeps every digit',
      'people',
      f('balance', 'gte', '12345678901234567890.0000000001'),
      { balance: { gte: '12345678901234567890.0000000001' } },
    ],
    [
      'decimal in',
      'people',
      f('balance', 'in', ['0.10', 1, '-0']),
      { balance: { in: ['0.1', '1', '0'] } },
    ],
    // ── date (@db.Date): a day is [start, end) ──
    [
      'date eq',
      'people',
      f('birthday', 'eq', '2026-03-02'),
      { birthday: { gte: day('2026-03-02'), lt: day('2026-03-03') } },
    ],
    [
      'date ne also matches NULL',
      'people',
      f('birthday', 'ne', '2026-03-02'),
      {
        OR: [
          { NOT: { birthday: { gte: day('2026-03-02'), lt: day('2026-03-03') } } },
          { birthday: { equals: null } },
        ],
      },
    ],
    [
      'date lt = before the day',
      'people',
      f('birthday', 'lt', '2026-03-02'),
      { birthday: { lt: day('2026-03-02') } },
    ],
    [
      'date lte = up to the end of the day',
      'people',
      f('birthday', 'lte', '2026-03-02'),
      { birthday: { lt: day('2026-03-03') } },
    ],
    [
      'date gt = after the day',
      'people',
      f('birthday', 'gt', '2026-03-02'),
      { birthday: { gte: day('2026-03-03') } },
    ],
    [
      'date gte',
      'people',
      f('birthday', 'gte', '2026-03-02'),
      { birthday: { gte: day('2026-03-02') } },
    ],
    [
      'date between days',
      'people',
      f('birthday', 'between', ['2026-01-01', '2026-01-31']),
      { birthday: { gte: day('2026-01-01'), lt: day('2026-02-01') } },
    ],
    // The day after MAX_DATE does not fit in a 4-digit year: the last instant of MAX_DATE instead.
    [
      'date up to MAX_DATE',
      'people',
      f('birthday', 'between', [null, '9999-12-31']),
      { birthday: { lte: new Date('9999-12-31T23:59:59.999Z') } },
    ],
    [
      'date after MAX_DATE',
      'people',
      f('birthday', 'gt', '9999-12-31'),
      { birthday: { gt: new Date('9999-12-31T23:59:59.999Z') } },
    ],
    [
      'datetime on MAX_DATE',
      'people',
      f('seenAt', 'eq', '9999-12-31'),
      { seenAt: { gte: day('9999-12-31'), lte: new Date('9999-12-31T23:59:59.999Z') } },
    ],
    [
      'date range start of time',
      'people',
      f('birthday', 'gte', '0001-01-01'),
      { birthday: { gte: new Date('0001-01-01T00:00:00.000Z') } },
    ],
    // ── datetime: days or instants ──
    [
      'datetime eq day',
      'people',
      f('seenAt', 'eq', '2026-03-02'),
      { seenAt: { gte: day('2026-03-02'), lt: day('2026-03-03') } },
    ],
    [
      'datetime eq instant (offset → UTC)',
      'people',
      f('seenAt', 'eq', '2026-03-02T10:00:00+02:00'),
      { seenAt: { equals: new Date('2026-03-02T08:00:00.000Z') } },
    ],
    [
      'datetime lte instant',
      'people',
      f('seenAt', 'lte', '2026-03-02T10:00:00Z'),
      { seenAt: { lte: new Date('2026-03-02T10:00:00.000Z') } },
    ],
    [
      'datetime between day and instant',
      'people',
      f('seenAt', 'between', ['2026-03-01', '2026-03-02T10:00:00.5Z']),
      { seenAt: { gte: day('2026-03-01'), lte: new Date('2026-03-02T10:00:00.500Z') } },
    ],
    [
      'datetime between instant and day',
      'people',
      f('seenAt', 'between', ['2026-03-01T12:00:00Z', '2026-03-02']),
      { seenAt: { gte: new Date('2026-03-01T12:00:00.000Z'), lt: day('2026-03-03') } },
    ],
    // ── ids ──
    ['id in (getMany)', 'people', f('id', 'in', [1, '2']), { id: { in: [1, 2] } }],
    ['required foreign key ne', 'people', f('teamId', 'ne', 1), { NOT: { teamId: { equals: 1 } } }],
    [
      'nullable foreign key nin',
      'tickets',
      f('assigneeId', 'nin', [1]),
      { OR: [{ NOT: { assigneeId: { in: [1] } } }, { assigneeId: { equals: null } }] },
    ],
    // ── relation paths: `is` ──
    [
      'relation eq',
      'people',
      f('team.name', 'eq', 'Core'),
      { team: { is: { name: ci({ equals: 'Core' }) } } },
    ],
    [
      'required relation, nullable attribute: ne',
      'people',
      f('team.code', 'ne', 'x'),
      {
        OR: [
          { NOT: { team: { is: { code: ci({ equals: 'x' }) } } } },
          { team: { is: { code: { equals: null } } } },
        ],
      },
    ],
    [
      'required relation, nullable attribute: null',
      'people',
      f('team.code', 'null'),
      { team: { is: { code: { equals: null } } } },
    ],
    [
      'required relation, nullable attribute: nnull',
      'people',
      f('team.code', 'nnull'),
      { team: { is: { code: { not: null } } } },
    ],
    [
      'optional relation, required attribute: ne matches "no related record"',
      'tickets',
      f('assignee.name', 'ne', 'Ada'),
      {
        OR: [
          { NOT: { assignee: { is: { name: ci({ equals: 'Ada' }) } } } },
          { assignee: { is: null } },
        ],
      },
    ],
    [
      'optional relation, nullable attribute: ncontains',
      'tickets',
      f('assignee.nickname', 'ncontains', 'x'),
      {
        OR: [
          { NOT: { assignee: { is: { nickname: ci({ contains: 'x' }) } } } },
          { assignee: { is: { nickname: { equals: null } } } },
          { assignee: { is: null } },
        ],
      },
    ],
    [
      'optional relation, required attribute: null',
      'tickets',
      f('assignee.name', 'null'),
      { assignee: { is: null } },
    ],
    [
      'optional relation, required attribute: nnull',
      'tickets',
      f('assignee.name', 'nnull'),
      { assignee: { isNot: null } },
    ],
    [
      'optional relation, nullable attribute: null',
      'tickets',
      f('assignee.nickname', 'null'),
      { OR: [{ assignee: { is: { nickname: { equals: null } } } }, { assignee: { is: null } }] },
    ],
    [
      'optional relation, nullable attribute: nnull',
      'tickets',
      f('assignee.nickname', 'nnull'),
      { assignee: { is: { nickname: { not: null } } } },
    ],
    [
      'relation path in: no escaping',
      'tickets',
      f('assignee.name', 'in', ['a%']),
      { assignee: { is: { name: ci({ in: ['a%'] }) } } },
    ],
    // ── empty values are ignored (protocol §5.2) ──
    ['empty string value', 'people', f('name', 'eq', ''), {}],
    ['null value', 'people', f('name', 'contains', null), {}],
    ['missing value', 'people', { field: 'name', operator: 'eq' }, {}],
  ];

  it.each(cases)('%s', (_label, name, filter, expected) => {
    expect(where(name, [filter])).toEqual(expected);
  });

  it('combines top-level filters with AND', () => {
    expect(where('people', [f('name', 'eq', 'a'), f('status', 'eq', 'active')])).toEqual({
      AND: [{ name: ci({ equals: 'a' }) }, { status: { equals: 'active' } }],
    });
  });

  it('compiles nested groups', () => {
    expect(
      where('people', [
        {
          operator: 'or',
          value: [
            f('name', 'eq', 'a'),
            { operator: 'and', value: [f('nickname', 'null'), f('score', 'gt', 1)] },
          ],
        },
      ]),
    ).toEqual({
      OR: [
        { name: ci({ equals: 'a' }) },
        { AND: [{ nickname: { equals: null } }, { score: { gt: 1 } }] },
      ],
    });
  });

  it('an OR with an always-true branch (nin: []) matches everything', () => {
    expect(
      where('people', [
        { operator: 'or', value: [f('name', 'eq', 'a'), f('nickname', 'nin', [])] },
      ]),
    ).toEqual({});
  });

  it('an OR with in: [] keeps the other branches', () => {
    expect(
      where('people', [{ operator: 'or', value: [f('name', 'in', []), f('name', 'eq', 'a')] }]),
    ).toEqual({ OR: [{ id: { in: [] } }, { name: ci({ equals: 'a' }) }] });
  });
});

describe('string length (WP1.1 review I2)', () => {
  // zod (parseListQuery) counts code points; the compiler must agree, or 128 emoji (256 UTF-16
  // units) pass the parser and then throw QueryCompileError → 500.
  const emoji = (count: number) => '\u{1F600}'.repeat(count);

  it('accepts what the parser accepts: MAX_STRING_LENGTH code points of emoji', () => {
    const value = emoji(MAX_STRING_LENGTH);
    expect(value.length).toBe(MAX_STRING_LENGTH * 2);
    const query = {
      ...parsedQuery([{ field: 'name', operator: 'eq', value }]),
      searchTerms: [value],
    };
    expect(() => compilers.people.list(query)).not.toThrow();
  });

  it('still rejects one code point more', () => {
    const value = emoji(MAX_STRING_LENGTH + 1);
    expect(() =>
      compilers.people.list(parsedQuery([{ field: 'name', operator: 'eq', value }])),
    ).toThrow(QueryCompileError);
  });
});

describe('search', () => {
  const term = (value: string) => ({
    OR: [
      { name: ci({ contains: value }) },
      { nickname: ci({ contains: value }) },
      { team: { is: { name: ci({ contains: value }) } } },
      { team: { is: { code: ci({ contains: value }) } } },
    ],
  });

  it('one term: OR across the searchable fields, relations with `is`', () => {
    expect(compile('people', { search: 'ada' }).findMany.where).toEqual(term('ada'));
  });

  it('several terms: AND of ORs (each term must match some field)', () => {
    expect(compile('people', { search: '  ada   Lovelace ADA ' }).findMany.where).toEqual({
      AND: [term('ada'), term('Lovelace')],
    });
  });

  it('terms are literal', () => {
    expect(compile('people', { search: '100% a_b \\' }).findMany.where).toEqual({
      AND: [term('100\\%'), term('a\\_b'), term('\\\\')],
    });
  });

  it('is ANDed with the filters', () => {
    expect(
      compile('people', { search: 'ada', filters: JSON.stringify([f('status', 'eq', 'active')]) })
        .findMany.where,
    ).toEqual({ AND: [{ status: { equals: 'active' } }, term('ada')] });
  });

  it('compileSearchWhere: the same semantics on own fields (options/:relation)', () => {
    expect(compileSearchWhere(['ada', '50%'], ['name', 'code'])).toEqual({
      AND: [
        { OR: [{ name: ci({ contains: 'ada' }) }, { code: ci({ contains: 'ada' }) }] },
        { OR: [{ name: ci({ contains: '50\\%' }) }, { code: ci({ contains: '50\\%' }) }] },
      ],
    });
    expect(compileSearchWhere([], ['name'])).toBeUndefined();
    expect(() => compileSearchWhere(['a'], [])).toThrow(QueryCompileError);
  });
});

describe('sort and pagination', () => {
  it.each([
    ['people', {}, [{ name: 'asc' }, { id: 'asc' }]],
    ['tickets', {}, [{ createdAt: 'desc' }, { id: 'asc' }]],
    // B1: `code` is only in defaultSort, not a sortable column.
    ['teams', {}, [{ code: 'desc' }, { id: 'asc' }]],
    ['teams', { sort: 'code' }, [{ code: 'asc' }, { id: 'asc' }]],
    [
      'people',
      { sort: '-team.name,score' },
      [{ team: { name: 'desc' } }, { score: 'asc' }, { id: 'asc' }],
    ],
    ['tickets', { sort: '-assignee.name' }, [{ assignee: { name: 'desc' } }, { id: 'asc' }]],
  ] as const)('%s %j → %j', (name, params, expected) => {
    expect(compile(name, params).findMany.orderBy).toEqual(expected);
  });

  it('does not add the tie-breaker when the client sorts by id', () => {
    const parsed: ParsedListQuery = {
      ...parsedQuery(),
      sort: [{ field: 'id', order: 'desc' }],
    };
    const wl = {
      ...whitelists.people,
      fields: withField(whitelists.people, 'id', { sortable: true }),
    };
    expect(createListQueryCompiler(wl, fixtureMetadata).list(parsed).findMany.orderBy).toEqual([
      { id: 'desc' },
    ]);
  });

  it.each([
    [{}, 0, 10],
    [{ page: '3', perPage: '25' }, 50, 25],
    [{ page: '100000', perPage: '100' }, 9_999_900, 100],
  ])('pagination %j → skip %i take %i', (params, skip, take) => {
    const { findMany } = compile('people', params);
    expect([findMany.skip, findMany.take]).toEqual([skip, take]);
  });
});

describe('select', () => {
  it('is the record schema plus each belongsTo with its select', () => {
    expect(compileSelect(whitelists.people, fixtureMetadata)).toEqual({
      id: true,
      name: true,
      nickname: true,
      status: true,
      active: true,
      score: true,
      big: true,
      balance: true,
      birthday: true,
      seenAt: true,
      teamId: true,
      team: { select: { id: true, name: true, code: true } },
    });
    expect(compileSelect(whitelists.tickets, fixtureMetadata)).toEqual({
      id: true,
      title: true,
      assigneeId: true,
      createdAt: true,
      assignee: { select: { id: true, name: true, nickname: true } },
    });
    expect(compile('tickets', {}).findMany.select).toEqual(
      compileSelect(whitelists.tickets, fixtureMetadata),
    );
  });
});

describe('scope and count', () => {
  it('ANDs the scope with filters and search, and count uses the same where', () => {
    const parsed = parseListQuery(
      { search: 'ada', filters: JSON.stringify([f('status', 'eq', 'active')]) },
      whitelists.people,
    );
    if (!parsed.ok) throw new Error('parse');
    const scope = { team: { is: { code: 'core' } } };
    const { findMany, count } = compilers.people.list(parsed.value, { scope });
    expect(findMany.where).toEqual({
      AND: [
        scope,
        { status: { equals: 'active' } },
        expect.objectContaining({ OR: expect.any(Array) }),
      ],
    });
    // Nested ANDs are flattened.
    expect(
      compilers.people.list(parsed.value, { scope: { AND: [{ id: 1 }, { teamId: 2 }] } }).findMany
        .where,
    ).toEqual({
      AND: [
        { id: 1 },
        { teamId: 2 },
        { status: { equals: 'active' } },
        expect.objectContaining({ OR: expect.any(Array) }),
      ],
    });
    expect(count.where).toBe(findMany.where);
  });

  it('an undefined or empty scope adds nothing', () => {
    const parsed = parsedQuery();
    expect(compilers.people.list(parsed, { scope: undefined }).findMany.where).toEqual({});
    expect(compilers.people.list(parsed, { scope: {} }).findMany.where).toEqual({});
  });

  it('compileListQuery is the one-off form', () => {
    const parsed = parsedQuery([{ field: 'name', operator: 'eq', value: 'a' }]);
    expect(
      compileListQuery(parsed, whitelists.people, { metadata: fixtureMetadata, scope: { id: 1 } }),
    ).toEqual(compilers.people.list(parsed, { scope: { id: 1 } }));
  });

  it('andWhere skips empty parts', () => {
    expect(andWhere(undefined, {}, { id: 1 })).toEqual({ id: 1 });
    expect(andWhere({ a: 1 }, { b: 2 })).toEqual({ AND: [{ a: 1 }, { b: 2 }] });
    expect(andWhere()).toEqual({});
  });

  // WP1.1 review B1: Prisma ignores `undefined` keys and a Promise has no keys, so these would
  // silently match every row. They must throw instead (fail closed).
  it.each([
    ['an undefined value', { teamId: undefined }],
    ['a nested undefined value', { team: { is: { code: undefined } } }],
    ['undefined inside AND', { AND: [{ id: 1 }, { teamId: undefined }] }],
    ['a Promise (missing await)', Promise.resolve({ id: 1 })],
    ['a class instance', new (class Scope {})()],
    ['an array', [{ id: 1 }]],
    ['a function value', { id: () => 1 }],
  ])('a scope with %s throws instead of widening the query', (_label, scope) => {
    const parsed = parsedQuery();
    expect(() => compilers.people.list(parsed, { scope: scope as never })).toThrow(
      QueryCompileError,
    );
    expect(() => andWhere(scope as never, { id: 1 })).toThrow(QueryCompileError);
  });

  it('a scope may hold dates, nulls, bigints and arrays of scalars', () => {
    const scope = { createdAt: { gte: new Date(0) }, deletedAt: null, id: { in: [1n, 2n] } };
    expect(() => compilers.people.list(parsedQuery(), { scope })).not.toThrow();
  });

  // WP1.2 review I2: Prisma reads a Map, a Set or a class instance as `{}` inside AND/OR or a
  // relation, so a scope holding one matched every row.
  class FilterObj {
    get active() {
      return true;
    }
  }
  it.each([
    ['a Map in AND', { AND: [new Map([['active', true]])] }],
    ['a Set in AND', { AND: [new Set([1])] }],
    ['a class instance in AND', { AND: [new FilterObj()] }],
    ['a class instance in a relation', { team: { is: new FilterObj() } }],
    ['a RegExp as a value', { name: { contains: /a/ } }],
    ['a Map in OR', { OR: [new Map()] }],
    ['a function value in a nested object', { id: { gt: { toFixed: () => '1' } } }],
    [
      'a class with toFixed that is not a Decimal',
      {
        id: {
          gt: new (class Money {
            toFixed() {
              return '1';
            }
          })(),
        },
      },
    ],
  ])('rejects %s nested in a scope', (_label, scope) => {
    expect(() => assertWhere(scope, 'scope')).toThrow(QueryCompileError);
    expect(() => compilers.people.list(parsedQuery(), { scope: scope as never })).toThrow(
      QueryCompileError,
    );
  });

  it('accepts the value objects Prisma takes: Date, Uint8Array and Decimal', () => {
    // decimal.js' class is called `Decimal` (its fields survive minification too).
    class Decimal {
      toFixed() {
        return '1.5';
      }
    }
    expect(() =>
      assertWhere(
        {
          AND: [
            { createdAt: { gte: new Date(0) } },
            { blob: new Uint8Array([1]) },
            { price: { gt: new Decimal() } },
          ],
        },
        'scope',
      ),
    ).not.toThrow();
  });
});

/**
 * Attack table (F0 gate §5 rec. 6, WP1.0 review §9): everything the protocol rejects is rejected
 * by `parseListQuery` with a 400 before the compiler runs. Each row is a real request.
 */
describe('attack table: parse rejects with 400 invalid_query', () => {
  const filters = (...list: unknown[]) => ({ filters: JSON.stringify(list) });
  const nest = (depth: number): unknown =>
    depth === 0 ? f('name', 'eq', 'a') : { operator: 'and', value: [nest(depth - 1)] };
  const repeated = new URLSearchParams([
    ['sort', 'name'],
    ['sort', 'score'],
  ]);

  const attacks: [string, Name, QueryParams][] = [
    ['field outside the whitelist', 'people', filters(f('secret', 'eq', 'x'))],
    ['__proto__ as a field', 'people', filters(f('__proto__', 'eq', 'x'))],
    ['constructor as a field', 'people', filters(f('constructor', 'eq', 'x'))],
    ['toString as a field', 'people', filters(f('toString', 'eq', 'x'))],
    ['hasOwnProperty as a field', 'people', filters(f('hasOwnProperty', 'eq', 'x'))],
    ['an existing column that is not filterable', 'people', filters(f('teamId.x', 'eq', 1))],
    ['undeclared relation path', 'tickets', filters(f('customer.name', 'eq', 'x'))],
    ['relation attribute outside the whitelist', 'people', filters(f('team.secret', 'eq', 'x'))],
    ['two hops', 'tickets', filters(f('assignee.team.name', 'eq', 'x'))],
    ['the relation itself', 'people', filters(f('team', 'eq', 1))],
    ['a to-many relation', 'people', filters(f('tickets.title', 'eq', 'x'))],
    ['$search inside filters', 'people', filters(f('$search', 'contains', 'x'))],
    ['unknown operator', 'people', filters(f('name', 'regex', '.*'))],
    ['__proto__ operator', 'people', filters(f('name', '__proto__', 'x'))],
    ['contains on a number', 'people', filters(f('score', 'contains', '1'))],
    ['lt on a string (collation)', 'people', filters(f('name', 'lt', 'm'))],
    ['between on a string', 'people', filters(f('name', 'between', ['a', 'b']))],
    ['null on a required field', 'people', filters(f('name', 'null'))],
    ['in on a boolean', 'people', filters(f('active', 'in', [true]))],
    ['extra key in a condition', 'people', filters({ ...f('name', 'eq', 'a'), where: 'x' })],
    ['extra key in a group', 'people', filters({ operator: 'and', value: [], sql: '1=1' })],
    ['depth 4', 'people', filters(nest(3))],
    ['51 nodes', 'people', filters(...Array.from({ length: 51 }, () => f('name', 'eq', 'a')))],
    [
      'in with 101 values',
      'people',
      filters(
        f(
          'name',
          'in',
          Array.from({ length: 101 }, (_, i) => `v${i}`),
        ),
      ),
    ],
    ['empty element inside in', 'people', filters(f('name', 'in', ['a', '']))],
    ['string of 256', 'people', filters(f('name', 'eq', 'x'.repeat(256)))],
    ['NUL in a value', 'people', filters(f('name', 'contains', 'a\u0000b'))],
    ['NUL in search', 'people', { search: 'a\u0000b' }],
    ['search of 256', 'people', { search: 'x'.repeat(256) }],
    ['9 search terms', 'people', { search: 'a b c d e f g h i' }],
    ['non-string value for a string', 'people', filters(f('name', 'eq', { $ne: 1 }))],
    ['array value for eq', 'people', filters(f('name', 'eq', ['a']))],
    ['date 0000-01-01', 'people', filters(f('birthday', 'eq', '0000-01-01'))],
    ['date 2026-02-30', 'people', filters(f('birthday', 'eq', '2026-02-30'))],
    ['date year 10000', 'people', filters(f('birthday', 'eq', '10000-01-01'))],
    ['instant on a @db.Date field', 'people', filters(f('birthday', 'eq', '2026-01-01T00:00:00Z'))],
    ['date-time without offset', 'people', filters(f('seenAt', 'eq', '2026-11-01T10:00:00'))],
    ['date-time without seconds', 'people', filters(f('seenAt', 'eq', '2026-11-01T10:00Z'))],
    ['date-time out of range', 'people', filters(f('seenAt', 'lt', '0001-01-01T01:00:00+02:00'))],
    ['number with exponent', 'people', filters(f('score', 'eq', '1e3'))],
    ['number with spaces', 'people', filters(f('score', 'eq', ' 1'))],
    ['number with +', 'people', filters(f('score', 'eq', '+1'))],
    ['number with leading zeros', 'people', filters(f('score', 'eq', '01'))],
    ['NaN', 'people', filters(f('score', 'eq', 'NaN'))],
    ['bigint beyond 2^53', 'people', filters(f('big', 'eq', '9007199254740993'))],
    ['decimal with exponent', 'people', filters(f('balance', 'eq', 1e21))],
    [
      'decimal with 21 fractional digits',
      'people',
      filters(f('balance', 'eq', `0.${'1'.repeat(21)}`)),
    ],
    ['boolean "yes"', 'people', filters(f('active', 'eq', 'yes'))],
    ['enum with another case', 'people', filters(f('status', 'eq', 'ACTIVE'))],
    ['hex id', 'people', filters(f('id', 'eq', '0x2'))],
    ['id with leading zeros', 'people', filters(f('id', 'eq', '007'))],
    ['boolean id', 'people', filters(f('id', 'in', [true]))],
    ['id beyond int32', 'people', filters(f('teamId', 'eq', 2 ** 31))],
    ['filters is not JSON', 'people', { filters: '[{' }],
    ['filters is an object', 'people', { filters: '{"field":"name"}' }],
    ['filters too long', 'people', { filters: `[${' '.repeat(10_000)}]` }],
    ['perPage 0', 'people', { perPage: '0' }],
    ['perPage 101', 'people', { perPage: '101' }],
    ['perPage abc', 'people', { perPage: 'abc' }],
    ['perPage 1.5', 'people', { perPage: '1.5' }],
    ['page 0', 'people', { page: '0' }],
    ['page beyond MAX_PAGE', 'people', { page: '100001' }],
    ['page 1e3', 'people', { page: '1e3' }],
    ['repeated parameter', 'people', repeated],
    ['unknown parameter', 'people', { q: 'ada' }],
    ['sort --x', 'people', { sort: '--name' }],
    ['sort x;drop', 'people', { sort: 'name;drop table' }],
    ['sort with 4 keys', 'people', { sort: 'name,score,big,birthday' }],
    ['duplicate sort key', 'people', { sort: 'name,-name' }],
    ['sort on a field that is not sortable', 'people', { sort: 'status' }],
    ['sort on __proto__', 'people', { sort: '__proto__' }],
    ['sort through an unknown relation attribute', 'people', { sort: 'team.secret' }],
    ['empty sort key', 'people', { sort: 'name,' }],
  ];

  it.each(attacks)('%s', (_label, name, params) => {
    const result = parseListQuery(params, whitelists[name]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ statusCode: 400, code: 'invalid_query' });
  });

  it('a long but valid query compiles (depth 3, 50 nodes, 100 in values, 255 chars)', () => {
    expect(() =>
      compile('people', {
        filters: JSON.stringify([
          nest(2),
          f(
            'name',
            'in',
            Array.from({ length: 100 }, (_, i) => `v${i}`),
          ),
          f('nickname', 'contains', 'x'.repeat(255)),
          ...Array.from({ length: 45 }, () => f('name', 'eq', 'a')),
        ]),
        search: 'a b c d e f g h',
        sort: 'name,score,-big',
        perPage: '100',
      }),
    ).not.toThrow();
  });

  it('never pollutes Object.prototype', () => {
    for (const [, name, params] of attacks) {
      const result = parseListQuery(params, whitelists[name]);
      if (result.ok) compilers[name].list(result.value);
    }
    expect(({} as Record<string, unknown>).field).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
  });
});

/** The compiler re-checks what `parseListQuery` guarantees (defense in depth). */
describe('compiler invariants: hand-made queries throw QueryCompileError', () => {
  const cond = (field: string, operator: FilterOperator, value?: unknown) =>
    ({ field, operator, value }) as ParsedFilter;
  const invalid: [string, Partial<ParsedListQuery>][] = [
    ['unknown field', { filters: [cond('secret', 'eq', 'x')] }],
    ['__proto__', { filters: [cond('__proto__', 'eq', 'x')] }],
    ['constructor', { filters: [cond('constructor', 'eq', 'x')] }],
    ['unknown relation path', { filters: [cond('team.secret', 'eq', 'x')] }],
    ['operator not allowed', { filters: [cond('score', 'contains', 'x')] }],
    ['null on a required field', { filters: [cond('name', 'null')] }],
    ['number for a string', { filters: [cond('name', 'eq', 1)] }],
    ['NUL in a string', { filters: [cond('name', 'eq', 'a\u0000')] }],
    ['string of 256', { filters: [cond('name', 'contains', 'x'.repeat(256))] }],
    ['string for a float', { filters: [cond('score', 'eq', '1')] }],
    ['Infinity', { filters: [cond('score', 'gt', Number.POSITIVE_INFINITY)] }],
    ['number for a decimal', { filters: [cond('balance', 'eq', 1.5)] }],
    ['non-canonical decimal', { filters: [cond('balance', 'eq', '1.50')] }],
    ['unsafe bigint', { filters: [cond('big', 'eq', 2 ** 53 + 2)] }],
    ['enum value outside the enum', { filters: [cond('status', 'eq', 'deleted')] }],
    ['string for a boolean', { filters: [cond('active', 'eq', 'true')] }],
    ['invalid id', { filters: [cond('id', 'in', ['abc'])] }],
    ['invalid date', { filters: [cond('birthday', 'eq', '2026-02-30')] }],
    ['instant on a date', { filters: [cond('birthday', 'eq', '2026-01-01T00:00:00.000Z')] }],
    ['non-normalized instant', { filters: [cond('seenAt', 'eq', '2026-01-01T02:00:00+02:00')] }],
    ['between without bounds', { filters: [cond('score', 'between', [null, null])] }],
    ['empty group', { filters: [{ operator: 'or', value: [] }] }],
    ['sort on a field that is not sortable', { sort: [{ field: 'status', order: 'asc' }] }],
    ['sort on an unknown field', { sort: [{ field: '__proto__', order: 'asc' }] }],
    [
      'duplicate sort',
      {
        sort: [
          { field: 'name', order: 'asc' },
          { field: 'name', order: 'desc' },
        ],
      },
    ],
    ['invalid sort order', { sort: [{ field: 'name', order: 'up' as Sort['order'] }] }],
    ['perPage beyond MAX_PER_PAGE', { perPage: 101 }],
    ['page 0', { page: 0 }],
    ['fractional page', { page: 1.5 }],
    ['NUL in a search term', { searchTerms: ['a\u0000'] }],
  ];

  it.each(invalid)('%s', (_label, override) => {
    expect(() => compilers.people.list({ ...parsedQuery(), ...override })).toThrow(
      QueryCompileError,
    );
  });

  it('a sortable field that is not filterable', () => {
    const query = { ...parsedQuery([cond('name', 'eq', 'x')]) };
    expect(() => compilers.teams.list(query)).toThrow(/not allowed/);
  });

  it('rejects whitelists that disagree with the metadata', () => {
    const missingModel: ModelMetadata = { ...fixtureMetadata, models: {} };
    expect(() => createListQueryCompiler(whitelists.people, missingModel)).toThrow(
      /not in the metadata/,
    );
    const required: ModelMetadata = {
      ...fixtureMetadata,
      models: {
        ...fixtureMetadata.models,
        Person: {
          ...fixtureMetadata.models.Person,
          fields: {
            ...fixtureMetadata.models.Person.fields,
            nickname: { ...fixtureMetadata.models.Person.fields.nickname, isRequired: true },
          },
        },
      },
    };
    expect(() => createListQueryCompiler(whitelists.people, required)).toThrow(/nullable/);
    const toMany: ModelMetadata = {
      ...fixtureMetadata,
      models: {
        ...fixtureMetadata.models,
        Ticket: {
          ...fixtureMetadata.models.Ticket,
          fields: {
            ...fixtureMetadata.models.Ticket.fields,
            assignee: { ...fixtureMetadata.models.Ticket.fields.assignee, isList: true },
          },
        },
      },
    };
    expect(() => createListQueryCompiler(whitelists.tickets, toMany)).toThrow(/to-one/);
  });
});

function parsedQuery(filters: readonly ParsedFilter[] = []): ParsedListQuery {
  return { page: 1, perPage: 10, sort: [], filters, searchTerms: [] };
}

function withField(
  whitelist: ResourceWhitelist,
  path: string,
  patch: Record<string, unknown>,
): ResourceWhitelist['fields'] {
  const fields = new Map(whitelist.fields);
  const field = fields.get(path);
  if (!field) throw new Error(path);
  fields.set(path, { ...field, ...patch });
  return fields;
}
