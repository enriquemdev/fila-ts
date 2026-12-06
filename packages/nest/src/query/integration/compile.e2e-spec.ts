/**
 * The query compiler against real Postgres (WP1.1 acceptance 2): every row of the semantics in
 * docs/protocol.md §5–§6 is checked on the database, through parse → compile → Prisma, with the
 * example app's resources (customers, products, orders) and the fixture's (teams, people, tickets).
 */
import {
  type AnyResource,
  defineResource,
  deriveWhitelist,
  type ModelMetadata,
  parseListQuery,
  type QueryParams,
  type ResourceWhitelist,
} from '@fila-ts/core';
import { customers, orders, products } from '@fila-ts/example-resources';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRecordSerializer, type RecordSerializer } from '../../prisma/serialize.ts';
import { createListQueryCompiler, type ListQueryCompiler } from '../compile.ts';
import { fixtureMetadata, people, teams, tickets } from '../test/fixtures.ts';
import type { WhereInput } from '../types.ts';
import { connect, type Delegate, type FixtureClient, generatedMetadata } from './db.ts';

/**
 * The example resources only filter some columns; these variants (same models and schemas, more
 * filters) let the suite filter by `name`, `total` and `price` too.
 */
const customerFilters = defineResource('customer-filters', {
  model: 'Customer',
  schema: customers.schema,
  input: customers.input,
  table: {
    columns: [{ type: 'text', field: 'name' }],
    filters: [{ type: 'text', field: 'name' }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});
const orderFilters = defineResource('order-filters', {
  model: 'Order',
  schema: orders.schema,
  input: orders.input,
  // `customerId` is in `input`, so its `belongsTo` must be declared (Gate F1 I1).
  relations: orders.relations,
  table: {
    columns: [{ type: 'text', field: 'reference' }],
    filters: [{ type: 'select', field: 'total', options: [{ value: 0, label: 'Zero' }] }],
  },
  form: { fields: [{ type: 'text', name: 'reference' }] },
});
const productFilters = defineResource('product-filters', {
  model: 'Product',
  schema: products.schema,
  input: products.input,
  table: {
    columns: [{ type: 'text', field: 'name' }],
    filters: [{ type: 'select', field: 'price', options: [{ value: 0, label: 'Zero' }] }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

let prisma: FixtureClient;
let queries: string[];
let metadata: ModelMetadata;

interface Subject {
  readonly compiler: ListQueryCompiler;
  readonly serialize: RecordSerializer;
  readonly delegate: () => Delegate;
  readonly label: string;
}
const subjects = new Map<string, Subject>();
const id = new Map<string, number>();

beforeAll(async () => {
  ({ prisma, queries } = await connect());
  metadata = await generatedMetadata();
  const register = (resource: AnyResource, label: string, delegate: () => Delegate) => {
    const whitelist = deriveWhitelist(resource, metadata);
    subjects.set(resource.name, {
      compiler: createListQueryCompiler(whitelist, metadata),
      serialize: createRecordSerializer(whitelist, metadata),
      delegate,
      label,
    });
  };
  register(customers, 'name', () => prisma.customer);
  register(products, 'name', () => prisma.product);
  register(orders, 'reference', () => prisma.order);
  register(teams, 'name', () => prisma.team);
  register(people, 'name', () => prisma.person);
  register(tickets, 'title', () => prisma.ticket);
  register(customerFilters, 'name', () => prisma.customer);
  register(orderFilters, 'reference', () => prisma.order);
  register(productFilters, 'name', () => prisma.product);
  await seed();
});

afterAll(async () => {
  await prisma?.$disconnect();
});

async function seed(): Promise<void> {
  const customerRows: [string, string, string | null][] = [
    ['Ada Lovelace', 'ada@example.com', null],
    ['Lovelace, Ada', 'ada.l@example.com', '+34 600 000 000'],
    ['100% Cotton', 'cotton@example.com', null],
    ['100 Cotton', 'cotton2@example.com', '+34 611'],
    ['under_score', 'u1@example.com', null],
    ['underXscore', 'u2@example.com', null],
    ['back\\slash', 'b1@example.com', null],
    ['backslash', 'b2@example.com', null],
    ['ADA BYRON', 'byron@example.com', null],
  ];
  for (const [name, email, phone] of customerRows) {
    id.set(name, (await prisma.customer.create({ data: { name, email, phone } })).id as number);
  }
  for (const [name, sku, price] of [
    ['Mug', 'MUG-1', '9.90'],
    ['Pricey', 'P-2', '12345678.99'],
    ['Cheap', 'C-3', '0.10'],
  ] as const) {
    await prisma.product.create({ data: { name, sku, price } });
  }
  const orderRows: [string, string, string, string, string | null, string][] = [
    ['ORD-1', 'pending', 'Ada Lovelace', '10.00', null, '2026-03-01T23:59:59.999Z'],
    ['ORD-2', 'shipped', 'Ada Lovelace', '9999999999.99', 'fragile', '2026-03-02T00:00:00.000Z'],
    ['ORD-3', 'cancelled', 'Lovelace, Ada', '0.01', 'gift 100%', '2026-03-02T23:59:59.999Z'],
    ['ORD-4', 'delivered', '100% Cotton', '1234567890.12', null, '2026-03-03T00:00:00.000Z'],
    ['ord-5', 'pending', 'ADA BYRON', '1234567890.11', '', '2026-03-02T12:00:00.000Z'],
  ];
  for (const [reference, status, customer, total, notes, createdAt] of orderRows) {
    const order = await prisma.order.create({
      data: {
        reference,
        status,
        customerId: id.get(customer),
        total,
        notes,
        createdAt: new Date(createdAt),
      },
    });
    id.set(reference, order.id as number);
  }
  for (const [name, code] of [
    ['Core', 'CORE'],
    ['Ops', null],
    ['R_D', 'r%d'],
  ] as const) {
    id.set(name, (await prisma.team.create({ data: { name, code } })).id as number);
  }
  const peopleRows: Record<string, unknown>[] = [
    {
      name: 'Ada',
      nickname: 'ada',
      status: 'active',
      active: true,
      score: 1.5,
      big: 9007199254740991n,
      balance: '12345678901234567890.0000000001',
      birthday: new Date('1815-12-10'),
      seenAt: new Date('2026-03-02T10:00:00Z'),
      teamId: id.get('Core'),
    },
    {
      name: 'Bob',
      balance: '12345678901234567890.0000000002',
      birthday: new Date('2026-03-02'),
      teamId: id.get('Ops'),
    },
    {
      name: 'Carol',
      nickname: 'caz',
      status: 'blocked',
      active: false,
      score: -2.5,
      big: -1n,
      balance: '0.10',
      birthday: new Date('9999-12-31'),
      seenAt: new Date('2026-03-01T23:59:59.999Z'),
      teamId: id.get('R_D'),
    },
    {
      name: 'Dan',
      nickname: 'DAN_the_man',
      status: 'active',
      active: true,
      score: 1.5,
      big: 0n,
      balance: '0',
      birthday: new Date('0001-01-01'),
      seenAt: new Date('9999-12-31T23:59:59.999Z'),
      teamId: id.get('Ops'),
    },
    { name: 'Eve', teamId: id.get('Core') },
  ];
  for (const data of peopleRows) {
    id.set(data.name as string, (await prisma.person.create({ data })).id as number);
  }
  for (const [title, assignee] of [
    ['Fix login', 'Ada'],
    ['Write docs', null],
    ['Deploy', 'Bob'],
    ['Review', 'Carol'],
    ['Plan', 'Dan'],
  ] as const) {
    const assigneeId = assignee ? id.get(assignee) : null;
    id.set(title, (await prisma.ticket.create({ data: { title, assigneeId } })).id as number);
  }
}

function subject(name: string): Subject {
  const found = subjects.get(name);
  if (!found) throw new Error(name);
  return found;
}

/** parse → compile → findMany + count in one transaction (as the server does). */
async function list(name: string, params: QueryParams, scope?: WhereInput) {
  const { compiler, delegate, serialize } = subject(name);
  const parsed = parseListQuery(params, compiler.whitelist);
  if (!parsed.ok) throw new Error(`parse failed: ${JSON.stringify(parsed.error)}`);
  const query = compiler.list(parsed.value, { scope });
  const [rows, total] = (await prisma.$transaction([
    delegate().findMany(query.findMany),
    delegate().count(query.count),
  ])) as [Record<string, unknown>[], number];
  return { rows, total, records: rows.map(serialize) };
}

/** Labels of every matching row, in the query's order; checks that `total` matches. */
async function labels(name: string, params: QueryParams = {}, scope?: WhereInput) {
  const { rows, total } = await list(name, { perPage: '100', ...params }, scope);
  expect(total).toBe(rows.length);
  return rows.map((row) => row[subject(name).label]);
}

const filtered = async (name: string, ...filters: unknown[]) =>
  (await labels(name, { filters: JSON.stringify(filters) })).sort();
const f = (field: string, operator: string, value?: unknown) => ({ field, operator, value });

describe('literal LIKE semantics (protocol §5.6)', () => {
  it.each([
    ['contains %', f('name', 'contains', '100%'), ['100% Cotton']],
    ['contains _', f('name', 'contains', 'under_'), ['under_score']],
    ['contains \\', f('name', 'contains', '\\'), ['back\\slash']],
    ['startswith %', f('name', 'startswith', '100%'), ['100% Cotton']],
    ['endswith _', f('name', 'endswith', '_SCORE'), ['under_score']],
  ])('%s', async (_label, filter, expected) => {
    expect(await filtered('customer-filters', filter)).toEqual(expected);
  });

  it('eq is literal and case-insensitive (Prisma compiles it to ILIKE)', async () => {
    expect(await filtered('customers', f('email', 'eq', 'COTTON@example.com'))).toEqual([
      '100% Cotton',
    ]);
    queries.length = 0;
    expect(await filtered('customers', f('email', 'eq', '_otton@example.com'))).toEqual([]);
    expect(queries.join('\n')).toMatch(/ILIKE \$1[\s\S]*\\\\_otton@example\.com/);
  });

  it('in is case-insensitive and never a pattern (LOWER(col) IN …)', async () => {
    queries.length = 0;
    expect(
      await filtered('customers', f('email', 'in', ['ADA@EXAMPLE.COM', '%@example.com'])),
    ).toEqual(['Ada Lovelace']);
    expect(queries.join('\n')).toMatch(
      /LOWER\("fila_nest_it"\."Customer"\."email"\) IN \(LOWER\(\$1\),LOWER\(\$2\)\)/,
    );
  });

  it('ne and ncontains are literal too', async () => {
    const all = (await filtered('customers')).length;
    expect(await filtered('customers', f('email', 'ne', '%'))).toHaveLength(all);
    expect(await filtered('customer-filters', f('name', 'ncontains', '%'))).toHaveLength(all - 1);
  });
});

describe('NULL in negative operators (protocol §5.4)', () => {
  it.each([
    ['ne on a nullable string', 'customers', f('phone', 'ne', '+34 611'), 8],
    ['nin on a nullable string', 'customers', f('phone', 'nin', ['+34 611', '+34 600 000 000']), 7],
    ['ncontains on a nullable string', 'customers', f('phone', 'ncontains', '+34'), 7],
  ])('%s keeps the NULL rows', async (_label, name, filter, count) => {
    expect(await filtered(name, filter)).toHaveLength(count);
  });

  it('positive operators drop NULL rows', async () => {
    expect(await filtered('customers', f('phone', 'contains', '+34'))).toEqual([
      '100 Cotton',
      'Lovelace, Ada',
    ]);
  });

  it('enum, boolean, number, date and date-time', async () => {
    expect(await filtered('people', f('status', 'ne', 'active'))).toEqual(['Bob', 'Carol', 'Eve']);
    expect(await filtered('people', f('status', 'nin', ['blocked']))).toEqual([
      'Ada',
      'Bob',
      'Dan',
      'Eve',
    ]);
    expect(await filtered('people', f('active', 'ne', true))).toEqual(['Bob', 'Carol', 'Eve']);
    expect(await filtered('people', f('score', 'ne', 1.5))).toEqual(['Bob', 'Carol', 'Eve']);
    expect(await filtered('people', f('birthday', 'ne', '2026-03-02'))).toEqual([
      'Ada',
      'Carol',
      'Dan',
      'Eve',
    ]);
    expect(await filtered('people', f('seenAt', 'ne', '2026-03-02'))).toEqual([
      'Bob',
      'Carol',
      'Dan',
      'Eve',
    ]);
    expect(await filtered('people', f('active', 'null'))).toEqual(['Bob', 'Eve']);
    expect(await filtered('people', f('active', 'nnull'))).toEqual(['Ada', 'Carol', 'Dan']);
  });

  it('nullable foreign key', async () => {
    expect(await filtered('tickets', f('assigneeId', 'nin', [id.get('Ada')]))).toEqual([
      'Deploy',
      'Plan',
      'Review',
      'Write docs',
    ]);
  });

  it('in: [] matches nothing, nin: [] everything', async () => {
    expect(await filtered('people', f('nickname', 'in', []))).toEqual([]);
    expect(await filtered('people', f('nickname', 'nin', []))).toHaveLength(5);
  });
});

describe('relation paths', () => {
  it('optional relation: no related record reads as NULL', async () => {
    expect(await filtered('tickets', f('assignee.name', 'ne', 'ADA'))).toEqual([
      'Deploy',
      'Plan',
      'Review',
      'Write docs',
    ]);
    expect(await filtered('tickets', f('assignee.name', 'eq', 'ada'))).toEqual(['Fix login']);
    expect(await filtered('tickets', f('assignee.name', 'null'))).toEqual(['Write docs']);
    expect(await filtered('tickets', f('assignee.name', 'nnull'))).toHaveLength(4);
  });

  it('optional relation with a nullable attribute', async () => {
    // Nicknames: Ada "ada", Bob NULL, Carol "caz", Dan "DAN_the_man"; "Write docs" has no assignee.
    expect(await filtered('tickets', f('assignee.nickname', 'ncontains', 'A'))).toEqual([
      'Deploy',
      'Write docs',
    ]);
    expect(await filtered('tickets', f('assignee.nickname', 'null'))).toEqual([
      'Deploy',
      'Write docs',
    ]);
    expect(await filtered('tickets', f('assignee.nickname', 'nnull'))).toEqual([
      'Fix login',
      'Plan',
      'Review',
    ]);
    expect(await filtered('tickets', f('assignee.nickname', 'contains', 'n_t'))).toEqual(['Plan']);
    expect(await filtered('tickets', f('assignee.nickname', 'in', ['CAZ']))).toEqual(['Review']);
  });

  it('required relation with a nullable attribute', async () => {
    expect(await filtered('people', f('team.code', 'ne', 'core'))).toEqual(['Bob', 'Carol', 'Dan']);
    expect(await filtered('people', f('team.code', 'null'))).toEqual(['Bob', 'Dan']);
    expect(await filtered('people', f('team.code', 'nnull'))).toEqual(['Ada', 'Carol', 'Eve']);
    expect(await filtered('people', f('team.code', 'contains', '%'))).toEqual(['Carol']);
    expect(await filtered('people', f('team.name', 'eq', 'r_d'))).toEqual(['Carol']);
  });

  it('required relation (example orders → customer)', async () => {
    expect(
      await filtered('orders', f('customerId', 'in', [id.get('Ada Lovelace'), '999999'])),
    ).toEqual(['ORD-1', 'ORD-2']);
  });
});

describe('numbers', () => {
  it('decimal filters keep every digit (canonical strings, never floats)', async () => {
    expect(await filtered('people', f('balance', 'eq', '12345678901234567890.0000000001'))).toEqual(
      ['Ada'],
    );
    expect(await filtered('people', f('balance', 'gt', '12345678901234567890.0000000001'))).toEqual(
      ['Bob'],
    );
    expect(await filtered('people', f('balance', 'in', ['0.100', 0]))).toEqual(['Carol', 'Dan']);
    expect(await filtered('order-filters', f('total', 'eq', '1234567890.12'))).toEqual(['ORD-4']);
    expect(
      await filtered('order-filters', f('total', 'between', ['1234567890.11', '1234567890.11'])),
    ).toEqual(['ord-5']);
    expect(await filtered('product-filters', f('price', 'lt', 1))).toEqual(['Cheap']);
  });

  it('decimals are serialized as canonical strings', async () => {
    const { records } = await list('people', {
      filters: JSON.stringify([f('balance', 'nnull')]),
      sort: 'balance',
    });
    expect(records.map((record) => record.balance)).toEqual([
      '0',
      '0.1',
      '12345678901234567890.0000000001',
      '12345678901234567890.0000000002',
    ]);
    const orderRecords = (await list('orders', { sort: '-total' })).records;
    expect(orderRecords.map((record) => record.total)).toEqual([
      '9999999999.99',
      '1234567890.12',
      '1234567890.11',
      '10',
      '0.01',
    ]);
  });

  it('BigInt and Float', async () => {
    expect(await filtered('people', f('big', 'eq', '9007199254740991'))).toEqual(['Ada']);
    expect(await filtered('people', f('big', 'lt', 0))).toEqual(['Carol']);
    expect(await filtered('people', f('score', 'between', [1, 2]))).toEqual(['Ada', 'Dan']);
    const { records } = await list('people', {
      filters: JSON.stringify([f('big', 'eq', '9007199254740991')]),
    });
    expect(records[0]?.big).toBe('9007199254740991');
  });
});

describe('dates: a day is the whole UTC day (protocol §5.3)', () => {
  it.each([
    ['eq', '2026-03-02', ['ORD-2', 'ORD-3', 'ord-5']],
    ['ne', '2026-03-02', ['ORD-1', 'ORD-4']],
    ['lt', '2026-03-02', ['ORD-1']],
    ['lte', '2026-03-02', ['ORD-1', 'ORD-2', 'ORD-3', 'ord-5']],
    ['gt', '2026-03-02', ['ORD-4']],
    ['gte', '2026-03-02', ['ORD-2', 'ORD-3', 'ORD-4', 'ord-5']],
  ])('datetime %s day', async (operator, value, expected) => {
    expect(await filtered('orders', f('createdAt', operator, value))).toEqual(expected);
  });

  it('datetime between days, and instants', async () => {
    expect(
      await filtered('orders', f('createdAt', 'between', ['2026-03-01', '2026-03-02'])),
    ).toEqual(['ORD-1', 'ORD-2', 'ORD-3', 'ord-5']);
    expect(await filtered('orders', f('createdAt', 'eq', '2026-03-02T01:00:00+01:00'))).toEqual([
      'ORD-2',
    ]);
    expect(
      await filtered(
        'orders',
        f('createdAt', 'between', ['2026-03-02T00:00:00.001Z', '2026-03-03']),
      ),
    ).toEqual(['ORD-3', 'ORD-4', 'ord-5']);
  });

  it('@db.Date columns and the range limits', async () => {
    expect(await filtered('people', f('birthday', 'eq', '2026-03-02'))).toEqual(['Bob']);
    expect(await filtered('people', f('birthday', 'lte', '9999-12-31'))).toEqual([
      'Ada',
      'Bob',
      'Carol',
      'Dan',
    ]);
    expect(await filtered('people', f('birthday', 'eq', '9999-12-31'))).toEqual(['Carol']);
    expect(await filtered('people', f('birthday', 'gt', '9999-12-31'))).toEqual([]);
    expect(await filtered('people', f('birthday', 'lt', '0001-01-02'))).toEqual(['Dan']);
    expect(
      await filtered('people', f('birthday', 'between', ['1815-12-10', '1815-12-10'])),
    ).toEqual(['Ada']);
    expect(await filtered('people', f('seenAt', 'eq', '9999-12-31'))).toEqual(['Dan']);
    expect(await filtered('people', f('seenAt', 'lte', '2026-03-01'))).toEqual(['Carol']);
  });

  it('serializes @db.Date as YYYY-MM-DD and date-times as ISO', async () => {
    const { records } = await list('people', {
      filters: JSON.stringify([f('name', 'eq', 'Carol')]),
    });
    expect(records[0]).toMatchObject({
      birthday: '9999-12-31',
      seenAt: '2026-03-01T23:59:59.999Z',
    });
  });
});

describe('search (protocol §6)', () => {
  it('every term must match some field, through relations too', async () => {
    expect((await labels('orders', { search: 'ada ord-2' })).sort()).toEqual(['ORD-2']);
    expect((await labels('orders', { search: 'LOVELACE ada' })).sort()).toEqual([
      'ORD-1',
      'ORD-2',
      'ORD-3',
    ]);
    expect((await labels('orders', { search: 'ada' })).sort()).toEqual([
      'ORD-1',
      'ORD-2',
      'ORD-3',
      'ord-5',
    ]);
    expect((await labels('orders', { search: 'byron@example' })).sort()).toEqual(['ord-5']);
    expect((await labels('tickets', { search: 'ada fix' })).sort()).toEqual(['Fix login']);
    expect((await labels('people', { search: 'core ada' })).sort()).toEqual(['Ada']);
  });

  it('is literal', async () => {
    expect(await labels('customers', { search: '100%' })).toEqual(['100% Cotton']);
    expect(await labels('people', { search: 'r%d' })).toEqual(['Carol']);
    expect(await labels('people', { search: 'n_t' })).toEqual(['Dan']);
  });

  it('is ANDed with filters and with the scope', async () => {
    const filters = JSON.stringify([f('status', 'eq', 'pending')]);
    expect((await labels('orders', { search: 'ada', filters })).sort()).toEqual(['ORD-1', 'ord-5']);
    const scope = { customerId: id.get('Ada Lovelace') };
    expect((await labels('orders', { search: 'ord' }, scope)).sort()).toEqual(['ORD-1', 'ORD-2']);
  });
});

describe('order, tie-breaker and pagination', () => {
  const ids = (names: string[]) => names.map((name) => id.get(name));

  it('sorts through a required relation, ties broken by id asc', async () => {
    const { rows } = await list('people', { sort: 'team.name' });
    expect(rows.map((row) => row.id)).toEqual(ids(['Ada', 'Eve', 'Bob', 'Dan', 'Carol']));
    const desc = await list('people', { sort: '-team.name' });
    expect(desc.rows.map((row) => row.id)).toEqual(ids(['Carol', 'Bob', 'Dan', 'Ada', 'Eve']));
  });

  it('sorts through an optional relation, NULLs as Postgres does', async () => {
    expect(await labels('tickets', { sort: 'assignee.name' })).toEqual([
      'Fix login',
      'Deploy',
      'Review',
      'Plan',
      'Write docs',
    ]);
    expect(await labels('tickets', { sort: '-assignee.name' })).toEqual([
      'Write docs',
      'Plan',
      'Review',
      'Deploy',
      'Fix login',
    ]);
  });

  it('applies defaultSort when the request has no sort', async () => {
    expect(await labels('orders')).toEqual(['ORD-4', 'ORD-3', 'ord-5', 'ORD-2', 'ORD-1']);
  });

  it('paginates with a stable order and the real total', async () => {
    const page = await list('people', { sort: 'team.name', page: '2', perPage: '2' });
    expect(page.rows.map((row) => row.id)).toEqual(ids(['Bob', 'Dan']));
    expect(page.total).toBe(5);
    const beyond = await list('people', { page: '4', perPage: '2' });
    expect(beyond).toMatchObject({ rows: [], total: 5 });
  });
});

describe('getMany and records', () => {
  it('getMany is a list with an id `in` filter; unknown ids are skipped', async () => {
    const { records, total } = await list('orders', {
      perPage: '100',
      filters: JSON.stringify([f('id', 'in', [id.get('ORD-1'), String(id.get('ORD-4')), 999_999])]),
    });
    expect(total).toBe(2);
    expect(records.map((record) => record.reference).sort()).toEqual(['ORD-1', 'ORD-4']);
  });

  it('returns exactly the record schema plus the embedded relation', async () => {
    const { records } = await list('orders', {
      filters: JSON.stringify([f('id', 'eq', id.get('ORD-4'))]),
    });
    expect(records).toEqual([
      {
        id: id.get('ORD-4'),
        reference: 'ORD-4',
        status: 'delivered',
        customerId: id.get('100% Cotton'),
        total: '1234567890.12',
        notes: null,
        createdAt: '2026-03-03T00:00:00.000Z',
        updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
        customer: { id: id.get('100% Cotton'), name: '100% Cotton' },
      },
    ]);
    const { records: withoutAssignee } = await list('tickets', {
      filters: JSON.stringify([f('assignee.name', 'null')]),
    });
    expect(withoutAssignee[0]).toMatchObject({ assigneeId: null, assignee: null });
  });

  it('every example resource and fixture resource compiles and runs its default list', async () => {
    for (const name of subjects.keys()) {
      const { rows, total } = await list(name, {});
      expect(total).toBeGreaterThan(0);
      expect(rows.length).toBe(Math.min(total, subject(name).compiler.whitelist.perPage.default));
    }
  });
});

describe('generated metadata', () => {
  it('matches the fixture metadata used by the unit tests', () => {
    for (const model of ['Team', 'Person', 'Ticket'] as const) {
      expect(metadata.models[model]).toEqual(fixtureMetadata.models[model]);
    }
    expect(metadata.enums.PersonStatus).toEqual(fixtureMetadata.enums.PersonStatus);
    expect(metadata.constraints).toMatchObject(fixtureMetadata.constraints);
  });

  it('example resources derive their whitelist from it without issues', () => {
    for (const resource of [customers, products, orders]) {
      const whitelist: ResourceWhitelist = deriveWhitelist(resource, metadata);
      expect(whitelist.model).toBe(resource.model);
    }
  });
});
