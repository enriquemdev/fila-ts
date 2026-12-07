/**
 * Form rules on the server (docs/protocol.md §14.2, WP2.4): `applyFormRules` runs after the policy
 * and before `input`/`update` on every `POST` and `PATCH`, so `visible`, `disabled`, `required`,
 * `options` and `policy.fields` cannot be bypassed from a client. The user is the `x-user` header.
 *
 * - `orders` (a local resource on the Order model): a status workflow with dynamic options, notes
 *   required in some states, a total that only some states (or a "repriced" note) unlock, and a
 *   customer that moves only if the user may delete the order (`can` in a closure). `root` passes
 *   every rule (`before`), `mute` cannot write notes, `reader` cannot update; only `root` changes a
 *   stored reference (a denied key that is not a form field).
 * - `products` (the shared example): a free item (price 0) is never on sale and tracks no stock.
 */
import { belongsTo, decimalString, defineResource, type SelectOption } from '@fila-ts/core';
import {
  customerInput,
  ORDER_STATUSES,
  type OrderStatus,
  products,
} from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';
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

/** The statuses an order may move to (the current one included). */
const NEXT: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending: ['pending', 'processing', 'cancelled'],
  processing: ['processing', 'shipped', 'cancelled'],
  shipped: ['shipped', 'delivered'],
  delivered: ['delivered'],
  cancelled: ['cancelled'],
};
const statusOptions = (statuses: readonly OrderStatus[]): SelectOption[] =>
  statuses.map((value) => ({ value, label: value }));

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
    reference: z.string().min(3, 'Reference is too short'),
    // A default the rules must see when the key is omitted (§14.2).
    status: z.enum(ORDER_STATUSES).default('processing'),
    customerId: customers.id.schema,
    total: decimalString(),
    // Can be hidden, so optional in input; `required` says when it is needed.
    notes: z.string().nullish(),
  }),
  relations: {
    customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: { columns: [{ type: 'text', field: 'reference' }] },
  form: {
    schema: [
      {
        type: 'belongsTo',
        name: 'customerId',
        relation: 'customer',
        disabled: ({ operation, can }) => operation === 'edit' && !can('delete'),
      },
      {
        type: 'select',
        name: 'status',
        options: ({ operation, record }) =>
          statusOptions(
            operation === 'create' ? ['pending', 'processing'] : NEXT[record?.status ?? 'pending'],
          ),
        disabled: ({ record }) => record?.status === 'delivered' || record?.status === 'cancelled',
      },
      {
        type: 'section',
        heading: 'Notes',
        visible: ({ get }) => get('status') === 'processing' || get('status') === 'cancelled',
        schema: [{ type: 'textarea', name: 'notes', required: true }],
      },
      {
        type: 'number',
        name: 'total',
        visible: ({ operation, get }) =>
          operation === 'create' ||
          get('status') === 'pending' ||
          get('notes') === 'repriced' ||
          get('reference') === 'ORD-UNLOCK',
      },
    ],
  },
});

const id = (user: DemoUser) => user.id;

const orderServer = defineResourceServer<typeof orders, DemoUser>(orders, {
  policy: {
    before: (user) => (id(user) === 'root' ? true : undefined),
    viewAny: () => true,
    view: () => true,
    create: () => true,
    update: (user) => id(user) !== 'reader',
    delete: (_user, order) => order.status === 'pending',
    deleteAny: () => true,
    fields: {
      // Anyone sets it on create; only `root` changes it afterwards.
      reference: (_user, order) => order === undefined,
      notes: (user) => id(user) !== 'mute',
    },
  },
});

function testModule() {
  return Test.createTestingModule({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        resources: [customers, products, orderServer],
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

describe('Form rules on the server (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (user: string) => {
    const agent = request(app.getHttpServer());
    return {
      post: (url: string) => agent.post(url).set('x-user', user),
      patch: (url: string) => agent.patch(url).set('x-user', user),
    };
  };
  const order = (orderId: number) =>
    prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { reference: true, status: true, customerId: true, total: true, notes: true },
    });
  const NEW_ORDER = { reference: 'ORD-500', customerId: 1, total: '5.00' };

  beforeAll(async () => {
    app = configureApp((await testModule()).createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await seedFila(prisma);
    // Orders 1 pending, 2 shipped, 3 cancelled (with the note a cancelled order needs), 4 shipped.
    await prisma.order.update({ where: { id: 3 }, data: { notes: 'Customer request' } });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('POST', () => {
    it('a defaulted key still drives the rules: omitting status (processing) requires notes', async () => {
      const res = await as('clerk').post(ORDERS).send(NEW_ORDER).expect(422);
      expect(res.body).toMatchObject({ code: 'validation', errors: { notes: ['Required'] } });
      const pending = await as('clerk')
        .post(ORDERS)
        .send({ ...NEW_ORDER, status: 'pending' })
        .expect(201);
      expect(pending.body).toMatchObject({ status: 'pending', notes: null });
      const noted = await as('clerk')
        .post(ORDERS)
        .send({ ...NEW_ORDER, reference: 'ORD-501', notes: 'Rush' })
        .expect(201);
      expect(noted.body).toMatchObject({ status: 'processing', notes: 'Rush' });
    });

    it('a value outside the options → 422 Invalid option, though the enum accepts it', async () => {
      const res = await as('clerk')
        .post(ORDERS)
        .send({ ...NEW_ORDER, status: 'shipped', notes: 'x' })
        .expect(422);
      expect(res.body.errors).toEqual({ status: ['Invalid option'] });
    });

    it('rule and schema errors come in one 422', async () => {
      const res = await as('clerk')
        .post(ORDERS)
        .send({ reference: 'x', customerId: 1, total: 'abc' })
        .expect(422);
      expect(Object.keys(res.body.errors).sort()).toEqual(['notes', 'reference', 'total']);
      expect(res.body.errors.notes).toEqual(['Required']);
      expect(res.body.errors.reference).toEqual(['Reference is too short']);
    });

    it('a hidden field is not written (create gets the schema default)', async () => {
      const res = await as('clerk')
        .post(ORDERS)
        .send({ ...NEW_ORDER, status: 'pending', notes: 'sneaky' })
        .expect(201);
      expect(res.body.notes).toBeNull();
    });
  });

  describe('PATCH', () => {
    it('required is not skipped by omitting the key: the stored value counts', async () => {
      const res = await as('clerk').patch(`${ORDERS}/1`).send({ status: 'processing' }).expect(422);
      expect(res.body.errors).toEqual({ notes: ['Required'] });
      expect((await order(1)).status).toBe('pending');
      await as('clerk')
        .patch(`${ORDERS}/1`)
        .send({ status: 'processing', notes: 'Packing' })
        .expect(200);
    });

    it('dynamic options come from the stored record: a status that is not a next step → 422', async () => {
      const back = await as('clerk').patch(`${ORDERS}/2`).send({ status: 'pending' }).expect(422);
      expect(back.body.errors).toEqual({ status: ['Invalid option'] });
      await as('clerk').patch(`${ORDERS}/1`).send({ status: 'delivered' }).expect(422);
      await as('clerk').patch(`${ORDERS}/2`).send({ status: 'delivered' }).expect(200);
    });

    it('a forged disabled field is not written and does not unlock its dependents', async () => {
      // Order 3 is cancelled (status disabled); `pending` would make `total` visible.
      await as('clerk')
        .patch(`${ORDERS}/3`)
        .send({ status: 'pending', total: '99.00' })
        .expect(200);
      expect(await order(3)).toMatchObject({ status: 'cancelled', total: expect.anything() });
      expect(String((await order(3)).total)).toBe('30');
    });

    it('a forged hidden field is not written and does not unlock its dependents', async () => {
      // Order 2 is shipped: notes are hidden, and a "repriced" note would unlock `total`.
      await as('clerk').patch(`${ORDERS}/2`).send({ notes: 'repriced', total: '1.00' }).expect(200);
      const shipped = await order(2);
      expect(shipped.notes).toBeNull();
      expect(String(shipped.total)).toBe('20');
      // Control: on a cancelled order the note is writable, so it unlocks `total`.
      const res = await as('clerk')
        .patch(`${ORDERS}/3`)
        .send({ notes: 'repriced', total: '1.00' })
        .expect(200);
      expect(res.body).toMatchObject({ notes: 'repriced', total: '1' });
    });

    it('a field the policy denies is not written and does not unlock its dependents', async () => {
      const res = await as('mute')
        .patch(`${ORDERS}/3`)
        .send({ notes: 'repriced', total: '1.00' })
        .expect(200);
      expect(res.body).toMatchObject({ notes: 'Customer request', total: '30' });
      expect(res.body.$abilities.fields).toEqual({ reference: false, notes: false });
    });

    it('a denied key that is not a form field is dropped and cannot unlock dependent fields', async () => {
      await as('clerk').patch(`${ORDERS}/1`).send({ reference: 'ORD-NEW' }).expect(200);
      expect((await order(1)).reference).toBe('ORD-001');
      // Order 2 is shipped: forging `reference: 'ORD-UNLOCK'` must not make `total` visible either.
      await as('clerk')
        .patch(`${ORDERS}/2`)
        .send({ reference: 'ORD-UNLOCK', total: '1.00' })
        .expect(200);
      expect((await order(2)).reference).toBe('ORD-002');
      expect(String((await order(2)).total)).toBe('20');
      // Control: `root` can write `reference`, so `ORD-UNLOCK` unlocks `total` too.
      await as('root')
        .patch(`${ORDERS}/2`)
        .send({ reference: 'ORD-UNLOCK', total: '1.00' })
        .expect(200);
      expect((await order(2)).reference).toBe('ORD-UNLOCK');
      expect(String((await order(2)).total)).toBe('1');
    });

    it('closures see the evaluated policy through can()', async () => {
      // `customerId` is disabled unless the user may delete the order (only pending ones).
      await as('clerk').patch(`${ORDERS}/2`).send({ customerId: 3 }).expect(200);
      expect((await order(2)).customerId).toBe(2);
      await as('clerk').patch(`${ORDERS}/1`).send({ customerId: 3 }).expect(200);
      expect((await order(1)).customerId).toBe(3);
    });

    it('keeps the order of checks: 404 and 403 come before any rule (422)', async () => {
      await as('clerk').patch(`${ORDERS}/999`).send({ status: 'bogus' }).expect(404);
      await as('reader').patch(`${ORDERS}/1`).send({ status: 'delivered' }).expect(403);
    });
  });

  describe('products (shared example)', () => {
    const FREE = { name: 'Sample', sku: 'sample-1', price: '0' };

    it('a free item cannot be on sale, even when active is omitted (its default is true)', async () => {
      const omitted = await as('clerk').post(PRODUCTS).send(FREE).expect(422);
      expect(omitted.body.errors).toEqual({ active: ['Invalid option'] });
      const forged = await as('clerk')
        .post(PRODUCTS)
        .send({ ...FREE, active: true })
        .expect(422);
      expect(forged.body.errors).toEqual({ active: ['Invalid option'] });
      // Hidden for a free item: the forged stock is not written (the default, 0).
      const created = await as('clerk')
        .post(PRODUCTS)
        .send({ ...FREE, active: false, stock: 9 })
        .expect(201);
      expect(created.body).toMatchObject({ price: '0', active: false, stock: 0 });
    });

    it('a PATCH that makes an item free re-checks the stored status and hides the stock', async () => {
      // Product 1 is on sale; the PATCH omits `active`, so the stored `true` is checked.
      const res = await as('clerk').patch(`${PRODUCTS}/1`).send({ price: '0' }).expect(422);
      expect(res.body.errors).toEqual({ active: ['Invalid option'] });
      const free = await as('clerk')
        .patch(`${PRODUCTS}/1`)
        .send({ price: '0', active: false, stock: 99 })
        .expect(200);
      expect(free.body).toMatchObject({ price: '0', active: false, stock: 1 });
    });
  });
});
