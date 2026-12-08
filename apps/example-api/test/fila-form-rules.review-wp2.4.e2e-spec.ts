/**
 * Review of WP2.4 (docs/reviews/wp2.4.md): HTTP attacks on the server form rules
 * (docs/protocol.md §14.2). The F1 and F2 tests reproduced the findings as `it.fails`; the fix lane
 * (wp/2.12) flipped them to `it`. Plain `it` tests are controls (what must keep working).
 *
 * The resources are local to this file (model `Order`, fixtures of `seedFila`: orders 1 pending,
 * 2 shipped, 3 cancelled, 4 shipped). The user is the `x-user` header.
 */
import { belongsTo, decimalString, defineResource } from '@fila-ts/core';
import { customerInput, ORDER_STATUSES } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { configureApp } from '../src/configure-app.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const ORDERS = '/api/admin/orders';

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

const orderSchema = z.object({
  id: z.number().int(),
  reference: z.string(),
  status: z.enum(ORDER_STATUSES),
  customerId: z.number().int(),
  total: decimalString(),
  notes: z.string().nullable(),
});

/**
 * F1: `status` is disabled once an order is cancelled or delivered; `notes` (required) is only
 * shown while the order is processing or cancelled.
 */
const workflowOrders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: orderSchema,
  input: z.object({
    reference: z.string().min(3),
    status: z.enum(ORDER_STATUSES).default('processing'),
    customerId: customers.id.schema,
    total: decimalString(),
    notes: z.string().nullish(),
  }),
  relations: {
    customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: { columns: [{ type: 'text', field: 'reference' }] },
  form: {
    schema: [
      {
        type: 'select',
        name: 'status',
        options: ORDER_STATUSES.map((value) => ({ value, label: value })),
        disabled: ({ record }) => record?.status === 'delivered' || record?.status === 'cancelled',
      },
      {
        type: 'section',
        heading: 'Notes',
        visible: ({ get }) => get('status') === 'processing' || get('status') === 'cancelled',
        schema: [{ type: 'textarea', name: 'notes', required: true }],
      },
    ],
  },
});

/**
 * F2: the customer is chosen on create and never changes (`customerId` is a form field, but not in
 * `update`); the notes of an order can be edited only for customer 1 (say, a key account). The
 * client disables `customerId` on edit and reads the record's value; the server evaluates the
 * closure on `{ ...stored, ...body }`.
 */
const createOnlyCustomerOrders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: orderSchema,
  input: z.object({
    reference: z.string().min(3),
    customerId: customers.id.schema,
    total: decimalString(),
    notes: z.string().nullish(),
  }),
  update: z.object({
    reference: z.string().min(3).optional(),
    total: decimalString().optional(),
    notes: z.string().nullish(),
  }),
  relations: {
    customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: { columns: [{ type: 'text', field: 'reference' }] },
  form: {
    schema: [
      { type: 'belongsTo', name: 'customerId', relation: 'customer' },
      {
        type: 'textarea',
        name: 'notes',
        visible: ({ operation, get }) => operation === 'create' || get('customerId') === 1,
      },
    ],
  },
});

/**
 * F2 (create): a closure that reads a key the input schema does not accept (`status`, through a
 * cast) never sees a forged value for it.
 */
const untypedKeyOrders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: orderSchema,
  input: z.object({
    reference: z.string().min(3),
    customerId: customers.id.schema,
    total: decimalString(),
    notes: z.string().nullish(),
  }),
  relations: {
    customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: { columns: [{ type: 'text', field: 'reference' }] },
  form: {
    schema: [
      { type: 'belongsTo', name: 'customerId', relation: 'customer' },
      {
        type: 'textarea',
        name: 'notes',
        visible: ({ get }) => (get as (name: string) => unknown)('status') === 'processing',
      },
    ],
  },
});

type AnyOrders = typeof workflowOrders | typeof createOnlyCustomerOrders | typeof untypedKeyOrders;

function appFor(orders: AnyOrders) {
  return Test.createTestingModule({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        resources: [
          customers,
          defineResourceServer(orders as typeof workflowOrders, {
            policy: {
              viewAny: () => true,
              view: () => true,
              create: () => true,
              update: () => true,
              delete: () => true,
              deleteAny: () => true,
            },
          }),
        ],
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

function suite(orders: AnyOrders) {
  const ctx = {} as { app: INestApplication<App>; prisma: PrismaService };
  beforeAll(async () => {
    ctx.app = configureApp((await appFor(orders)).createNestApplication<INestApplication<App>>());
    await ctx.app.init();
    ctx.prisma = ctx.app.get(PrismaService);
  });
  beforeEach(async () => {
    await seedFila(ctx.prisma);
    await ctx.prisma.order.update({ where: { id: 3 }, data: { notes: 'Customer request' } });
  });
  afterAll(async () => {
    await ctx.app?.close();
  });
  return {
    post: () => request(ctx.app.getHttpServer()).post(ORDERS).set('x-user', 'clerk'),
    patch: (id: number) =>
      request(ctx.app.getHttpServer()).patch(`${ORDERS}/${id}`).set('x-user', 'clerk'),
    notes: async (id: number) =>
      (await ctx.prisma.order.findUniqueOrThrow({ where: { id }, select: { notes: true } })).notes,
  };
}

describe('WP2.4 review · F1: a transiently hidden field loses its value (fila_test)', () => {
  const api = suite(workflowOrders);

  it('control: a writable note on a cancelled order is saved', async () => {
    await api.patch(3).send({ notes: 'Updated' }).expect(200);
    expect(await api.notes(3)).toBe('Updated');
  });

  // F1: the forged/stale `status` (disabled) hides `notes` in the first pass; `status` is reverted
  // to `cancelled`, `notes` becomes writable again, but its body value was already dropped: 200
  // and the note is silently not saved.
  it('a disabled stale status does not make the server drop a writable note', async () => {
    await api.patch(3).send({ status: 'shipped', notes: 'Updated' }).expect(200);
    expect(await api.notes(3)).toBe('Updated');
  });
});

describe('WP2.4 review · F2: closures read forged keys outside the write schema (fila_test)', () => {
  const api = suite(createOnlyCustomerOrders);

  it('control: notes of an order of customer 1 are writable', async () => {
    await api.patch(1).send({ notes: 'ok' }).expect(200);
    expect(await api.notes(1)).toBe('ok');
  });

  it('control: notes of an order of another customer are not writable', async () => {
    await api.patch(2).send({ notes: 'blocked' }).expect(200);
    expect(await api.notes(2)).toBeNull();
  });

  // F2: `customerId` is not in `update`, so zod strips it after the rules ran, but the rules
  // evaluated `get('customerId')` on `{ ...stored, ...body }`: the forged `1` unlocks `notes`.
  it('a forged key that the write schema does not accept cannot unlock a field', async () => {
    await api.patch(2).send({ customerId: 1, notes: 'forged' }).expect(200);
    expect(await api.notes(2)).toBeNull();
  });
});

describe('WP2.4 fixes · F2: untyped keys on create (fila_test)', () => {
  const api = suite(untypedKeyOrders);

  it('a key outside the input schema cannot unlock a field on create', async () => {
    const res = await api
      .post()
      .send({
        reference: 'F2-UNTYPED',
        customerId: 1,
        total: '1.00',
        status: 'processing',
        notes: 'forged',
      })
      .expect(201);
    expect(await api.notes(res.body.id)).toBeNull();
  });
});

describe('WP2.4 fixes · F2: a form field outside `update` is not writable on edit (fila_test)', () => {
  const api = suite(createOnlyCustomerOrders);

  it('PATCH keeps the stored customer and evaluates rules with it', async () => {
    await api.patch(1).send({ customerId: 2, notes: 'kept' }).expect(200);
    expect(await api.notes(1)).toBe('kept');
  });
});
