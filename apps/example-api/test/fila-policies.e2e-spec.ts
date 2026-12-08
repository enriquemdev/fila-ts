/**
 * Policies of the example app (docs/protocol.md §12, WP2.1), through AppModule: the demo `admin`
 * (default) and the read-only `viewer` (header `x-fila-demo-role` or cookie `fila_demo_role`).
 *
 * - viewer: reads customers, products and orders; `users` is hidden (403); every write is 403 —
 *   **before** the body is validated (an invalid body is still 403, not 422) and after the 404 of
 *   an unknown id (the policy never reveals a row).
 * - admin: everything, but shipped/delivered orders cannot be deleted (403 single, skipped in bulk).
 */
import { meResponseSchema } from '@fila-ts/core';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const API = '/api/admin';
const CUSTOMERS = `${API}/customers`;
const PRODUCTS = `${API}/products`;
const ORDERS = `${API}/orders`;
const USERS = `${API}/users`;

const FORBIDDEN = { statusCode: 403, code: 'forbidden', message: expect.any(String) };
const READ_ONLY = { view: true, update: false, delete: false, actions: {} };
const ALL = { view: true, update: true, delete: true, actions: {} };
// Orders have custom actions (WP2.2): `markDelivered` for admins on unfinished orders.
const ORDER_READ_ONLY = { ...READ_ONLY, actions: { markDelivered: false } };
const ORDER_ALL = { ...ALL, actions: { markDelivered: true } };

describe('Example policies: admin and viewer (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (role: 'admin' | 'viewer' | undefined) => {
    const agent = request(app.getHttpServer());
    const withRole = <T extends { set(name: string, value: string): T }>(test: T): T =>
      role ? test.set('x-fila-demo-role', role) : test;
    return {
      get: (url: string) => withRole(agent.get(url)),
      post: (url: string) => withRole(agent.post(url)),
      patch: (url: string) => withRole(agent.patch(url)),
      delete: (url: string) => withRole(agent.delete(url)),
    };
  };
  const viewer = () => as('viewer');
  const admin = () => as('admin');

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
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

  describe('GET /_me', () => {
    it('describes the admin and its abilities on every resource (meResponseSchema)', async () => {
      const res = await as(undefined).get(`${API}/_me`).expect(200);
      expect(meResponseSchema.safeParse(res.body).success).toBe(true);
      const all = { viewAny: true, create: true, deleteAny: true, actions: {}, fields: {} };
      expect(res.body).toEqual({
        user: { id: 'demo', name: 'Demo admin' },
        resources: {
          customers: { ...all, restoreAny: true, forceDeleteAny: true, export: true },
          products: all,
          orders: { ...all, actions: { exportSummary: true, cancel: true }, export: true },
          users: all,
        },
      });
    });

    it('describes the viewer (header or cookie): read-only, without users', async () => {
      const read = { viewAny: true, create: false, deleteAny: false, actions: {}, fields: {} };
      const expected = {
        user: { id: 'demo', name: 'Demo viewer' },
        resources: {
          customers: { ...read, restoreAny: false, forceDeleteAny: false, export: false },
          products: read,
          orders: { ...read, actions: { exportSummary: true, cancel: false }, export: false },
          users: { ...read, viewAny: false },
        },
      };
      expect((await viewer().get(`${API}/_me`).expect(200)).body).toEqual(expected);
      const byCookie = await request(app.getHttpServer())
        .get(`${API}/_me`)
        .set('Cookie', 'theme=dark; fila_demo_role=viewer')
        .expect(200);
      expect(byCookie.body).toEqual(expected);
    });
  });

  describe('viewer', () => {
    it('lists and opens records, with read-only $abilities', async () => {
      const list = await viewer().get(ORDERS).expect(200);
      expect(list.body.data).toHaveLength(4);
      for (const row of list.body.data) expect(row.$abilities).toEqual(ORDER_READ_ONLY);
      const one = await viewer().get(`${CUSTOMERS}/1`).expect(200);
      expect(one.body.$abilities).toEqual({
        ...READ_ONLY,
        restore: false,
        forceDelete: false,
        fields: {},
      });
      // Picking a customer in an order form: the parent's viewAny and the target's viewAny.
      await viewer().get(`${ORDERS}/options/customer`).expect(200);
    });

    it('does not reach users (viewAny/view false): 403', async () => {
      expect((await viewer().get(USERS).expect(403)).body).toEqual(FORBIDDEN);
    });

    it.each([
      ['post', CUSTOMERS, { name: 'Eve', email: 'eve@example.com' }],
      ['post', CUSTOMERS, { name: 42 }],
      ['post', PRODUCTS, [1, 2]],
      ['patch', `${PRODUCTS}/1`, { name: 'Renamed' }],
      ['patch', `${PRODUCTS}/1`, { price: 'free', stock: -1 }],
      ['delete', `${ORDERS}/1`, undefined],
      ['post', `${ORDERS}/bulk/delete`, { ids: [1, 3] }],
      ['post', `${ORDERS}/bulk/delete`, { ids: 'all' }],
    ] as const)('%s %s → 403 before the body is validated (%j)', async (method, url, body) => {
      const call = viewer()[method](url);
      const res = await (body === undefined ? call : call.send(body as object)).expect(403);
      expect(res.body).toEqual(FORBIDDEN);
      expect(await prisma.customer.count()).toBe(3);
      expect(await prisma.order.count()).toBe(4);
      expect((await prisma.product.findUniqueOrThrow({ where: { id: 1 } })).name).toBe(
        'Product 01',
      );
    });

    it('an unknown id is 404 before the policy (the policy never reveals a row)', async () => {
      await viewer().patch(`${PRODUCTS}/9999`).send({ name: 'x' }).expect(404);
      await viewer().delete(`${ORDERS}/9999`).expect(404);
      await viewer().patch(`${PRODUCTS}/not-an-id`).send({ name: 'x' }).expect(404);
    });

    it('an unknown role falls back to the demo admin', async () => {
      await request(app.getHttpServer())
        .post(CUSTOMERS)
        .set('x-fila-demo-role', 'root')
        .send({ name: 'Eve', email: 'eve@example.com' })
        .expect(201);
    });
  });

  describe('admin and orders.delete (shipped or delivered → denied)', () => {
    it('lists orders with delete denied on shipped rows', async () => {
      const res = await admin().get(ORDERS).query({ sort: 'createdAt' }).expect(200);
      expect(
        res.body.data.map((o: { id: number; $abilities: unknown }) => [o.id, o.$abilities]),
      ).toEqual([
        [1, ORDER_ALL],
        [2, { ...ORDER_ALL, delete: false }],
        // Cancelled: nothing to deliver (`visible` of markDelivered).
        [3, { ...ALL, actions: { markDelivered: false } }],
        [4, { ...ORDER_ALL, delete: false }],
      ]);
    });

    it('DELETE a shipped or delivered order → 403; a pending one → 200', async () => {
      expect((await admin().delete(`${ORDERS}/2`).expect(403)).body).toEqual(FORBIDDEN);
      await prisma.order.update({ where: { id: 3 }, data: { status: 'delivered' } });
      await admin().delete(`${ORDERS}/3`).expect(403);
      const got = await admin().get(`${ORDERS}/3`).expect(200);
      expect(got.body.$abilities).toEqual({
        ...ALL,
        delete: false,
        actions: { markDelivered: false },
        fields: {},
      });
      await admin().delete(`${ORDERS}/1`).expect(200);
      expect(await prisma.order.count()).toBe(3);
    });

    it('bulk delete is partial: denied rows are neither deleted nor counted', async () => {
      const res = await admin()
        .post(`${ORDERS}/bulk/delete`)
        .send({ ids: [1, 2, 3, 4, 999] })
        .expect(200);
      expect(res.body).toEqual({ count: 2 });
      const left = await prisma.order.findMany({ orderBy: { id: 'asc' }, select: { id: true } });
      expect(left.map((o) => o.id)).toEqual([2, 4]);
    });

    it('a write answers the record with its $abilities, fields included', async () => {
      const res = await admin().patch(`${ORDERS}/1`).send({ status: 'shipped' }).expect(200);
      expect(res.body.status).toBe('shipped');
      expect(res.body.$abilities).toEqual({ ...ORDER_ALL, delete: false, fields: {} });
    });
  });
});
