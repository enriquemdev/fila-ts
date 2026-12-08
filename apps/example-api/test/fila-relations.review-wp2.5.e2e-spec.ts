/**
 * Review WP2.5 (docs/reviews/wp2.5.md): attacks on `GET /:resource/:id/relations/:relation` and on
 * the writes a relation manager makes through the target's own endpoints (docs/protocol.md §16).
 *
 * Every test here is a verification that passed on `main` d8adb16 (no Blocker/Serious finding in
 * WP2.5); they stay as regression tests. The parent-scope test is the only one that kills the
 * "drop the parent scope" mutation outside `fila-relations.e2e-spec.ts` (the unit test in
 * `packages/nest/src/relations/relations.test.ts` does not: its fake Prisma ignores `where`).
 */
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

// Seed (fila-fixtures): customers #1 Ada (@example.com), #2 Bob (@example.org), #3 Cy (@example.com);
// orders #1 (Ada, pending), #2 (Bob, shipped), #3 (Cy, cancelled), #4 (Ada, shipped).
// `scoped` sees @example.com customers and their orders only.
const SCOPED_CUSTOMERS = {
  email: { endsWith: '@example.com' },
} satisfies Prisma.CustomerWhereInput;

describe('Review WP2.5: relation managers (§16)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          metadata: filaMetadata,
          resources: [
            defineResourceServer<typeof customers, DemoUser, Prisma.CustomerWhereInput>(customers, {
              scope: ({ user }) => (user.id === 'scoped' ? SCOPED_CUSTOMERS : undefined),
              policy: {
                viewAny: () => true,
                view: (user) => user.id !== 'no-parent-view',
                create: () => true,
                update: () => true,
                delete: () => true,
                deleteAny: () => true,
                restore: () => true,
                restoreAny: () => true,
                forceDelete: () => true,
                forceDeleteAny: () => true,
              },
            }),
            defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(orders, {
              scope: ({ user }) =>
                user.id === 'scoped' ? { customer: SCOPED_CUSTOMERS } : undefined,
              policy: {
                viewAny: (user) => user.id !== 'no-target-list',
                view: () => true,
                create: () => true,
                update: () => true,
                delete: () => true,
                deleteAny: () => true,
                actions: {
                  markDelivered: () => true,
                  exportSummary: () => true,
                  cancel: { any: () => true, record: () => true },
                },
              },
              actions: orderActions,
            }),
          ],
          inject: [PrismaService],
          useFactory: (db: PrismaService) => ({
            prisma: db,
            getUser: (context) => {
              const id = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
                .headers['x-user'];
              return typeof id === 'string' ? { id, role: 'admin' as const } : null;
            },
          }),
        }),
      ],
    }).compile();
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

  const as = (user?: string) => {
    const http = request(app.getHttpServer());
    const set = <T extends { set: (k: string, v: string) => T }>(req: T) =>
      user ? req.set('x-user', user) : req;
    return {
      get: (url: string) => set(http.get(url)),
      post: (url: string) => set(http.post(url)),
      patch: (url: string) => set(http.patch(url)),
      delete: (url: string) => set(http.delete(url)),
    };
  };
  const refs = (body: { data: { reference: string }[] }) => body.data.map((row) => row.reference);

  it('answers 401 → 404 → 403 → 400 in that order', async () => {
    // No user: 401 even for a parent that does not exist and a bogus query.
    await as().get(`${CUSTOMERS}/999/relations/orders?bogus=1`).expect(401);
    // Out-of-scope parent with a bogus query and a user who could not list the target: 404 first.
    await as('scoped').get(`${CUSTOMERS}/2/relations/orders?bogus=1`).expect(404);
    // In scope, no parent `view`, bogus query: 403 before the query is validated.
    await as('no-parent-view').get(`${CUSTOMERS}/1/relations/orders?bogus=1`).expect(403);
    // In scope, allowed, bogus query: 400.
    const bad = await as('admin').get(`${CUSTOMERS}/1/relations/orders?bogus=1`).expect(400);
    expect(bad.body.code).toBe('invalid_query');
  });

  it('a trashed parent is listed inside the scope (§18.5) and is 404 outside it', async () => {
    await prisma.customer.updateMany({
      where: { id: { in: [1, 2] } },
      data: { deletedAt: new Date() },
    });
    const inScope = await as('scoped')
      .get(`${CUSTOMERS}/1/relations/orders?sort=reference`)
      .expect(200);
    expect(refs(inScope.body)).toEqual(['ORD-001', 'ORD-004']);
    await as('scoped').get(`${CUSTOMERS}/2/relations/orders`).expect(404);
  });

  it('the parent condition survives every query param: raw params, relation-path filters, search, sort', async () => {
    // A raw `customerId=` param is not part of §4.
    await as('admin').get(`${CUSTOMERS}/1/relations/orders?customerId=2`).expect(400);
    // A relation-path filter is not whitelisted on the target (`customer.name` is not filterable).
    await as('admin')
      .get(
        `${CUSTOMERS}/1/relations/orders?filters=${encodeURIComponent(
          filtersParam([{ field: 'customer.name', operator: 'contains', value: 'Bob' }]),
        )}`,
      )
      .expect(400);
    // LIKE wildcards are literal (§5.6): `%` and `_` match nothing in the seed.
    for (const term of ['%', '_', '\\']) {
      const res = await as('admin')
        .get(`${CUSTOMERS}/1/relations/orders?search=${encodeURIComponent(term)}`)
        .expect(200);
      expect(res.body.total).toBe(0);
    }
    // Pagination caps of the target list (§7).
    await as('admin').get(`${CUSTOMERS}/1/relations/orders?perPage=101`).expect(400);
    // A non-whitelisted sort or filter is 400, as on the target's own list.
    await as('admin').get(`${CUSTOMERS}/1/relations/orders?sort=notes`).expect(400);
  });

  it('writes from the manager go through the target endpoints: a child cannot be created under, or moved to, an out-of-scope or trashed parent', async () => {
    // Create under an out-of-scope parent (the forged `?customerId=` prefill): 422 on the FK.
    const forged = await as('scoped')
      .post(ORDERS)
      .send({ reference: 'ORD-FORGED', customerId: 2, total: '1.00' })
      .expect(422);
    expect(Object.keys(forged.body.errors)).toEqual(['customerId']);
    // Move Ada's order to Bob (out of scope): 422, the order stays with Ada.
    await as('scoped').patch(`${ORDERS}/1`).send({ customerId: 2 }).expect(422);
    // Move it to a trashed customer: 422 too (§18.2).
    await prisma.customer.update({ where: { id: 3 }, data: { deletedAt: new Date() } });
    await as('scoped').patch(`${ORDERS}/1`).send({ customerId: 3 }).expect(422);
    const stillAda = await as('scoped').get(`${CUSTOMERS}/1/relations/orders?sort=reference`);
    expect(refs(stillAda.body)).toEqual(['ORD-001', 'ORD-004']);
    // Restore Cy and move the order there (in scope): it leaves Ada's manager and joins Cy's.
    await prisma.customer.update({ where: { id: 3 }, data: { deletedAt: null } });
    await as('scoped').patch(`${ORDERS}/1`).send({ customerId: 3 }).expect(200);
    expect(refs((await as('scoped').get(`${CUSTOMERS}/1/relations/orders`)).body)).toEqual([
      'ORD-004',
    ]);
    expect(
      refs((await as('scoped').get(`${CUSTOMERS}/3/relations/orders?sort=reference`)).body),
    ).toEqual(['ORD-001', 'ORD-003']);
  });

  it("row writes and actions on a child outside the target's scope are 404, not 403", async () => {
    // Bob's order #2 is outside `scoped`'s orders scope.
    await as('scoped').patch(`${ORDERS}/2`).send({ notes: 'x' }).expect(404);
    await as('scoped').delete(`${ORDERS}/2`).expect(404);
    await as('scoped').post(`${ORDERS}/actions/markDelivered`).send({ id: 2 }).expect(404);
    const bulk = await as('scoped')
      .post(`${ORDERS}/bulk/delete`)
      .send({ ids: [2] })
      .expect(200);
    expect(bulk.body).toEqual({ count: 0 });
    expect(await prisma.order.count({ where: { id: 2 } })).toBe(1);
  });

  it('never returns columns outside the target record schema', async () => {
    const res = await as('admin').get(`${CUSTOMERS}/1/relations/orders`).expect(200);
    const allowed = new Set([...Object.keys(orders.schema.shape), 'customer', '$abilities']);
    for (const row of res.body.data as Record<string, unknown>[]) {
      for (const key of Object.keys(row)) expect(allowed.has(key)).toBe(true);
      expect(Object.keys(row.customer as object).sort()).toEqual(['id', 'name']);
    }
  });
});
