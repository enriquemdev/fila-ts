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
import { ConflictException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/fila.config.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { filtersParam, seedFila } from './fila-fixtures.js';

const ORDERS = '/api/admin/orders';
const CUSTOMERS = '/api/admin/customers';

const restricted = (user: DemoUser) => user.id !== 'root';

const customerServer = defineResourceServer<typeof customers, DemoUser, Prisma.CustomerWhereInput>(
  customers,
  { scope: ({ user }) => (restricted(user) ? { email: { endsWith: '@example.com' } } : undefined) },
);

const orderServer = defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(orders, {
  scope: ({ user }) =>
    restricted(user) ? { customer: { email: { endsWith: '@example.com' } } } : undefined,
  hooks: {
    beforeCreate: (data, { user }) => ({
      ...data,
      notes: data.notes ?? `created by ${user.id}`,
      // Moves the order out of the scope: the write must be rolled back with 403.
      ...(data.reference === 'ORD-ESCAPE' ? { customerId: 2 } : {}),
    }),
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
          resources: [customerServer, products, orderServer],
          metadata: filaMetadata,
          inject: [PrismaService],
          useFactory: (prisma: PrismaService) => ({
            prisma,
            getUser: (context) => {
              const header = context
                .switchToHttp()
                .getRequest<{ headers: Record<string, unknown> }>().headers['x-user'];
              return typeof header === 'string' ? { id: header } : null;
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
