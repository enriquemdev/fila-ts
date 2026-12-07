/**
 * Policy evaluation rules (docs/protocol.md §12.2–§12.4, WP2.1) on test modules of their own, with
 * policies the example app does not need. The user is the `x-user` header (no header → 401).
 *
 * - `orders` (a local resource on the Order model, with custom actions): `root` passes everything
 *   (`before`), `outsider` neither lists nor creates, `creator` creates without listing, `clerk`
 *   is a regular user; only `root` writes `notes` (`policy.fields`).
 * - `customers` (shared): `blind` cannot list them (so it cannot pick one in an order).
 * - `products` (shared): no policy, `listRecordAbilities: false`.
 * - A second module with `strictPolicies: true`.
 */
import {
  belongsTo,
  decimalString,
  defineResource,
  meResponseSchema,
  recordAbilitiesSchema,
} from '@fila-ts/core';
import { customerInput, ORDER_STATUSES, products } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import { type INestApplication, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const API = '/api/admin';
const ORDERS = `${API}/orders`;
const PRODUCTS = `${API}/products`;
const CUSTOMERS = `${API}/customers`;

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
  }),
  input: customerInput,
  table: { columns: [{ type: 'text', field: 'name' }] },
});

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(ORDER_STATUSES),
    customerId: z.number().int(),
    total: decimalString(),
    notes: z.string().nullable(),
  }),
  input: z.object({
    reference: z.string().min(3),
    status: z.enum(ORDER_STATUSES).default('pending'),
    customerId: customers.id.schema,
    total: decimalString(),
    notes: z.string().nullish(),
  }),
  relations: {
    customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: { columns: [{ type: 'text', field: 'reference', sortable: true }] },
  actions: ({ action }) => ({
    exportSummary: action({ kind: 'header', visible: ({ can }) => can('deleteAny') }),
    markDelivered: action({
      kind: 'row',
      visible: ({ record, can }) => record?.status === 'shipped' && can('update'),
    }),
    cancel: action({ kind: 'bulk' }),
  }),
});

type User = DemoUser;
const id = (user: User) => user.id;

/**
 * `racer`: its record rules decide on the record they were given, then another connection changes
 * that record before the write (a concurrent request between the policy and the write, WP2.1 I1).
 */
let raceClient: PrismaService | undefined;
async function race(user: User, orderId: number, status: (typeof ORDER_STATUSES)[number]) {
  if (id(user) !== 'racer' || !raceClient) return;
  await raceClient.order.update({ where: { id: orderId }, data: { status } });
}

const orderServer = defineResourceServer<typeof orders, User>(orders, {
  policy: {
    before: (user) => {
      if (id(user) === 'down') throw new ServiceUnavailableException('Policy service down');
      if (id(user) === 'broken') throw new Error('bug in a rule');
      return id(user) === 'root' ? true : undefined;
    },
    viewAny: (user) => !['outsider', 'creator'].includes(id(user)),
    view: (user, order) => id(user) !== 'peeker' || order.status !== 'cancelled',
    create: (user) => id(user) !== 'outsider',
    update: async (user, order) => {
      const allowed = order.status !== 'cancelled';
      await race(user, order.id, 'cancelled');
      return allowed;
    },
    delete: async (user, order) => {
      const allowed = order.status === 'pending';
      await race(user, order.id, 'shipped');
      return allowed;
    },
    deleteAny: (user) => id(user) !== 'nobulk',
    actions: {
      exportSummary: () => true,
      markDelivered: () => true,
      cancel: { any: (user) => id(user) !== 'nobulk', record: () => true },
    },
    fields: { notes: (user) => id(user) === 'root' },
  },
  // Handlers are mandatory (WP2.2); this suite only reads abilities.
  actions: { exportSummary: () => {}, markDelivered: () => {}, cancel: () => {} },
});

const customerServer = defineResourceServer<typeof customers, User>(customers, {
  policy: {
    viewAny: (user) => id(user) !== 'blind',
    view: () => true,
    create: () => true,
    update: () => true,
    delete: () => true,
    deleteAny: () => true,
  },
});

const productServer = defineResourceServer(products, { listRecordAbilities: false });

function testModule(strictPolicies: boolean) {
  return Test.createTestingModule({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        resources: strictPolicies
          ? [customerServer, products, orderServer]
          : [customerServer, productServer, orderServer],
        metadata: filaMetadata,
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) => ({
          prisma,
          strictPolicies,
          getUser: (context) => {
            const header = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
              .headers['x-user'];
            return typeof header === 'string' ? { id: header, role: 'admin' as const } : null;
          },
          describeUser: (user) => {
            if (user.id === 'badavatar') return { id: user.id, avatarUrl: 'javascript:alert(1)' };
            // Only the known keys of what describeUser returns are sent.
            return { id: user.id, name: `User ${user.id}`, role: user.role } as never;
          },
        }),
      }),
    ],
  }).compile();
}

describe('Policy rules (fila_test)', () => {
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
      delete: (url: string) => withUser(agent.delete(url)),
    };
  };

  beforeAll(async () => {
    app = configureApp((await testModule(false)).createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
    raceClient = prisma;
  });

  beforeEach(async () => {
    await seedFila(prisma);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('order of checks', () => {
    it('401 comes first, for _me too', async () => {
      await as().get(`${API}/_me`).expect(401);
      await as().post(ORDERS).send({ reference: 1 }).expect(401);
    });

    it('404 (unknown relation, id or row outside the scope) before 403', async () => {
      await as('outsider').get(`${ORDERS}/options/nope`).expect(404);
      await as('outsider').get(`${ORDERS}/999`).expect(404);
    });

    it('403 before 422: a user without permission gets 403 whatever the body', async () => {
      await as('outsider').post(ORDERS).send({ reference: 1 }).expect(403);
      await as('nobulk').post(`${ORDERS}/bulk/delete`).send({ ids: [] }).expect(403);
      // Cancelled order: update denied by the record rule, even with an invalid body.
      await as('clerk').patch(`${ORDERS}/3`).send({ total: 'lots' }).expect(403);
      await as('clerk').patch(`${ORDERS}/1`).send({ total: 'lots' }).expect(422);
    });

    it('a rule that throws aborts: its HttpException status, else 500; never allows', async () => {
      await as('down').get(ORDERS).expect(503);
      await as('broken').delete(`${ORDERS}/1`).expect(500);
      expect(await prisma.order.count()).toBe(4);
    });
  });

  describe('a record changed between the policy and the write (WP2.1 review I1)', () => {
    it('update: the write does not land on a record the rule would now deny → 409', async () => {
      const res = await as('racer').patch(`${ORDERS}/1`).send({ total: '11.00' }).expect(409);
      expect(res.body.code).toBe('conflict');
      const order = await prisma.order.findUniqueOrThrow({ where: { id: 1 } });
      expect({ status: order.status, total: order.total.toFixed(2) }).toEqual({
        status: 'cancelled',
        total: '10.00',
      });
    });

    it('delete: a record that left what the rule allows is not deleted → 409', async () => {
      const { id: orderId } = await prisma.order.create({
        data: { reference: 'ORD-RACE', status: 'pending', customerId: 1, total: '5.00' },
      });
      await as('racer').delete(`${ORDERS}/${orderId}`).expect(409);
      const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(order.status).toBe('shipped');
    });
  });

  describe('options/:relation', () => {
    it('needs the target viewAny: a target the user cannot list → 403', async () => {
      const res = await as('blind').get(`${ORDERS}/options/customer`).expect(403);
      expect(res.body.code).toBe('forbidden');
      await as('blind').get(CUSTOMERS).expect(403);
      await as('clerk').get(`${ORDERS}/options/customer`).expect(200);
    });

    it('needs the parent viewAny or create', async () => {
      await as('creator').get(ORDERS).expect(403);
      await as('creator').get(`${ORDERS}/options/customer`).expect(200);
      await as('outsider').get(`${ORDERS}/options/customer`).expect(403);
    });
  });

  describe('records and $abilities', () => {
    it('view is checked on the record after the scope', async () => {
      await as('peeker').get(`${ORDERS}/1`).expect(200);
      await as('peeker').get(`${ORDERS}/3`).expect(403);
      // Abilities never filter a list: the row is there, with view: false.
      const list = await as('peeker').get(ORDERS).query({ sort: 'reference' }).expect(200);
      expect(
        list.body.data.map((o: { $abilities: { view: boolean } }) => o.$abilities.view),
      ).toEqual([true, true, false, true]);
    });

    it('row actions combine the policy and visible (with can); lists carry no fields', async () => {
      const list = await as('clerk').get(ORDERS).query({ sort: 'reference' }).expect(200);
      const abilities = list.body.data.map((o: { reference: string; $abilities: unknown }) => [
        o.reference,
        o.$abilities,
      ]);
      expect(abilities).toEqual([
        ['ORD-001', { view: true, update: true, delete: true, actions: { markDelivered: false } }],
        ['ORD-002', { view: true, update: true, delete: false, actions: { markDelivered: true } }],
        [
          'ORD-003',
          { view: true, update: false, delete: false, actions: { markDelivered: false } },
        ],
        ['ORD-004', { view: true, update: true, delete: false, actions: { markDelivered: true } }],
      ]);
      const one = await as('clerk').get(`${ORDERS}/2`).expect(200);
      expect(recordAbilitiesSchema.parse(one.body.$abilities)).toEqual({
        view: true,
        update: true,
        delete: false,
        actions: { markDelivered: true },
        fields: { notes: false },
      });
      expect((await as('root').get(`${ORDERS}/2`).expect(200)).body.$abilities.fields).toEqual({
        notes: true,
      });
    });

    it('listRecordAbilities: false omits $abilities in lists, never in one record', async () => {
      const list = await as('clerk').get(PRODUCTS).expect(200);
      expect(list.body.data[0]).not.toHaveProperty('$abilities');
      const one = await as('clerk').get(`${PRODUCTS}/1`).expect(200);
      expect(one.body.$abilities).toEqual({
        view: true,
        update: true,
        delete: true,
        actions: {},
        fields: {},
      });
    });
  });

  describe('bulk delete', () => {
    it('deletes only the records the policy allows (partial), counting them', async () => {
      const res = await as('clerk')
        .post(`${ORDERS}/bulk/delete`)
        .send({ ids: [1, 2, 3, 4] })
        .expect(200);
      expect(res.body).toEqual({ count: 1 });
      expect(await prisma.order.count()).toBe(3);
      // `before: () => true` allows every record.
      const all = await as('root')
        .post(`${ORDERS}/bulk/delete`)
        .send({ ids: [2, 3, 4] });
      expect(all.body).toEqual({ count: 3 });
    });
  });

  describe('policy.fields (opt-in)', () => {
    it('drops a denied field before validation: create gets the default, update keeps the value', async () => {
      const created = await as('clerk')
        .post(ORDERS)
        .send({ reference: 'ORD-900', customerId: 1, total: '1.00', notes: 'sneaky' })
        .expect(201);
      expect(created.body.notes).toBeNull();
      expect(created.body.$abilities.fields).toEqual({ notes: false });

      // Even an invalid value is dropped, not validated (the field is not writable).
      const patched = await as('clerk')
        .patch(`${ORDERS}/1`)
        .send({ notes: 42, total: '11.00' })
        .expect(200);
      expect(patched.body).toMatchObject({ notes: null, total: '11' });

      const byRoot = await as('root').patch(`${ORDERS}/1`).send({ notes: 'ok' }).expect(200);
      expect(byRoot.body.notes).toBe('ok');
    });
  });

  describe('GET /_me', () => {
    it('validates with meResponseSchema; header actions use visible + policy, bulk only the gate', async () => {
      const res = await as('clerk').get(`${API}/_me`).expect(200);
      expect(meResponseSchema.parse(res.body)).toEqual(res.body);
      expect(res.body).toEqual({
        user: { id: 'clerk', name: 'User clerk' },
        resources: {
          customers: { viewAny: true, create: true, deleteAny: true, actions: {}, fields: {} },
          products: { viewAny: true, create: true, deleteAny: true, actions: {}, fields: {} },
          orders: {
            viewAny: true,
            create: true,
            deleteAny: true,
            actions: { exportSummary: true, cancel: true },
            fields: { notes: false },
          },
        },
      });
      const nobulk = await as('nobulk').get(`${API}/_me`).expect(200);
      // `exportSummary` is visible only with deleteAny; `cancel`'s gate is `any`.
      expect(nobulk.body.resources.orders).toMatchObject({
        deleteAny: false,
        actions: { exportSummary: false, cancel: false },
      });
      expect((await as('blind').get(`${API}/_me`)).body.resources.customers.viewAny).toBe(false);
    });

    it('an invalid describeUser result is a server error, never sent', async () => {
      const res = await as('badavatar').get(`${API}/_me`).expect(500);
      expect(JSON.stringify(res.body)).not.toContain('javascript');
    });
  });
});

describe('strictPolicies: true (fila_test)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = configureApp((await testModule(true)).createNestApplication<INestApplication<App>>());
    await app.init();
    await seedFila(app.get(PrismaService));
  });

  afterAll(async () => {
    await app?.close();
  });

  it('denies every operation on a resource without a policy; policies still decide', async () => {
    const http = () => request(app.getHttpServer());
    await http().get(PRODUCTS).set('x-user', 'clerk').expect(403);
    await http().get(`${PRODUCTS}/1`).set('x-user', 'clerk').expect(403);
    await http().post(PRODUCTS).set('x-user', 'clerk').send({}).expect(403);
    await http().get(ORDERS).set('x-user', 'clerk').expect(200);
    const me = await http().get(`${API}/_me`).set('x-user', 'clerk').expect(200);
    expect(me.body.resources.products).toEqual({
      viewAny: false,
      create: false,
      deleteAny: false,
      actions: {},
      fields: {},
    });
  });
});
