import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  type CrudFilter,
  compileCustomerListQuery,
  compileFilters,
  compileSearch,
  compileSort,
  listQuerySchema,
} from './customers.query.js';

const filters = (value: CrudFilter[] | unknown) => compileFilters(JSON.stringify(value));

/** Runs `fn`, expects a BadRequestException and returns its message. */
function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { message: string }).message;
  }
  throw new Error('expected a BadRequestException');
}

describe('listQuerySchema', () => {
  it('applies defaults and coerces numbers', () => {
    expect(listQuerySchema.parse({})).toEqual({ page: 1, perPage: 25 });
    expect(listQuerySchema.parse({ page: '3', perPage: '100' })).toMatchObject({
      page: 3,
      perPage: 100,
    });
  });

  it.each([
    [{ perPage: '101' }],
    [{ perPage: '0' }],
    [{ page: '0' }],
    [{ page: 'x' }],
    [{ unknown: '1' }],
  ])('rejects %o', (input) => {
    expect(listQuerySchema.safeParse(input).success).toBe(false);
  });
});

describe('compileCustomerListQuery', () => {
  it('paginates with skip/take and sorts by -createdAt by default', () => {
    expect(compileCustomerListQuery({ page: 3, perPage: 10 })).toEqual({
      where: {},
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: 20,
      take: 10,
    });
  });

  it('ANDs search and filters', () => {
    const { where } = compileCustomerListQuery({
      page: 1,
      perPage: 25,
      search: 'ann',
      filters: JSON.stringify([{ field: 'email', operator: 'endswith', value: '.org' }]),
    });
    expect(where).toEqual({
      AND: [compileSearch('ann'), { email: { endsWith: '.org', mode: 'insensitive' } }],
    });
  });
});

describe('compileSort', () => {
  it('parses -field,field and adds an id tie-breaker', () => {
    expect(compileSort('-createdAt, name')).toEqual([
      { createdAt: 'desc' },
      { name: 'asc' },
      { id: 'asc' },
    ]);
  });

  it('ignores repeated fields', () => {
    expect(compileSort('name,-name')).toEqual([{ name: 'asc' }, { id: 'asc' }]);
  });

  it.each(['phone', 'updatedAt', 'id', '__proto__', 'orders'])('rejects "%s"', (field) => {
    expect(messageOf(() => compileSort(field))).toMatch(`Sorting by "${field}" is not allowed`);
  });

  it('limits the number of sort fields', () => {
    expect(messageOf(() => compileSort('name,email,createdAt,-name'))).toMatch('At most 3');
  });
});

describe('compileSearch', () => {
  it('ORs a case-insensitive contains over name, email and phone', () => {
    expect(compileSearch('Foo')).toEqual({
      OR: [
        { name: { contains: 'Foo', mode: 'insensitive' } },
        { email: { contains: 'Foo', mode: 'insensitive' } },
        { phone: { contains: 'Foo', mode: 'insensitive' } },
      ],
    });
    expect(compileSearch('')).toBeUndefined();
    expect(compileSearch(undefined)).toBeUndefined();
  });
});

describe('compileFilters', () => {
  it.each<[CrudFilter, unknown]>([
    [
      { field: 'name', operator: 'eq', value: 'Ann' },
      { name: { equals: 'Ann', mode: 'insensitive' } },
    ],
    [
      { field: 'name', operator: 'ne', value: 'Ann' },
      { NOT: { name: { equals: 'Ann', mode: 'insensitive' } } },
    ],
    [
      { field: 'email', operator: 'contains', value: 'exa' },
      { email: { contains: 'exa', mode: 'insensitive' } },
    ],
    [
      { field: 'email', operator: 'startswith', value: 'a' },
      { email: { startsWith: 'a', mode: 'insensitive' } },
    ],
    [
      { field: 'name', operator: 'in', value: ['a', 'b'] },
      { name: { in: ['a', 'b'], mode: 'insensitive' } },
    ],
    [
      { field: 'name', operator: 'nin', value: ['a'] },
      { NOT: { name: { in: ['a'], mode: 'insensitive' } } },
    ],
    [{ field: 'phone', operator: 'null', value: true }, { phone: null }],
    [{ field: 'phone', operator: 'nnull', value: true }, { NOT: { phone: null } }],
    [
      { field: 'createdAt', operator: 'gte', value: '2026-01-02' },
      { createdAt: { gte: new Date('2026-01-02T00:00:00.000Z') } },
    ],
    [
      { field: 'createdAt', operator: 'lte', value: '2026-01-02' },
      { createdAt: { lt: new Date('2026-01-03T00:00:00.000Z') } },
    ],
    [
      { field: 'createdAt', operator: 'lte', value: '2026-01-02T10:00:00+02:00' },
      { createdAt: { lte: new Date('2026-01-02T08:00:00.000Z') } },
    ],
    [
      { field: 'createdAt', operator: 'eq', value: '2026-01-02' },
      {
        createdAt: {
          gte: new Date('2026-01-02T00:00:00.000Z'),
          lt: new Date('2026-01-03T00:00:00.000Z'),
        },
      },
    ],
    [
      { field: 'createdAt', operator: 'between', value: ['2026-01-01', '2026-01-31'] },
      {
        AND: [
          { createdAt: { gte: new Date('2026-01-01T00:00:00.000Z') } },
          { createdAt: { lt: new Date('2026-02-01T00:00:00.000Z') } },
        ],
      },
    ],
    [
      { field: 'createdAt', operator: 'between', value: [null, '2026-01-31T12:00:00Z'] },
      { createdAt: { lte: new Date('2026-01-31T12:00:00.000Z') } },
    ],
  ])('%o', (filter, expected) => {
    expect(filters([filter])).toEqual(expected);
  });

  it('compiles nested and/or', () => {
    expect(
      filters([
        { field: 'name', operator: 'contains', value: 'a' },
        {
          operator: 'or',
          value: [
            { field: 'phone', operator: 'null', value: true },
            {
              operator: 'and',
              value: [
                { field: 'email', operator: 'endswith', value: '.org' },
                { field: 'createdAt', operator: 'gte', value: '2026-01-01' },
              ],
            },
          ],
        },
      ]),
    ).toEqual({
      AND: [
        { name: { contains: 'a', mode: 'insensitive' } },
        {
          OR: [
            { phone: null },
            {
              AND: [
                { email: { endsWith: '.org', mode: 'insensitive' } },
                { createdAt: { gte: new Date('2026-01-01T00:00:00.000Z') } },
              ],
            },
          ],
        },
      ],
    });
  });

  it('skips filters without a value (cleared inputs)', () => {
    expect(
      filters([
        { field: 'name', operator: 'contains', value: '' },
        { field: 'email', operator: 'eq' },
        { field: 'createdAt', operator: 'between', value: [null, null] },
        { operator: 'or', value: [] },
      ]),
    ).toBeUndefined();
    expect(compileFilters(undefined)).toBeUndefined();
    expect(filters([])).toBeUndefined();
  });

  describe('rejects with 400', () => {
    it.each<[unknown, string]>([
      [[{ field: 'id', operator: 'eq', value: 1 }], 'Filtering by "id" is not allowed'],
      [[{ field: 'updatedAt', operator: 'gte', value: '2026-01-01' }], 'Filtering by "updatedAt"'],
      [[{ field: 'orders', operator: 'eq', value: 1 }], 'Filtering by "orders"'],
      [[{ field: 'constructor', operator: 'eq', value: 'x' }], 'Filtering by "constructor"'],
      [[{ field: 'customer.name', operator: 'eq', value: 'x' }], 'Filtering by "customer.name"'],
      [[{ field: 'name', operator: 'gte', value: 'a' }], 'Operator "gte" is not supported'],
      [[{ field: 'name', operator: 'regex', value: '.*' }], 'Operator "regex" is not supported'],
      [[{ field: 'createdAt', operator: 'contains', value: '2026' }], 'Operator "contains"'],
      [[{ field: 'name', operator: 'null', value: true }], 'it is never null'],
      [[{ field: 'createdAt', operator: 'gte', value: '01/02/2026' }], 'expects an ISO date'],
      [[{ field: 'createdAt', operator: 'gte', value: '2026-13-45' }], 'expects an ISO date'],
      [[{ field: 'createdAt', operator: 'between', value: '2026-01-01' }], '[from, to]'],
      [[{ field: 'name', operator: 'eq', value: { contains: 'x' } }], 'expects a string'],
      [[{ field: 'name', operator: 'eq', value: 'x'.repeat(256) }], 'expects a string'],
      [[{ field: 'name', operator: 'in', value: 'x' }], 'expects an array'],
      [{ field: 'name', operator: 'eq', value: 'x' }, 'expected an array'],
      [[{ operator: 'and', value: 'x' }], 'Invalid filters'],
      [
        [
          {
            operator: 'or',
            value: [
              {
                operator: 'or',
                value: [{ operator: 'or', value: [{ operator: 'or', value: [] }] }],
              },
            ],
          },
        ],
        'nesting deeper than 3',
      ],
      [
        Array.from({ length: 51 }, () => ({ field: 'name', operator: 'eq', value: 'x' })),
        'more than 50 conditions',
      ],
    ])('%j', (input, message) => {
      expect(messageOf(() => filters(input))).toContain(message);
    });

    it('invalid JSON', () => {
      expect(messageOf(() => compileFilters('[{'))).toBe('Invalid filters: not valid JSON');
    });
  });
});
