/**
 * Per-relation options scope (WP2.9, docs/protocol.md §19.3).
 *
 * 1. The example app: `orders.customer` never offers customers with an undeliverable (`.invalid`)
 *    email, and refuses them on write with the same 422 as a nonexistent id.
 * 2. A module of its own: a user-dependent relation scope in `and` and `replace` mode, the
 *    context it gets (operation, record), the 401→404→403→422 order and failing closed.
 */
import { customers, orders } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule, type RelationScopeContext } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { UNDELIVERABLE_EMAIL_SUFFIX } from '../src/fila/fila.config.js';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { filtersParam, seedFila } from './fila-fixtures.js';

const API = '/api/admin';
const ORDERS = `${API}/orders`;
const OPTIONS = `${ORDERS}/options/customer`;
const NOT_FOUND = { customerId: ['The selected customer does not exist'] };
const order = (customerId: unknown) => ({ reference: 'ORD-900', customerId, total: '9.00' });

interface Option {
  readonly value: number;
  readonly label: string;
}
const values = (body: { data: readonly Option[] }) => body.data.map((option) => option.value);

describe('Relation options scope on the example orders (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  let mallory: number;

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await seedFila(prisma);
    // #4: an undeliverable customer; order #5 still points at it (picked before it became so).
    mallory = (
      await prisma.customer.create({
        data: { name: 'Mallory', email: `mallory@example${UNDELIVERABLE_EMAIL_SUFFIX}` },
      })
    ).id;
    await prisma.order.create({
      data: { reference: 'ORD-005', status: 'pending', customerId: mallory, total: '5.00' },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('options ?search= never offers it; ?ids= still labels the current value', async () => {
    const all = await http().get(OPTIONS).expect(200);
    expect(values(all.body)).not.toContain(mallory);
    expect(values(all.body).sort()).toEqual([1, 2, 3]);
    expect((await http().get(OPTIONS).query({ search: 'Mall' }).expect(200)).body.data).toEqual([]);
    expect(
      (await http().get(OPTIONS).query({ search: 'example.invalid' }).expect(200)).body.data,
    ).toEqual([]);

    // The edit form of order #5 must show its current customer's name.
    const labels = await http()
      .get(OPTIONS)
      .query({ ids: [String(mallory), '1'] })
      .expect(200);
    expect(labels.body.data).toEqual(
      expect.arrayContaining([
        { value: mallory, label: 'Mallory' },
        { value: 1, label: 'Ada Lovelace' },
      ]),
    );
  });

  it('crafted options params cannot widen it (400)', async () => {
    for (const query of [
      { scope: 'none' },
      { where: '{}' },
      { targetScope: 'replace' },
      { filters: filtersParam([{ field: 'email', operator: 'endsWith', value: '.invalid' }]) },
      { search: 'Mall', withTrashed: 'true' },
      { search: 'Mall', trashed: 'with' },
      { 'search[email]': 'mallory' },
    ]) {
      await http().get(OPTIONS).query(query).expect(400);
    }
    // An array in place of the search string is a 400 too, never a wider match.
    await http().get(`${OPTIONS}?search=Mall&search=Ada`).expect(400);
  });

  it('create: an out-of-scope id is the same 422 as a nonexistent one (no oracle)', async () => {
    const outside = await http().post(ORDERS).send(order(mallory)).expect(422);
    const missing = await http().post(ORDERS).send(order(999)).expect(422);
    expect(outside.body).toEqual(missing.body);
    expect(outside.body).toMatchObject({ code: 'validation', errors: NOT_FOUND });
    expect(await prisma.order.count({ where: { reference: 'ORD-900' } })).toBe(0);
    await http().post(ORDERS).send(order(2)).expect(201);
  });

  it('update: changing the customer to an out-of-scope one is a 422; other edits still work', async () => {
    const res = await http().patch(`${ORDERS}/1`).send({ customerId: mallory }).expect(422);
    expect(res.body.errors).toEqual(NOT_FOUND);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: 1 } })).customerId).toBe(1);
    // Order #5 keeps its customer when another field is edited (the FK is not sent).
    await http().patch(`${ORDERS}/5`).send({ notes: 'still Mallory' }).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: 5 } })).customerId).toBe(mallory);
  });

  it('a policy 403 and a 404 come before the 422', async () => {
    const viewer = { 'x-fila-demo-role': 'viewer' };
    await http().post(ORDERS).set(viewer).send(order(mallory)).expect(403);
    await http().patch(`${ORDERS}/1`).set(viewer).send({ customerId: mallory }).expect(403);
    await http().patch(`${ORDERS}/999`).send({ customerId: mallory }).expect(404);
  });

  it('filters are not restricted by it: the list can still filter by that customer', async () => {
    const res = await http()
      .get(ORDERS)
      .query({ filters: filtersParam([{ field: 'customerId', operator: 'in', value: [mallory] }]) })
      .expect(200);
    expect(res.body.data.map((o: { reference: string }) => o.reference)).toEqual(['ORD-005']);
  });
});

// ── a module of its own ──

/**
 * Users (`x-user`): `scoped` and `andUser` only see `@example.com` customers (Ada #1, Cy #3) in the
 * customers scope. `scoped` has a `replace` relation scope that only offers Bob (#2); `andUser` an
 * `and` one that only offers names starting with C (so: Cy #3). `readonly` cannot write orders.
 * `broken` gets a scope Prisma would widen (fails closed: 500).
 */
const calls: Omit<RelationScopeContext<DemoUser>, 'execution'>[] = [];

const customerServer = defineResourceServer<typeof customers, DemoUser, Prisma.CustomerWhereInput>(
  customers,
  {
    scope: ({ user }) =>
      user.id === 'scoped' || user.id === 'andUser'
        ? { email: { endsWith: '@example.com' } }
        : undefined,
  },
);

const orderServer = defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(orders, {
  actions: orderActions,
  policy: {
    viewAny: () => true,
    view: () => true,
    create: (user) => user.id !== 'readonly',
    update: (user) => user.id !== 'readonly',
    delete: () => true,
    deleteAny: () => true,
  },
  relations: {
    customer: {
      targetScope: 'replace',
      scope: ({ execution: _execution, ...context }) => {
        calls.push(context);
        switch (context.user.id) {
          case 'scoped':
            return { name: { startsWith: 'B' } } satisfies Prisma.CustomerWhereInput;
          case 'andUser':
            // In `replace` mode, `and` is spelled out: the target scope repeated with the own one.
            return {
              AND: [{ email: { endsWith: '@example.com' } }, { name: { startsWith: 'C' } }],
            } satisfies Prisma.CustomerWhereInput;
          case 'broken':
            return { name: undefined } as never;
          default:
            return undefined;
        }
      },
    },
  },
});

/** The same relation scope in `and` mode: the target scope always applies on top of it. */
const andOrderServer = defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(
  orders,
  {
    actions: orderActions,
    relations: {
      customer: {
        scope: ({ user }) => (user.id === 'andUser' ? { name: { startsWith: 'C' } } : undefined),
      },
    },
  },
);

async function makeApp(order: typeof orderServer | typeof andOrderServer) {
  const ref = await Test.createTestingModule({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        resources: [customerServer, order],
        metadata: filaMetadata,
        inject: [PrismaService],
        useFactory: (client: PrismaService) => ({
          prisma: client,
          getUser: (context) => {
            const header = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
              .headers['x-user'];
            return typeof header === 'string' ? { id: header, role: 'admin' as const } : null;
          },
        }),
      }),
    ],
  }).compile();
  const app = configureApp(ref.createNestApplication<INestApplication<App>>());
  await app.init();
  return app;
}

describe('Relation options scope on a module of its own (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (user?: string) => {
    const agent = request(app.getHttpServer());
    const withUser = <T extends { set(name: string, value: string): T }>(test: T): T =>
      user ? test.set('x-user', user) : test;
    return {
      get: (url: string) => withUser(agent.get(url)),
      post: (url: string) => withUser(agent.post(url)),
      patch: (url: string) => withUser(agent.patch(url)),
    };
  };

  beforeAll(async () => {
    app = await makeApp(orderServer);
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await seedFila(prisma);
    calls.length = 0;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('replace: offers only the relation scope, even outside the target scope', async () => {
    expect(values((await as('scoped').get(OPTIONS).expect(200)).body)).toEqual([2]);
    // The customers list of the same user does not include Bob: replace is about picking only.
    const list = await as('scoped').get(`${API}/customers`).expect(200);
    expect(list.body.data.map((c: { id: number }) => c.id).sort()).toEqual([1, 3]);
    // ?ids= labels the target scope OR the pickable records (Ada, Bob, Cy; never a missing id).
    const labels = await as('scoped')
      .get(OPTIONS)
      .query({ ids: ['1', '2', '3', '999'] })
      .expect(200);
    expect(values(labels.body).sort()).toEqual([1, 2, 3]);
    expect(calls[0]).toEqual({
      user: { id: 'scoped', role: 'admin' },
      resource: 'orders',
      relation: 'customer',
      operation: 'options',
    });
  });

  it('replace on write: pickable is accepted, the rest is the same 422', async () => {
    await as('scoped').post(ORDERS).send(order(2)).expect(201);
    expect(calls.at(-1)).toMatchObject({ operation: 'create' });
    expect(calls.at(-1)).not.toHaveProperty('record');
    for (const id of [1, 3, 999]) {
      const res = await as('scoped').post(ORDERS).send(order(id)).expect(422);
      expect(res.body.errors).toEqual(NOT_FOUND);
    }
  });

  it('the scope gets the stored record on update', async () => {
    await as('root').patch(`${ORDERS}/2`).send({ customerId: 3 }).expect(200);
    expect(calls.at(-1)).toMatchObject({
      operation: 'update',
      record: { id: 2, reference: 'ORD-002', customerId: 2 },
    });
  });

  it('a user-dependent and-like scope: only target ∩ relation is pickable', async () => {
    expect(values((await as('andUser').get(OPTIONS).expect(200)).body)).toEqual([3]);
    await as('andUser').post(ORDERS).send(order(3)).expect(201);
    expect((await as('andUser').post(ORDERS).send(order(1)).expect(422)).body.errors).toEqual(
      NOT_FOUND,
    );
  });

  it('order of checks: 401 → 404 → 403 → 422', async () => {
    await as().post(ORDERS).send(order(1)).expect(401);
    await as().get(OPTIONS).expect(401);
    await as('scoped').patch(`${ORDERS}/999`).send({ customerId: 1 }).expect(404);
    await as('readonly').post(ORDERS).send(order(999)).expect(403);
    await as('readonly').patch(`${ORDERS}/1`).send({ customerId: 999 }).expect(403);
    await as('scoped').patch(`${ORDERS}/1`).send({ customerId: 1 }).expect(422);
    // The scope was never asked for the requests that stopped earlier.
    expect(calls.map((call) => call.operation)).toEqual(['update']);
  });

  it('fails closed on a scope Prisma would widen (500, nothing written)', async () => {
    await as('broken').get(OPTIONS).expect(500);
    await as('broken').post(ORDERS).send(order(2)).expect(500);
    expect(await prisma.order.count({ where: { reference: 'ORD-900' } })).toBe(0);
  });

  it('crafted options params are a 400 for every user', async () => {
    for (const query of [{ scope: 'all' }, { targetScope: 'and' }, { user: 'root' }]) {
      await as('scoped').get(OPTIONS).query(query).expect(400);
    }
  });

  describe('and mode (default)', () => {
    let andApp: INestApplication<App>;
    beforeAll(async () => {
      andApp = await makeApp(andOrderServer);
    });
    afterAll(async () => {
      await andApp?.close();
    });

    it('the target scope still applies; ?ids= labels exactly the target scope', async () => {
      const get = (user: string) =>
        request(andApp.getHttpServer()).get(OPTIONS).set('x-user', user);
      expect(values((await get('andUser').expect(200)).body)).toEqual([3]);
      expect(values((await get('scoped').expect(200)).body).sort()).toEqual([1, 3]);
      const labels = await get('andUser')
        .query({ ids: ['1', '2', '3'] })
        .expect(200);
      expect(values(labels.body).sort()).toEqual([1, 3]);
      const post = (id: number) =>
        request(andApp.getHttpServer()).post(ORDERS).set('x-user', 'andUser').send(order(id));
      expect((await post(1).expect(422)).body.errors).toEqual(NOT_FOUND);
      expect((await post(2).expect(422)).body.errors).toEqual(NOT_FOUND);
      await post(3).expect(201);
    });
  });
});
