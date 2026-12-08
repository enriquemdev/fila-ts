/**
 * Global search e2e (WP2.6, docs/protocol.md §17): `GET /_search?q=…`.
 *
 * Covers every rule of §17 against real Postgres:
 * - 401 without user;
 * - 400 on missing `q`, empty `q`, unknown params, repeated `q`, NUL, > MAX_STRING_LENGTH, > MAX_SEARCH_TERMS;
 * - excludes `controller: false` resources;
 * - respects `viewAny` policy per resource;
 * - applies per-resource `scope` (`operation: 'search'`);
 * - excludes soft-deleted (trashed) records;
 * - respects `globalSearch.limit` and ordering (`recordTitle` asc, then `id` asc);
 * - groups in navigation order, omitting empty groups;
 * - supports relation paths in `globalSearch.fields` and `details`, and `splitSearchTerms: false`;
 * - truncates `title` and `details` values to `MAX_GLOBAL_SEARCH_DETAIL_LENGTH` so responses always
 *   pass `globalSearchResponseSchema`; omits `null` details; empty `recordTitle` falls back to `#<id>`.
 */
import {
  belongsTo,
  defineResource,
  globalSearchResponseSchema,
  MAX_GLOBAL_SEARCH_DETAIL_LENGTH,
  MAX_SEARCH_TERMS,
  MAX_STRING_LENGTH,
} from '@fila-ts/core';
import { customers, orders, products } from '@fila-ts/example-resources';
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
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const SEARCH = '/api/admin/_search';
const ADA_ADMIN_EMAIL = 'ada-admin@example.com';

type User = DemoUser;

// Custom resource variants to test limit, ordering, relation paths, controller:false, splitSearchTerms:false.
const searchCustomers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: customers.schema,
  input: customers.input,
  softDeletes: true,
  globalSearch: { details: ['email', 'phone'] },
  table: customers.table,
  navigation: { group: 'Shop', sort: 1 },
});

const searchProducts = defineResource('products', {
  model: 'Product',
  recordTitle: 'name',
  schema: products.schema,
  input: products.input,
  table: { columns: products.table.columns, search: ['name', 'sku'] },
  globalSearch: { fields: ['name', 'sku'], details: ['sku'], limit: 2 },
  navigation: { group: 'Shop', sort: 2 },
});

const searchOrders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: orders.schema,
  input: orders.input,
  relations: {
    customer: belongsTo(() => searchCustomers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
      searchable: ['name', 'email'],
    }),
  },
  table: {
    columns: orders.table.columns,
    search: ['reference', 'customer.name'],
    splitSearchTerms: false,
  },
  globalSearch: {
    fields: ['reference', 'customer.name', 'notes'],
    details: ['customer.name', 'notes'],
    limit: 5,
  },
  navigation: { group: 'Shop', sort: 3 },
});

const hiddenUsers = defineResource('users', {
  model: 'User',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
  }),
  input: z.object({ name: z.string(), email: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name', 'email'] },
  globalSearch: true,
  navigation: { sort: 0 },
});

describe('GET /_search global search (WP2.6, §17)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const seenScopeOps: string[] = [];

  const as = (id: string | undefined) => {
    const http = request(app.getHttpServer());
    return {
      get: (url: string) => (id ? http.get(url).set('x-user', id) : http.get(url)),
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
            // Registered out of navigation order on purpose: response must follow navigation order!
            defineResourceServer<typeof searchOrders, User, Prisma.OrderWhereInput>(searchOrders, {
              policy: { viewAny: () => true, view: () => true },
            }),
            defineResourceServer<typeof hiddenUsers, User, Prisma.UserWhereInput>(hiddenUsers, {
              controller: false,
            }),
            defineResourceServer<typeof searchProducts, User, Prisma.ProductWhereInput>(
              searchProducts,
              {
                policy: { viewAny: (user) => user.id !== 'no-products', view: () => true },
              },
            ),
            defineResourceServer<typeof searchCustomers, User, Prisma.CustomerWhereInput>(
              searchCustomers,
              {
                scope: ({ user, operation }) => {
                  if (operation === 'search') seenScopeOps.push(`customers:${user.id}`);
                  return user.id === 'scoped' ? { email: { endsWith: '@example.com' } } : undefined;
                },
                // `no-view-ada` may list customers but not open Ada: her result is left out (M6).
                policy: {
                  viewAny: () => true,
                  view: (user, customer) =>
                    user.id !== 'no-view-ada' || !customer.name.startsWith('Ada'),
                },
              },
            ),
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
    seenScopeOps.length = 0;
    await seedFila(prisma);
  });

  afterAll(async () => {
    // `seedFila` does not truncate `User`: leave nothing behind, so the suite re-runs alone (N5).
    await prisma?.user.deleteMany({ where: { email: ADA_ADMIN_EMAIL } });
    await app?.close();
  });

  it('401 without user', async () => {
    const res = await as(undefined).get(`${SEARCH}?q=ada`).expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, code: 'unauthorized' });
  });

  it('400 on missing, empty, repeated, unknown, NUL, too-long, or too-many-terms q', async () => {
    await as('admin').get(SEARCH).expect(400);
    await as('admin').get(`${SEARCH}?q=`).expect(400);
    await as('admin').get(`${SEARCH}?q=%20%20`).expect(400);
    await as('admin').get(`${SEARCH}?q=ada&q=bob`).expect(400);
    await as('admin').get(`${SEARCH}?q=ada&extra=1`).expect(400);
    await as('admin').get(`${SEARCH}?q=a%00b`).expect(400);
    await as('admin')
      .get(`${SEARCH}?q=${'a'.repeat(MAX_STRING_LENGTH + 1)}`)
      .expect(400);
    const tooMany = Array.from({ length: MAX_SEARCH_TERMS + 1 }, (_, i) => `t${i}`).join('%20');
    await as('admin').get(`${SEARCH}?q=${tooMany}`).expect(400);
  });

  it('returns groups in navigation order, excludes controller:false, omits empty groups and excludes trash', async () => {
    // Give Ada a phone so details includes both Email and Phone; add a matching user (controller:false).
    await prisma.customer.update({ where: { id: 1 }, data: { phone: '+1-555-0100' } });
    await prisma.user.deleteMany({ where: { email: ADA_ADMIN_EMAIL } });
    await prisma.user.create({
      data: { name: 'Ada Admin', email: ADA_ADMIN_EMAIL, role: 'admin' },
    });
    // Trash Cy (#3) so Cy must NOT appear in global search.
    await prisma.customer.update({ where: { id: 3 }, data: { deletedAt: new Date() } });

    const res = await as('admin').get(`${SEARCH}?q=Ada`).expect(200);
    expect(globalSearchResponseSchema.safeParse(res.body).success).toBe(true);
    // Customers (sort 1) before Orders (sort 3); Products omitted (no match); Users excluded (controller:false).
    expect(res.body.data.map((g: { resource: string }) => g.resource)).toEqual([
      'customers',
      'orders',
    ]);
    expect(res.body.data[0]).toEqual({
      resource: 'customers',
      label: 'Customers',
      results: [
        {
          id: 1,
          title: 'Ada Lovelace',
          details: { Email: 'ada@example.com', Phone: '+1-555-0100' },
        },
      ],
    });
    // Orders matched via relation path `customer.name` (Ada owns ORD-001 and ORD-004).
    expect(res.body.data[1].results.map((r: { title: string }) => r.title)).toEqual([
      'ORD-001',
      'ORD-004',
    ]);
    // Trashed customer Cy does not appear in customers group (orders still matches customer.name per §18.5).
    const cy = await as('admin').get(`${SEARCH}?q=Cy`).expect(200);
    expect(cy.body.data.map((g: { resource: string }) => g.resource)).toEqual(['orders']);
  });

  it('respects viewAny policy and per-resource scope (operation: search)', async () => {
    // `no-products` is denied viewAny on products.
    const res = await as('no-products').get(`${SEARCH}?q=SKU-001`).expect(200);
    expect(res.body).toEqual({ data: [] });

    const allowed = await as('admin').get(`${SEARCH}?q=SKU-001`).expect(200);
    expect(allowed.body.data.map((g: { resource: string }) => g.resource)).toEqual(['products']);

    // `scoped` only sees @example.com customers (Bob @example.org is excluded).
    const bobScoped = await as('scoped').get(`${SEARCH}?q=Bob`).expect(200);
    expect(
      bobScoped.body.data.find((g: { resource: string }) => g.resource === 'customers'),
    ).toBeUndefined();
    expect(seenScopeOps).toContain('customers:scoped');
  });

  it('leaves out the results whose `view` the policy denies (review WP2.6 M6)', async () => {
    const titles = async (user: string, q: string) => {
      const res = await as(user).get(`${SEARCH}?q=${q}`).expect(200);
      return (res.body.data as { resource: string; results: { title: string }[] }[])
        .filter((group) => group.resource === 'customers')
        .flatMap((group) => group.results.map((result) => result.title));
    };
    expect(await titles('admin', 'Ada')).toEqual(['Ada Lovelace']);
    expect(await titles('no-view-ada', 'Ada')).toEqual([]);
    expect(await titles('no-view-ada', 'Bob')).toEqual(['Bob Builder']);
  });

  it('respects globalSearch.limit and orders by recordTitle asc then id asc', async () => {
    // Create 3 products matching "Widget" (searchProducts limit is 2).
    await prisma.product.createMany({
      data: [
        { name: 'Widget Charlie', sku: 'WDG-C', price: '10.00', stock: 1 },
        { name: 'Widget Alpha', sku: 'WDG-A', price: '10.00', stock: 1 },
        { name: 'Widget Bravo', sku: 'WDG-B', price: '10.00', stock: 1 },
      ],
    });
    const res = await as('admin').get(`${SEARCH}?q=Widget`).expect(200);
    expect(res.body.data).toEqual([
      {
        resource: 'products',
        label: 'Products',
        results: [
          { id: expect.any(Number), title: 'Widget Alpha', details: { SKU: 'WDG-A' } },
          { id: expect.any(Number), title: 'Widget Bravo', details: { SKU: 'WDG-B' } },
        ],
      },
    ]);
  });

  it('truncates long details/title to MAX_GLOBAL_SEARCH_DETAIL_LENGTH, omits null details, and uses #<id> for empty title', async () => {
    const hugeNote = `LONGTOKEN ${'x'.repeat(MAX_GLOBAL_SEARCH_DETAIL_LENGTH + 200)}`;
    await prisma.order.update({ where: { id: 1 }, data: { notes: hugeNote } });
    // Empty name customer with null phone.
    const blank = await prisma.customer.create({
      data: { name: '', email: 'blank-title-token@example.com', phone: null },
    });

    const noteRes = await as('admin').get(`${SEARCH}?q=LONGTOKEN`).expect(200);
    expect(globalSearchResponseSchema.safeParse(noteRes.body).success).toBe(true);
    const noteValue: string = noteRes.body.data[0].results[0].details.Notes;
    expect(noteValue.length).toBe(MAX_GLOBAL_SEARCH_DETAIL_LENGTH);
    expect(noteValue.startsWith('LONGTOKEN ')).toBe(true);

    const blankRes = await as('admin').get(`${SEARCH}?q=blank-title-token`).expect(200);
    expect(globalSearchResponseSchema.safeParse(blankRes.body).success).toBe(true);
    expect(blankRes.body.data[0].results[0]).toEqual({
      id: blank.id,
      title: `#${blank.id}`,
      details: { Email: 'blank-title-token@example.com' },
    });
  });
});
