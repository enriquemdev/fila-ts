/**
 * Relation managers e2e (WP2.5, docs/protocol.md §16): `GET /:resource/:id/relations/:relation`.
 *
 * Covers:
 * - parent scope (out of scope → 404, policy never revealed),
 * - parent `view` policy (denied → 403),
 * - target `viewAny` policy (denied → 403, even with an invalid query),
 * - target `scope` (`operation: 'relation'`),
 * - non-removable FK condition (filters on `customerId` — `eq`, `ne`, `in`, `or` — never widen results),
 * - search, sort, pagination and `$abilities` on the target list,
 * - `controller: false` target (read-only: list works via parent with all-false `$abilities`, omitted from `_me`, target routes return 404),
 * - `listRecordAbilities: false` target omits `$abilities`,
 * - 401 without user, 404 for unknown relation / prototype key / malformed parent id.
 */
import { ABILITIES_KEY, recordAbilitiesSchema } from '@fila-ts/core';
import { customers, orders } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { filtersParam, seedFila } from './fila-fixtures.js';

const API = '/api/admin';
const CUSTOMERS = `${API}/customers`;
const ORDERS = `${API}/orders`;

type User = DemoUser;
const uid = (user: User) => user.id;

function makeModule(options: { targetController?: boolean; listRecordAbilities?: boolean } = {}) {
  const { targetController = true, listRecordAbilities } = options;

  const customerServer = defineResourceServer<typeof customers, User, Prisma.CustomerWhereInput>(
    customers,
    {
      // `scoped` only sees `@example.com` customers (Ada #1 and Cy #3; Bob #2 is out of scope).
      scope: ({ user }) =>
        uid(user) === 'scoped' ? { email: { endsWith: '@example.com' } } : undefined,
      policy: {
        viewAny: () => true,
        // `no-parent-view` cannot view any customer; `scoped` can view in-scope customers.
        view: (user) => uid(user) !== 'no-parent-view',
        create: () => true,
        update: () => true,
        delete: () => true,
        deleteAny: () => true,
      },
    },
  );

  const orderServer = defineResourceServer<typeof orders, User, Prisma.OrderWhereInput>(orders, {
    controller: targetController,
    ...(listRecordAbilities === undefined ? {} : { listRecordAbilities }),
    // `pending-only` only sees pending orders in relation lists (`operation: 'relation'`).
    scope: ({ user, operation }) =>
      uid(user) === 'pending-only' && operation === 'relation' ? { status: 'pending' } : undefined,
    policy: {
      viewAny: (user) => uid(user) !== 'no-target-list',
      view: () => true,
      create: () => true,
      update: () => true,
      delete: (_user, order) => order.status === 'pending',
      deleteAny: () => true,
      actions: {
        markDelivered: () => true,
        exportSummary: () => true,
        cancel: { any: () => true, record: () => true },
      },
    },
    actions: orderActions,
  });

  return Test.createTestingModule({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        resources: [customerServer, orderServer],
        metadata: filaMetadata,
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) => ({
          prisma,
          getUser: (context) => {
            const header = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
              .headers['x-user'];
            return typeof header === 'string' ? { id: header, role: 'admin' as const } : null;
          },
        }),
      }),
    ],
  }).compile();
}

describe('Relation managers (fila_test, §16)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const ref = await makeModule();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await seedFila(prisma);
  });

  afterAll(async () => {
    await app?.close();
  });

  const as = (user?: string) => ({
    get: (url: string) => {
      const req = request(app.getHttpServer()).get(url);
      return user ? req.set('x-user', user) : req;
    },
  });

  it('requires authentication (401) and rejects unknown relations or malformed parent ids (404)', async () => {
    await as().get(`${CUSTOMERS}/1/relations/orders`).expect(401);
    await as('admin').get(`${CUSTOMERS}/1/relations/nope`).expect(404);
    await as('admin').get(`${CUSTOMERS}/1/relations/toString`).expect(404);
    await as('admin').get(`${CUSTOMERS}/abc/relations/orders`).expect(404);
    await as('admin').get(`${CUSTOMERS}/007/relations/orders`).expect(404);
    await as('admin').get(`${CUSTOMERS}/999/relations/orders`).expect(404);
  });

  it('enforces parent scope (404), parent view (403) and target viewAny (403)', async () => {
    // Customer 2 (Bob, @example.org) is outside `scoped` → 404 (not 403).
    await as('scoped').get(`${CUSTOMERS}/2/relations/orders`).expect(404);
    // Customer 1 (Ada, @example.com) is inside `scoped` → 200.
    const ok = await as('scoped').get(`${CUSTOMERS}/1/relations/orders`).expect(200);
    expect(ok.body.total).toBe(2);

    // Parent without `view` → 403.
    const noParentView = await as('no-parent-view')
      .get(`${CUSTOMERS}/1/relations/orders`)
      .expect(403);
    expect(noParentView.body.code).toBe('forbidden');

    // Target without `viewAny` → 403 even with an invalid query string.
    const noTargetList = await as('no-target-list')
      .get(`${CUSTOMERS}/1/relations/orders?bogus=1`)
      .expect(403);
    expect(noTargetList.body.code).toBe('forbidden');
  });

  it('lists, searches, sorts, paginates target records with $abilities and applies target scope', async () => {
    // Customer 1 (Ada) owns ORD-001 (pending) and ORD-004 (shipped); Customer 2 owns ORD-002; Customer 3 owns ORD-003.
    const list = await as('admin')
      .get(`${CUSTOMERS}/1/relations/orders?sort=reference`)
      .expect(200);
    expect(list.body.total).toBe(2);
    expect(list.body.data.map((r: { reference: string }) => r.reference)).toEqual([
      'ORD-001',
      'ORD-004',
    ]);
    for (const row of list.body.data) {
      expect(recordAbilitiesSchema.safeParse(row[ABILITIES_KEY]).success).toBe(true);
    }
    // Policy: pending order deletable, shipped order not deletable.
    expect(list.body.data[0][ABILITIES_KEY].delete).toBe(true);
    expect(list.body.data[1][ABILITIES_KEY].delete).toBe(false);

    // Search + pagination.
    const searched = await as('admin')
      .get(`${CUSTOMERS}/1/relations/orders?search=ORD-004`)
      .expect(200);
    expect(searched.body.total).toBe(1);
    expect(searched.body.data[0].reference).toBe('ORD-004');

    const page2 = await as('admin')
      .get(`${CUSTOMERS}/1/relations/orders?page=2&perPage=1&sort=reference`)
      .expect(200);
    expect(page2.body.total).toBe(2);
    expect(page2.body.data.map((r: { reference: string }) => r.reference)).toEqual(['ORD-004']);

    // Target `scope` (`operation: 'relation'`): `pending-only` sees only ORD-001.
    const scopedTarget = await as('pending-only')
      .get(`${CUSTOMERS}/1/relations/orders`)
      .expect(200);
    expect(scopedTarget.body.total).toBe(1);
    expect(scopedTarget.body.data.map((r: { reference: string }) => r.reference)).toEqual([
      'ORD-001',
    ]);
  });

  it('cannot be widened by filters on the foreign key (eq, ne, in, or)', async () => {
    // customerId eq 2 → empty (ANDed with customerId = 1).
    const eqOther = await as('admin')
      .get(
        `${CUSTOMERS}/1/relations/orders?filters=${encodeURIComponent(
          filtersParam([{ field: 'customerId', operator: 'eq', value: 2 }]),
        )}`,
      )
      .expect(200);
    expect(eqOther.body).toEqual({ data: [], total: 0 });

    // customerId ne 1 → empty.
    const neParent = await as('admin')
      .get(
        `${CUSTOMERS}/1/relations/orders?filters=${encodeURIComponent(
          filtersParam([{ field: 'customerId', operator: 'ne', value: 1 }]),
        )}`,
      )
      .expect(200);
    expect(neParent.body).toEqual({ data: [], total: 0 });

    // customerId in [1, 2, 3] → still only customer 1's 2 orders.
    const inAll = await as('admin')
      .get(
        `${CUSTOMERS}/1/relations/orders?filters=${encodeURIComponent(
          filtersParam([{ field: 'customerId', operator: 'in', value: [1, 2, 3] }]),
        )}`,
      )
      .expect(200);
    expect(inAll.body.total).toBe(2);
    expect(inAll.body.data.every((r: { customerId: number }) => r.customerId === 1)).toBe(true);

    // OR group attempting to pull in customer 2's orders → still only customer 1's orders.
    const orEscape = await as('admin')
      .get(
        `${CUSTOMERS}/1/relations/orders?filters=${encodeURIComponent(
          filtersParam([
            {
              operator: 'or',
              value: [
                { field: 'customerId', operator: 'eq', value: 1 },
                { field: 'customerId', operator: 'eq', value: 2 },
                { field: 'customerId', operator: 'eq', value: 3 },
              ],
            },
          ]),
        )}`,
      )
      .expect(200);
    expect(orEscape.body.total).toBe(2);
    expect(orEscape.body.data.every((r: { customerId: number }) => r.customerId === 1)).toBe(true);
  });

  it('rejects invalid target query params with 400 invalid_query', async () => {
    const res = await as('admin').get(`${CUSTOMERS}/1/relations/orders?sort=notes`).expect(400);
    expect(res.body.code).toBe('invalid_query');
  });
});

describe('Relation managers with controller: false target (fila_test, §16)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const ref = await makeModule({ targetController: false });
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await seedFila(prisma);
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  it('lists target records read-only via parent, omits target from _me, and returns 404 on target routes', async () => {
    // `_me` omits `orders` because `controller: false`.
    const me = await http().get(`${API}/_me`).set('x-user', 'admin').expect(200);
    expect(me.body.resources.customers).toBeDefined();
    expect(me.body.resources.orders).toBeUndefined();

    // Target routes do not exist (404).
    await http().get(ORDERS).set('x-user', 'admin').expect(404);
    await http()
      .post(ORDERS)
      .set('x-user', 'admin')
      .send({ reference: 'ORD-NOPE', customerId: 1, total: '10.00' })
      .expect(404);
    await http().patch(`${ORDERS}/1`).set('x-user', 'admin').send({ total: '99.00' }).expect(404);
    await http().delete(`${ORDERS}/1`).set('x-user', 'admin').expect(404);
    await http()
      .post(`${ORDERS}/actions/markDelivered`)
      .set('x-user', 'admin')
      .send({ id: 1 })
      .expect(404);

    // Relation list works and reports all-false read-only `$abilities` on every record.
    const rel = await http()
      .get(`${CUSTOMERS}/1/relations/orders?sort=reference`)
      .set('x-user', 'admin')
      .expect(200);
    expect(rel.body.total).toBe(2);
    for (const row of rel.body.data) {
      expect(row[ABILITIES_KEY]).toEqual({
        view: false,
        update: false,
        delete: false,
        actions: { markDelivered: false },
      });
    }

    // Target `viewAny` policy is still enforced on `controller: false` targets.
    await http().get(`${CUSTOMERS}/1/relations/orders`).set('x-user', 'no-target-list').expect(403);
  });
});

describe('Relation managers with listRecordAbilities: false target (fila_test, §12.4)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const ref = await makeModule({ listRecordAbilities: false });
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await seedFila(prisma);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('omits $abilities on target rows', async () => {
    const rel = await request(app.getHttpServer())
      .get(`${CUSTOMERS}/1/relations/orders`)
      .set('x-user', 'admin')
      .expect(200);
    expect(rel.body.total).toBe(2);
    for (const row of rel.body.data) {
      expect(row[ABILITIES_KEY]).toBeUndefined();
    }
  });
});
