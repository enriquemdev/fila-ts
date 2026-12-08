/**
 * Soft deletes e2e (WP2.6, docs/protocol.md §18).
 *
 * Covers every rule of §18 against real Postgres:
 * - §18.2: `trashed=without|with|only` on lists (default `without`, 400 on non-soft-delete resources
 *   and invalid values); `options/:relation` excludes trash on `?search=`/default and includes trash
 *   on `?ids=`; writing a FK pointing to a trashed target → 422; embedded relations still show trashed;
 * - §18.3: `DELETE /:id` and `POST /bulk/delete` soft-delete (`operation: 'delete'`/`'bulkDelete'`),
 *   ignore/404 already-trashed rows, run `beforeDelete`/`afterDelete`;
 * - §18.4: `POST /:resource/actions/restore` and `POST /:resource/actions/forceDelete` (row & bulk):
 *   404 on non-soft-delete resource, 404 on active record, 422 on bad envelope/data,
 *   abilities `restore`/`restoreAny` & `forceDelete`/`forceDeleteAny` (403 + bulk `skipped`),
 *   `beforeRestore`/`afterRestore` (`operation: 'restore'`), `P2002` partial unique collision → 422,
 *   `beforeDelete`/`afterDelete` (`operation: 'forceDelete'`), `P2003` → 409;
 * - §18.5: `GET /:id` and `GET /:id/relations/:relation` accept trashed records/parents;
 *   `PATCH`, `DELETE`, and custom actions on trashed records → 404 (and custom row action that
 *   trashes a record returns `record: undefined`).
 */
import {
  type AnyResource,
  actionResponseSchema,
  belongsTo,
  defineResource,
  hasMany,
} from '@fila-ts/core';
import { customers, orders, products } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import { ConflictException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const API = '/api/admin';
const CUSTOMERS = `${API}/customers`;
const ORDERS = `${API}/orders`;
const PRODUCTS = `${API}/products`;

type User = DemoUser;

// Soft-delete customers with custom actions to test §18.5 & §13.4 interaction.
const softCustomers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: customers.schema,
  input: customers.input,
  softDeletes: true,
  table: customers.table,
  relationManagers: {
    orders: hasMany((): AnyResource => softOrders, { inverse: 'customer' }),
  },
  actions: ({ action }) => ({
    touch: action({ kind: 'row', label: 'Touch' }),
    archive: action({ kind: 'row', label: 'Archive' }),
    bulkTouch: action({ kind: 'bulk', label: 'Bulk touch' }),
  }),
});

const softOrders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: orders.schema,
  input: orders.input,
  relations: {
    customer: belongsTo(() => softCustomers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
      searchable: ['name', 'email'],
    }),
  },
  table: orders.table,
});

describe('Soft deletes (WP2.6, §18)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const events: string[] = [];
  let vetoRestoreId: number | null = null;

  const as = (id: string) => {
    const http = request(app.getHttpServer());
    return {
      get: (url: string) => http.get(url).set('x-user', id),
      post: (url: string) => http.post(url).set('x-user', id),
      patch: (url: string) => http.patch(url).set('x-user', id),
      delete: (url: string) => http.delete(url).set('x-user', id),
    };
  };

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          metadata: filaMetadata,
          path: 'admin',
          resources: [
            defineResourceServer<typeof softCustomers, User, Prisma.CustomerWhereInput>(
              softCustomers,
              {
                scope: ({ user, operation }) => {
                  events.push(`scope:${operation}:${user.id}`);
                  return user.id === 'scoped' ? { email: { endsWith: '@example.com' } } : undefined;
                },
                policy: {
                  viewAny: () => true,
                  view: () => true,
                  create: () => true,
                  update: () => true,
                  delete: (user) => user.id !== 'no-delete',
                  deleteAny: (user) => user.id !== 'no-delete',
                  restore: (user, rec) =>
                    user.id !== 'no-restore' && !(user.id === 'partial-restore' && rec.id === 2),
                  restoreAny: (user) => user.id !== 'no-restore',
                  forceDelete: (user, rec) =>
                    user.id !== 'no-force' && !(user.id === 'partial-force' && rec.id === 2),
                  forceDeleteAny: (user) => user.id !== 'no-force',
                  actions: {
                    touch: () => true,
                    archive: () => true,
                    bulkTouch: () => true,
                  },
                },
                hooks: {
                  beforeDelete: (rec, ctx) => {
                    events.push(`beforeDelete:${ctx.operation}:${rec.id}`);
                  },
                  afterDelete: (rec, ctx) => {
                    events.push(`afterDelete:${ctx.operation}:${rec.id}`);
                  },
                  beforeRestore: (rec, ctx) => {
                    events.push(`beforeRestore:${ctx.operation}:${rec.id}`);
                    if (vetoRestoreId === rec.id) {
                      throw new ConflictException('Restore vetoed by hook');
                    }
                  },
                  afterRestore: (rec, ctx) => {
                    events.push(`afterRestore:${ctx.operation}:${rec.id}`);
                  },
                },
                actions: {
                  touch: async ({ record, tx }) => {
                    await tx.customer.update({
                      where: { id: record.id },
                      data: { name: `${record.name}!` },
                    });
                  },
                  archive: async ({ record, tx }) => {
                    await tx.customer.update({
                      where: { id: record.id },
                      data: { deletedAt: new Date() },
                    });
                  },
                  bulkTouch: async ({ records }) => {
                    events.push(`bulkTouch:${records.map((r) => r.id).join(',')}`);
                  },
                },
              },
            ),
            softOrders,
            products,
          ],
          inject: [PrismaService],
          useFactory: (db: PrismaService) => ({
            prisma: db,
            getUser: (ctx) => {
              const id = ctx.switchToHttp().getRequest<{ headers: Record<string, string> }>()
                .headers['x-user'];
              return id ? { id, role: 'admin' as const } : null;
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
    events.length = 0;
    vetoRestoreId = null;
    await seedFila(prisma);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('§18.2 lists, options and foreign keys', () => {
    it('defaults list to without trashed, supports with/only, rejects invalid or unsupported trashed', async () => {
      await prisma.customer.update({ where: { id: 3 }, data: { deletedAt: new Date() } });

      const def = await as('admin').get(CUSTOMERS).expect(200);
      expect(def.body.total).toBe(2);
      expect(def.body.data.map((c: { id: number }) => c.id)).not.toContain(3);

      const withTrashed = await as('admin').get(`${CUSTOMERS}?trashed=with`).expect(200);
      expect(withTrashed.body.total).toBe(3);

      const onlyTrashed = await as('admin').get(`${CUSTOMERS}?trashed=only`).expect(200);
      expect(onlyTrashed.body.total).toBe(1);
      expect(onlyTrashed.body.data[0].id).toBe(3);

      await as('admin').get(`${CUSTOMERS}?trashed=bogus`).expect(400);
      await as('admin').get(`${PRODUCTS}?trashed=with`).expect(400);
    });

    it('options/:relation excludes trash on search/default and includes trash on ?ids=', async () => {
      await prisma.customer.update({ where: { id: 1 }, data: { deletedAt: new Date() } });

      const defOpts = await as('admin').get(`${ORDERS}/options/customer`).expect(200);
      expect(defOpts.body.data.map((o: { value: number }) => o.value)).not.toContain(1);

      const searchOpts = await as('admin').get(`${ORDERS}/options/customer?search=Ada`).expect(200);
      expect(searchOpts.body.data).toEqual([]);

      const idOpts = await as('admin').get(`${ORDERS}/options/customer?ids=1&ids=2`).expect(200);
      expect(idOpts.body.data.map((o: { value: number }) => o.value)).toEqual([1, 2]);
    });

    it('rejects writing a FK pointing to a trashed target (422) while embedded reads still show it', async () => {
      await prisma.customer.update({ where: { id: 1 }, data: { deletedAt: new Date() } });

      const createRes = await as('admin')
        .post(ORDERS)
        .send({ reference: 'ORD-TRASH-FK', customerId: 1, total: '15.00' })
        .expect(422);
      expect(createRes.body.errors).toHaveProperty('customerId');

      const patchRes = await as('admin').patch(`${ORDERS}/3`).send({ customerId: 1 }).expect(422);
      expect(patchRes.body.errors).toHaveProperty('customerId');

      // Updating another field on an order whose customer is trashed succeeds.
      await as('admin').patch(`${ORDERS}/1`).send({ notes: 'Still works' }).expect(200);

      // Embedded relation still shows the trashed customer (§18.5).
      const orderRes = await as('admin').get(`${ORDERS}/1`).expect(200);
      expect(orderRes.body.customer).toEqual({ id: 1, name: 'Ada Lovelace' });
    });
  });

  describe('§18.3 soft delete & §18.5 trashed reads vs writes', () => {
    it('DELETE /:id soft-deletes with operation "delete", then rejects writes (404) while GET and relations work', async () => {
      const del = await as('admin').delete(`${CUSTOMERS}/1`).expect(200);
      expect(del.body.deletedAt).toEqual(expect.any(String));
      expect(events).toEqual([
        'scope:delete:admin',
        'beforeDelete:delete:1',
        'afterDelete:delete:1',
      ]);

      // §18.5: GET /:id works on trashed record with $abilities including restore/forceDelete + fields;
      // §12.4: update, delete and row actions are false in the trash (they would be 404).
      const got = await as('admin').get(`${CUSTOMERS}/1`).expect(200);
      expect(got.body.deletedAt).toEqual(expect.any(String));
      expect(got.body.$abilities).toMatchObject({
        view: true,
        update: false,
        delete: false,
        restore: true,
        forceDelete: true,
        actions: { touch: false },
        fields: {},
      });

      // §16 / §18.5: GET /:id/relations/:relation accepts a trashed parent.
      const rel = await as('admin').get(`${CUSTOMERS}/1/relations/orders`).expect(200);
      expect(rel.body.total).toBe(2);

      // §18.5: PATCH, second DELETE, and custom row action on trashed record → 404.
      await as('admin').patch(`${CUSTOMERS}/1`).send({ name: 'Renamed' }).expect(404);
      await as('admin').delete(`${CUSTOMERS}/1`).expect(404);
      await as('admin').post(`${CUSTOMERS}/actions/touch`).send({ id: 1 }).expect(404);

      // Bulk custom action skips/ignores trashed records.
      events.length = 0;
      const bulkCustom = await as('admin')
        .post(`${CUSTOMERS}/actions/bulkTouch`)
        .send({ ids: [1, 2] })
        .expect(200);
      expect(bulkCustom.body).toEqual({ count: 1, skipped: 0 });
      expect(events).toContain('bulkTouch:2');
    });

    it('custom row action that trashes a record returns record: undefined (§13.4)', async () => {
      const res = await as('admin')
        .post(`${CUSTOMERS}/actions/archive`)
        .send({ id: 3 })
        .expect(200);
      expect(actionResponseSchema.safeParse(res.body).success).toBe(true);
      expect(res.body).toEqual({ count: 1, skipped: 0 });
      expect(res.body.record).toBeUndefined();
    });

    it('POST /bulk/delete soft-deletes active rows only with operation "bulkDelete"', async () => {
      await prisma.customer.update({ where: { id: 1 }, data: { deletedAt: new Date() } });
      const res = await as('admin')
        .post(`${CUSTOMERS}/bulk/delete`)
        .send({ ids: [1, 2, 3] })
        .expect(200);
      expect(res.body).toEqual({ count: 2 });
      expect(events).toEqual([
        'scope:bulkDelete:admin',
        'beforeDelete:bulkDelete:2',
        'beforeDelete:bulkDelete:3',
        'afterDelete:bulkDelete:2',
        'afterDelete:bulkDelete:3',
      ]);
    });
  });

  describe('§18.4 restore & forceDelete actions', () => {
    it('404 on non-soft-delete resource, 404 on active record, 422 on invalid envelope', async () => {
      await as('admin').post(`${PRODUCTS}/actions/restore`).send({ id: 1 }).expect(404);
      await as('admin').post(`${PRODUCTS}/actions/forceDelete`).send({ id: 1 }).expect(404);

      // Active customer → 404 on both restore and forceDelete.
      await as('admin').post(`${CUSTOMERS}/actions/restore`).send({ id: 3 }).expect(404);
      await as('admin').post(`${CUSTOMERS}/actions/forceDelete`).send({ id: 3 }).expect(404);

      // Bad envelopes → 422.
      await as('admin').post(`${CUSTOMERS}/actions/restore`).send({}).expect(422);
      await as('admin')
        .post(`${CUSTOMERS}/actions/restore`)
        .send({ id: 1, ids: [1] })
        .expect(422);
      await as('admin')
        .post(`${CUSTOMERS}/actions/restore`)
        .send({ id: 1, data: { extra: 1 } })
        .expect(422);
    });

    it('row restore clears deletedAt, runs hooks, checks policy, returns restored record with $abilities', async () => {
      await prisma.customer.update({ where: { id: 3 }, data: { deletedAt: new Date() } });

      // Policy denial → 403.
      await as('no-restore').post(`${CUSTOMERS}/actions/restore`).send({ id: 3 }).expect(403);

      // Hook veto → 409, record stays trashed.
      vetoRestoreId = 3;
      await as('admin').post(`${CUSTOMERS}/actions/restore`).send({ id: 3 }).expect(409);
      expect((await prisma.customer.findUnique({ where: { id: 3 } }))?.deletedAt).not.toBeNull();
      vetoRestoreId = null;

      // Success → 200 with restored record.
      events.length = 0;
      const res = await as('admin')
        .post(`${CUSTOMERS}/actions/restore`)
        .send({ id: 3 })
        .expect(200);
      expect(actionResponseSchema.safeParse(res.body).success).toBe(true);
      expect(res.body.count).toBe(1);
      expect(res.body.skipped).toBe(0);
      expect(res.body.record).toMatchObject({
        id: 3,
        deletedAt: null,
        // Active again: update/delete per policy, restore/forceDelete false (§12.4).
        $abilities: { view: true, update: true, restore: false, forceDelete: false, fields: {} },
      });
      expect(events).toEqual([
        'scope:restore:admin',
        'beforeRestore:restore:3',
        'afterRestore:restore:3',
      ]);
    });

    it('bulk restore skips policy-denied records and ignores active records', async () => {
      await prisma.customer.updateMany({
        where: { id: { in: [1, 2] } },
        data: { deletedAt: new Date() },
      });

      await as('no-restore')
        .post(`${CUSTOMERS}/actions/restore`)
        .send({ ids: [1, 2] })
        .expect(403);

      // `partial-restore` denies id 2 → count: 1, skipped: 1; id 3 is active (ignored).
      const res = await as('partial-restore')
        .post(`${CUSTOMERS}/actions/restore`)
        .send({ ids: [1, 2, 3] })
        .expect(200);
      expect(res.body).toEqual({ count: 1, skipped: 1 });
      expect((await prisma.customer.findUnique({ where: { id: 1 } }))?.deletedAt).toBeNull();
      expect((await prisma.customer.findUnique({ where: { id: 2 } }))?.deletedAt).not.toBeNull();
    });

    it('maps P2002 on partial unique index collision during restore to 422', async () => {
      // Create a temporary partial unique index on active customer phone numbers, then drop it in finally.
      await prisma.$executeRawUnsafe(
        'CREATE UNIQUE INDEX IF NOT EXISTS "Customer_active_phone_idx" ON "Customer" ("phone") WHERE "deletedAt" IS NULL',
      );
      try {
        // Set phone on #1 and trash it, then give #3 the same active phone.
        await prisma.customer.update({
          where: { id: 1 },
          data: { phone: '+1-555-0100', deletedAt: new Date() },
        });
        await prisma.customer.update({ where: { id: 3 }, data: { phone: '+1-555-0100' } });

        // Restoring #1 collides with the partial unique index → P2002 → 422!
        const res = await as('admin')
          .post(`${CUSTOMERS}/actions/restore`)
          .send({ id: 1 })
          .expect(422);
        expect(res.body).toMatchObject({
          statusCode: 422,
          code: 'unique',
          errors: expect.any(Object),
        });
        // Transaction rolled back: #1 remains trashed.
        expect((await prisma.customer.findUnique({ where: { id: 1 } }))?.deletedAt).not.toBeNull();
      } finally {
        await prisma.$executeRawUnsafe('DROP INDEX IF EXISTS "Customer_active_phone_idx"');
      }
    });

    it('the example email index is partial: a trashed customer frees its email, restoring the old one is 422 on email (review WP2.6 M4)', async () => {
      const ada = await prisma.customer.findUniqueOrThrow({ where: { id: 1 } });
      await as('admin').delete(`${CUSTOMERS}/1`).expect(200);
      // A new active customer may take the email of a trashed one…
      const created = await as('admin')
        .post(CUSTOMERS)
        .send({ name: 'Ada Again', email: ada.email })
        .expect(201);
      // …and a second active one may not (the index still covers active rows).
      const duplicate = await as('admin')
        .post(CUSTOMERS)
        .send({ name: 'Ada Thrice', email: ada.email })
        .expect(422);
      expect(duplicate.body).toMatchObject({
        code: 'unique',
        errors: { email: expect.any(Array) },
      });
      // Restoring the trashed one collides with the active one: P2002 → 422 on `email`.
      const restored = await as('admin')
        .post(`${CUSTOMERS}/actions/restore`)
        .send({ id: 1 })
        .expect(422);
      expect(restored.body).toMatchObject({ code: 'unique', errors: { email: expect.any(Array) } });
      expect((await prisma.customer.findUnique({ where: { id: 1 } }))?.deletedAt).not.toBeNull();
      // Once the new one is gone for good, the restore goes through.
      await prisma.customer.delete({ where: { id: created.body.id } });
      await as('admin').post(`${CUSTOMERS}/actions/restore`).send({ id: 1 }).expect(200);
    });

    it('row & bulk forceDelete permanently remove trashed rows, run hooks with operation "forceDelete", and map P2003 → 409', async () => {
      await prisma.customer.updateMany({
        where: { id: { in: [1, 2, 3] } },
        data: { deletedAt: new Date() },
      });

      // Policy denial → 403.
      await as('no-force').post(`${CUSTOMERS}/actions/forceDelete`).send({ id: 3 }).expect(403);
      await as('no-force')
        .post(`${CUSTOMERS}/actions/forceDelete`)
        .send({ ids: [2, 3] })
        .expect(403);

      // Customer #1 has orders → P2003 → 409 conflict.
      const conflict = await as('admin')
        .post(`${CUSTOMERS}/actions/forceDelete`)
        .send({ id: 1 })
        .expect(409);
      expect(conflict.body).toMatchObject({ statusCode: 409, code: 'conflict' });

      // Create a trashed customer without orders so forceDelete succeeds permanently.
      const leaf = await prisma.customer.create({
        data: { name: 'Leaf', email: 'leaf@example.com', deletedAt: new Date() },
      });
      events.length = 0;
      const res = await as('admin')
        .post(`${CUSTOMERS}/actions/forceDelete`)
        .send({ id: leaf.id })
        .expect(200);
      expect(res.body).toEqual({ count: 1, skipped: 0 });
      expect(events).toEqual([
        'scope:forceDelete:admin',
        `beforeDelete:forceDelete:${leaf.id}`,
        `afterDelete:forceDelete:${leaf.id}`,
      ]);
      await as('admin').get(`${CUSTOMERS}/${leaf.id}`).expect(404);

      // Bulk forceDelete with `partial-force` skips #2 (denied) and deletes a fresh trashed #4.
      const extra = await prisma.customer.create({
        data: { name: 'Temp', email: 'temp@example.com', deletedAt: new Date() },
      });
      const bulkRes = await as('partial-force')
        .post(`${CUSTOMERS}/actions/forceDelete`)
        .send({ ids: [2, extra.id] })
        .expect(200);
      expect(bulkRes.body).toEqual({ count: 1, skipped: 1 });
      expect(await prisma.customer.findUnique({ where: { id: extra.id } })).toBeNull();
      expect(await prisma.customer.findUnique({ where: { id: 2 } })).not.toBeNull();
    });
  });
});
