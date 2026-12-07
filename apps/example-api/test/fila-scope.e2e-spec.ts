/**
 * FilaModule scope, hooks and getUser (docs/protocol.md §11), on a test module of its own: the same
 * shared resources, with a server half that the example app does not need.
 *
 * - user `alice` sees only customers with an `@example.com` email (Ada, Cy) and their orders
 *   (a relational scope on orders); user `root` has no scope; no `x-user` header → 401.
 * - orders hooks: `beforeCreate` stamps `notes`, `beforeUpdate` sees the current record,
 *   `afterSave` writes through `tx` and throws for `ORD-BOOM`, `beforeDelete` vetoes shipped orders.
 */
import { customers, orders, products } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import {
  ConflictException,
  type INestApplication,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/fila.config.js';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { filtersParam, seedFila } from './fila-fixtures.js';

const ORDERS = '/api/admin/orders';
const CUSTOMERS = '/api/admin/customers';
const PRODUCTS = '/api/admin/products';

// `alice` sees a slice; `root` and `reader` see everything. `reader` may pick customers (options)
// but not write them: its customers scope blocks every operation but `options`.
const restricted = (user: DemoUser) => user.id === 'alice';

const customerServer = defineResourceServer<typeof customers, DemoUser, Prisma.CustomerWhereInput>(
  customers,
  {
    scope: ({ user, operation }) => {
      if (user.id === 'reader') return operation === 'options' ? undefined : { id: -1 };
      return restricted(user) ? { email: { endsWith: '@example.com' } } : undefined;
    },
  },
);

// Products: `activeOnly` sees active products; the delete hooks log what they are told, and
// deleting SKU-005 also deactivates product 3 / touches product 7 through `tx` or another client.
const afterDeleted: unknown[] = [];
let concurrentTouch: (() => Promise<unknown>) | undefined;
const productServer = defineResourceServer<typeof products, DemoUser, Prisma.ProductWhereInput>(
  products,
  {
    scope: ({ user }) => (user.id === 'activeOnly' ? { active: true } : undefined),
    hooks: {
      async beforeDelete(record, { tx }) {
        if (record.sku === 'SKU-005') {
          // Takes product 3 out of the activeOnly scope while the batch is being deleted.
          await tx.product.update({ where: { id: 3 }, data: { active: false } });
          await concurrentTouch?.();
        }
      },
      afterDelete: (record) => {
        afterDeleted.push(record.id);
      },
    },
  },
);

const orderServer = defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(orders, {
  actions: orderActions,
  scope: ({ user }) =>
    restricted(user) ? { customer: { email: { endsWith: '@example.com' } } } : undefined,
  hooks: {
    beforeCreate: (data, { user }) => {
      if (data.reference === 'ORD-503')
        throw new ServiceUnavailableException('Upstream maintenance');
      return {
        ...data,
        notes: data.notes ?? `created by ${user.id}`,
        // Moves the order out of the scope: the write must be rolled back with 403.
        ...(data.reference === 'ORD-ESCAPE' ? { customerId: 2 } : {}),
      };
    },
    beforeUpdate: (data, { record }) => ({
      ...data,
      notes: `was ${record.status}`,
    }),
    async afterSave(record, { tx, operation }) {
      // A write through the transaction client: it must roll back with the order.
      await tx.customer.update({ where: { id: 1 }, data: { phone: `after ${operation}` } });
      if (record.reference === 'ORD-BOOM') throw new ConflictException('Boom');
    },
    beforeDelete(record) {
      if (record.status === 'shipped') {
        throw new ConflictException({
          statusCode: 409,
          message: 'Shipped orders cannot be deleted',
          code: 'conflict',
        });
      }
    },
  },
});

describe('FilaModule scope, hooks and getUser (fila_test)', () => {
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
  const alice = () => as('alice');

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          resources: [customerServer, productServer, orderServer],
          metadata: filaMetadata,
          inject: [PrismaService],
          useFactory: (prisma: PrismaService) => ({
            prisma,
            getUser: (context) => {
              const header = context
                .switchToHttp()
                .getRequest<{ headers: Record<string, unknown> }>().headers['x-user'];
              // An auth provider that is down: the 503 must reach the client (WP1.2 review I3).
              if (header === 'unavailable')
                throw new ServiceUnavailableException('Auth provider down');
              return typeof header === 'string' ? { id: header, role: 'admin' as const } : null;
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

  describe('getUser', () => {
    it.each([
      ['get', `${ORDERS}?sort=nope`],
      ['get', `${ORDERS}/1`],
      ['get', `${ORDERS}/options/customer?ids=x`],
      ['post', ORDERS],
      ['delete', `${ORDERS}/1`],
    ] as const)('no user → 401 before any other check (%s %s)', async (method, url) => {
      const res = await as()[method](url).expect(401);
      expect(res.body).toEqual({
        statusCode: 401,
        message: 'Authentication required',
        code: 'unauthorized',
      });
    });

    it('an HttpException 5xx from getUser keeps its status, with a generic message', async () => {
      const res = await as('unavailable').get(ORDERS).expect(503);
      expect(res.body).toEqual({
        statusCode: 503,
        message: 'Internal server error',
        code: 'internal',
      });
    });

    it('without controller: false, customers gets a generated controller (scoped)', async () => {
      const res = await alice().get(CUSTOMERS).expect(200);
      expect(res.body.total).toBe(2);
    });
  });

  describe('scope', () => {
    it('list and count only see records inside it, also combined with an or group', async () => {
      const all = await as('root').get(ORDERS).expect(200);
      expect(all.body.total).toBe(4);

      const res = await alice().get(`${ORDERS}?sort=reference`).expect(200);
      expect(res.body.total).toBe(3);
      expect(res.body.data.map((o: { reference: string }) => o.reference)).toEqual([
        'ORD-001',
        'ORD-003',
        'ORD-004',
      ]);

      const filters = filtersParam([
        {
          operator: 'or',
          value: [
            { field: 'status', operator: 'eq', value: 'shipped' },
            { field: 'status', operator: 'eq', value: 'cancelled' },
          ],
        },
      ]);
      const grouped = await alice().get(`${ORDERS}?sort=reference&filters=${filters}`).expect(200);
      expect(grouped.body.total).toBe(2);
      expect(grouped.body.data.map((o: { reference: string }) => o.reference)).toEqual([
        'ORD-003',
        'ORD-004',
      ]);

      const getMany = filtersParam([{ field: 'id', operator: 'in', value: [1, 2] }]);
      const many = await alice().get(`${ORDERS}?filters=${getMany}`).expect(200);
      expect(many.body.data.map((o: { id: number }) => o.id)).toEqual([1]);
    });

    it('a record outside it is 404 on get, update and delete', async () => {
      await as('root').get(`${ORDERS}/2`).expect(200);
      const get = await alice().get(`${ORDERS}/2`).expect(404);
      expect(get.body).toEqual({ statusCode: 404, message: 'Order not found', code: 'not_found' });
      await alice().patch(`${ORDERS}/2`).send({ notes: 'x' }).expect(404);
      await alice().delete(`${ORDERS}/2`).expect(404);
      const order = await prisma.order.findUniqueOrThrow({ where: { id: 2 } });
      expect(order.notes).toBeNull();
    });

    it('bulk delete only counts the ids inside it', async () => {
      // 3 is cancelled (deletable) and in scope; 2 is out of scope.
      const res = await alice()
        .post(`${ORDERS}/bulk/delete`)
        .send({ ids: [2, 3] })
        .expect(200);
      expect(res.body).toEqual({ count: 1 });
      expect((await prisma.order.findMany({ select: { id: true } })).map((o) => o.id)).toEqual([
        1, 2, 4,
      ]);
    });

    it('options and foreign keys use the target scope', async () => {
      const options = await alice().get(`${ORDERS}/options/customer`).expect(200);
      expect(options.body.data.map((o: { value: number }) => o.value)).toEqual([1, 3]);
      const ids = await alice().get(`${ORDERS}/options/customer?ids=1&ids=2`).expect(200);
      expect(ids.body.data).toEqual([{ value: 1, label: 'Ada Lovelace' }]);

      const create = await alice()
        .post(ORDERS)
        .send({ reference: 'ORD-300', customerId: 2, total: '1' })
        .expect(422);
      expect(create.body.errors).toEqual({ customerId: ['The selected customer does not exist'] });
      const update = await alice().patch(`${ORDERS}/1`).send({ customerId: 2 }).expect(422);
      expect(update.body.errors).toEqual({ customerId: ['The selected customer does not exist'] });
      await as('root').patch(`${ORDERS}/1`).send({ customerId: 2 }).expect(200);
    });

    it('a foreign key is checked with the target scope of `options`, not create/update (WP1.2 review I1)', async () => {
      // `reader` cannot write customers (their scope blocks create/update/…) but can pick them.
      const options = await as('reader').get(`${ORDERS}/options/customer`).expect(200);
      expect(options.body.data).toHaveLength(3);
      const created = await as('reader')
        .post(ORDERS)
        .send({ reference: 'ORD-FK', customerId: 1, total: '10' })
        .expect(201);
      expect(created.body.customerId).toBe(1);
      await as('reader').patch(`${ORDERS}/${created.body.id}`).send({ customerId: 2 }).expect(200);
      // …and the customers resource itself stays closed for that user.
      await as('reader').get(`${CUSTOMERS}/1`).expect(404);
      await as('reader')
        .patch(`${CUSTOMERS}/1`)
        .send({ name: 'Ada', email: 'ada@example.com' })
        .expect(404);
    });

    it('a write that leaves the scope is rolled back with 403', async () => {
      const res = await alice()
        .post(ORDERS)
        .send({ reference: 'ORD-ESCAPE', customerId: 1, total: '1' })
        .expect(403);
      expect(res.body).toMatchObject({ statusCode: 403, code: 'forbidden' });
      expect(await prisma.order.count({ where: { reference: 'ORD-ESCAPE' } })).toBe(0);
    });
  });

  describe('hooks (inside the write transaction)', () => {
    it('beforeCreate may add data; afterSave writes through tx', async () => {
      const res = await alice()
        .post(ORDERS)
        .send({ reference: 'ORD-400', customerId: 3, total: '2' })
        .expect(201);
      expect(res.body.notes).toBe('created by alice');
      const ada = await prisma.customer.findUniqueOrThrow({ where: { id: 1 } });
      expect(ada.phone).toBe('after create');
    });

    it('an HttpException 5xx from a hook keeps its status and rolls back', async () => {
      const res = await alice()
        .post(ORDERS)
        .send({ reference: 'ORD-503', customerId: 1, total: '3' })
        .expect(503);
      expect(res.body).toEqual({
        statusCode: 503,
        message: 'Internal server error',
        code: 'internal',
      });
      expect(await prisma.order.count({ where: { reference: 'ORD-503' } })).toBe(0);
    });

    it('beforeUpdate receives the current record', async () => {
      const res = await alice().patch(`${ORDERS}/1`).send({ status: 'processing' }).expect(200);
      expect(res.body).toMatchObject({ status: 'processing', notes: 'was pending' });
    });

    it('a throwing afterSave rolls back the write and the hook’s own writes', async () => {
      const res = await alice()
        .post(ORDERS)
        .send({ reference: 'ORD-BOOM', customerId: 1, total: '3' })
        .expect(409);
      expect(res.body).toEqual({ statusCode: 409, message: 'Boom', code: 'conflict' });
      expect(await prisma.order.count({ where: { reference: 'ORD-BOOM' } })).toBe(0);
      const ada = await prisma.customer.findUniqueOrThrow({ where: { id: 1 } });
      expect(ada.phone).toBeNull();

      await alice().patch(`${ORDERS}/1`).send({ reference: 'ORD-BOOM' }).expect(409);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: 1 } })).reference).toBe(
        'ORD-001',
      );
    });

    it('afterDelete of a bulk delete only hears about what was really deleted (WP1.2 review I6)', async () => {
      afterDeleted.length = 0;
      // Products 3 and 5 are active, in scope and have no order items. Deleting 5 deactivates 3.
      const res = await as('activeOnly')
        .post(`${PRODUCTS}/bulk/delete`)
        .send({ ids: [3, 5] })
        .expect(200);
      expect(res.body).toEqual({ count: 1 });
      expect(afterDeleted).toEqual([5]);
      expect(await prisma.product.findUnique({ where: { id: 3 } })).toMatchObject({
        active: false,
      });
      expect(await prisma.product.findUnique({ where: { id: 5 } })).toBeNull();
    });

    it('a bulk delete with hooks runs in one snapshot: a concurrent change is a 409', async () => {
      afterDeleted.length = 0;
      // While the batch runs, another connection changes product 7, which the batch read already.
      concurrentTouch = () => prisma.product.update({ where: { id: 7 }, data: { stock: 999 } });
      try {
        const res = await as('root')
          .post(`${PRODUCTS}/bulk/delete`)
          .send({ ids: [5, 7] })
          .expect(409);
        expect(res.body).toMatchObject({ statusCode: 409, code: 'conflict' });
      } finally {
        concurrentTouch = undefined;
      }
      expect(afterDeleted).toEqual([]);
      expect(await prisma.product.count({ where: { id: { in: [5, 7] } } })).toBe(2);
    });

    it('beforeDelete vetoes, also per record in a bulk delete (all or nothing)', async () => {
      const res = await alice().delete(`${ORDERS}/4`).expect(409);
      expect(res.body).toEqual({
        statusCode: 409,
        message: 'Shipped orders cannot be deleted',
        code: 'conflict',
      });
      await alice()
        .post(`${ORDERS}/bulk/delete`)
        .send({ ids: [1, 4] })
        .expect(409);
      expect(await prisma.order.count()).toBe(4);
      await alice().delete(`${ORDERS}/1`).expect(200);
    });
  });
});
