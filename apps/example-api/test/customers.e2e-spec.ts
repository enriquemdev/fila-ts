import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import type { ErrorBody } from '../src/common/errors.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const BASE = '/api/admin/customers';

interface CustomerJson {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  createdAt: string;
  updatedAt: string;
}
interface ListJson {
  data: CustomerJson[];
  total: number;
}

/** 30 deterministic customers: "Customer 01" … "Customer 30", one per day from 2026-01-01. */
const FIXTURES = Array.from({ length: 30 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    name: i % 10 === 0 ? `Zed Special ${n}` : `Customer ${n}`,
    email: `customer${n}@${i % 2 === 0 ? 'example.com' : 'example.org'}`,
    phone: i % 3 === 0 ? null : `+1555000${n}`,
    createdAt: new Date(Date.UTC(2026, 0, i + 1, 12)),
  };
});

describe('admin customers (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const list = async (query: Record<string, string | number>): Promise<{ body: ListJson }> => {
    const res = await http().get(BASE).query(query).expect(200);
    return { body: res.body as ListJson };
  };
  const filtersParam = (filters: unknown) => JSON.stringify(filters);

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    expect(process.env.DATABASE_URL).toMatch(/\/fila_test(_[a-z0-9]+)?(\?|$)/);
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "OrderItem", "Order", "Customer" RESTART IDENTITY CASCADE',
    );
    await prisma.customer.createMany({ data: FIXTURES });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('GET / (list)', () => {
    it('paginates with defaults (perPage 25, newest first)', async () => {
      const { body } = await list({});
      expect(body.total).toBe(30);
      expect(body.data).toHaveLength(25);
      expect(body.data[0]?.name).toBe('Customer 30');
      expect(Object.keys(body.data[0] ?? {}).sort()).toEqual(
        ['createdAt', 'email', 'id', 'name', 'phone', 'updatedAt'].sort(),
      );

      const page2 = await list({ page: 2, perPage: 25 });
      expect(page2.body.data.map((c) => c.name)).toEqual([
        'Customer 05',
        'Customer 04',
        'Customer 03',
        'Customer 02',
        'Zed Special 01',
      ]);
    });

    it('sorts by several fields', async () => {
      const { body } = await list({ sort: '-name,createdAt', perPage: 3 });
      expect(body.data.map((c) => c.name)).toEqual([
        'Zed Special 21',
        'Zed Special 11',
        'Zed Special 01',
      ]);
      const asc = await list({ sort: 'email', perPage: 2 });
      expect(asc.body.data.map((c) => c.email)).toEqual([
        'customer01@example.com',
        'customer02@example.org',
      ]);
    });

    it('searches name, email and phone (case-insensitive)', async () => {
      expect((await list({ search: 'zed SPECIAL' })).body.total).toBe(3);
      expect((await list({ search: 'EXAMPLE.ORG' })).body.total).toBe(15);
      expect((await list({ search: '+155500012' })).body.data.map((c) => c.name)).toEqual([
        'Customer 12',
      ]);
      expect((await list({ search: 'nobody' })).body).toEqual({ data: [], total: 0 });
    });

    it('filters with operators, and/or and date coercion', async () => {
      const total = async (filters: unknown) =>
        (await list({ filters: filtersParam(filters) })).body.total;

      expect(await total([{ field: 'email', operator: 'contains', value: '.ORG' }])).toBe(15);
      expect(await total([{ field: 'name', operator: 'startswith', value: 'zed' }])).toBe(3);
      expect(await total([{ field: 'email', operator: 'endswith', value: '.com' }])).toBe(15);
      expect(await total([{ field: 'name', operator: 'eq', value: 'customer 02' }])).toBe(1);
      expect(await total([{ field: 'name', operator: 'ne', value: 'customer 02' }])).toBe(29);
      expect(
        await total([{ field: 'name', operator: 'in', value: ['Customer 02', 'customer 03'] }]),
      ).toBe(2);
      expect(await total([{ field: 'name', operator: 'nin', value: ['Customer 02'] }])).toBe(29);
      expect(await total([{ field: 'phone', operator: 'null', value: true }])).toBe(10);
      expect(await total([{ field: 'phone', operator: 'nnull', value: true }])).toBe(20);
      // Date-only values cover the whole (UTC) day.
      expect(await total([{ field: 'createdAt', operator: 'eq', value: '2026-01-05' }])).toBe(1);
      expect(await total([{ field: 'createdAt', operator: 'gte', value: '2026-01-21' }])).toBe(10);
      expect(await total([{ field: 'createdAt', operator: 'lte', value: '2026-01-10' }])).toBe(10);
      expect(
        await total([
          { field: 'createdAt', operator: 'between', value: ['2026-01-10', '2026-01-19'] },
        ]),
      ).toBe(10);
      expect(
        await total([
          { field: 'createdAt', operator: 'gte', value: '2026-01-10T13:00:00.000Z' },
          { field: 'createdAt', operator: 'lte', value: '2026-01-12T12:00:00.000Z' },
        ]),
      ).toBe(2);
      // (.org AND phone IS NULL) OR name starts with "zed"
      expect(
        await total([
          {
            operator: 'or',
            value: [
              {
                operator: 'and',
                value: [
                  { field: 'email', operator: 'endswith', value: '.org' },
                  { field: 'phone', operator: 'null', value: true },
                ],
              },
              { field: 'name', operator: 'startswith', value: 'zed' },
            ],
          },
        ]),
      ).toBe(8);
    });

    it('combines search, filters, sort and pagination', async () => {
      const { body } = await list({
        search: 'customer',
        filters: filtersParam([{ field: 'email', operator: 'contains', value: 'example.com' }]),
        sort: 'name',
        page: 2,
        perPage: 5,
      });
      expect(body.total).toBe(15); // every email contains "customer"
      expect(body.data.map((c) => c.name)).toEqual([
        'Customer 15',
        'Customer 17',
        'Customer 19',
        'Customer 23',
        'Customer 25',
      ]);
    });
  });

  describe('GET / whitelist → 400', () => {
    it.each<[Record<string, string>, string]>([
      [
        { filters: JSON.stringify([{ field: 'id', operator: 'eq', value: 1 }]) },
        'Filtering by "id" is not allowed. Filterable fields: name, email, phone, createdAt',
      ],
      [
        { filters: JSON.stringify([{ field: 'orders', operator: 'eq', value: 1 }]) },
        'Filtering by "orders" is not allowed',
      ],
      [
        { filters: JSON.stringify([{ field: 'name', operator: 'gte', value: 'a' }]) },
        'Operator "gte" is not supported for "name" (string)',
      ],
      [
        { filters: JSON.stringify([{ field: 'email', operator: 'ncontains', value: 'a' }]) },
        'Operator "ncontains" is not supported for "email"',
      ],
      [
        { filters: JSON.stringify([{ field: 'createdAt', operator: 'gte', value: 'yesterday' }]) },
        'expects an ISO date',
      ],
      [{ filters: 'not-json' }, 'Invalid filters: not valid JSON'],
      [{ sort: 'phone' }, 'Sorting by "phone" is not allowed'],
      [{ sort: '-updatedAt' }, 'Sorting by "updatedAt" is not allowed'],
      [{ perPage: '101' }, 'Invalid query parameters'],
      [{ page: '0' }, 'Invalid query parameters'],
      [{ where: '{}' }, 'Invalid query parameters'],
    ])('%o', async (query, message) => {
      const res = await http().get(BASE).query(query).expect(400);
      const body = res.body as ErrorBody;
      expect(body.statusCode).toBe(400);
      expect(body.message).toContain(message);
    });

    it('reports query issues per parameter', async () => {
      const res = await http().get(BASE).query({ perPage: 500 }).expect(400);
      expect(res.body).toEqual({
        statusCode: 400,
        message: 'Invalid query parameters',
        errors: { perPage: ['Too big: expected number to be <=100'] },
      });
    });
  });

  describe('GET /:id', () => {
    it('returns the record', async () => {
      const res = await http().get(`${BASE}/2`).expect(200);
      expect(res.body).toMatchObject({ id: 2, name: 'Customer 02', phone: '+155500002' });
    });

    it('404 when missing, 400 when the id is not a positive integer', async () => {
      expect((await http().get(`${BASE}/999`).expect(404)).body).toEqual({
        statusCode: 404,
        message: 'Customer 999 not found',
      });
      const res = await http().get(`${BASE}/abc`).expect(400);
      expect((res.body as ErrorBody).errors).toHaveProperty('id');
    });
  });

  describe('POST /', () => {
    it('201 with the created record (normalised)', async () => {
      const res = await http()
        .post(BASE)
        .send({ name: '  New Person ', email: ' New@Example.COM ', phone: '', id: 999 })
        .expect(201);
      const body = res.body as CustomerJson;
      expect(body).toMatchObject({ name: 'New Person', email: 'new@example.com', phone: null });
      expect(body.id).not.toBe(999); // unknown keys are stripped
      expect((await list({ search: 'new person' })).body.total).toBe(1);
    });

    it('422 with field errors when invalid', async () => {
      const res = await http()
        .post(BASE)
        .send({ name: 'A', email: 'not-an-email', phone: 'abc' })
        .expect(422);
      expect(res.body).toEqual({
        statusCode: 422,
        message: 'Validation failed',
        errors: {
          name: ['Name must have at least 2 characters'],
          email: ['Invalid email address'],
          phone: ['Invalid phone number'],
        },
      });
      expect((await http().post(BASE).send({}).expect(422)).body.errors).toEqual({
        name: ['Name is required'],
        email: ['Email is required'],
      });
    });

    it('422 on errors.email when the email is taken (P2002), regardless of case', async () => {
      const res = await http()
        .post(BASE)
        .send({ name: 'Dup', email: 'CUSTOMER01@example.com' })
        .expect(422);
      expect(res.body).toEqual({
        statusCode: 422,
        message: 'Validation failed',
        errors: { email: ['Has already been taken'] },
      });
    });

    it('400 on malformed JSON', async () => {
      await http().post(BASE).set('content-type', 'application/json').send('{').expect(400);
    });
  });

  describe('PATCH /:id', () => {
    it('updates only the given fields', async () => {
      const res = await http().patch(`${BASE}/2`).send({ name: 'Renamed' }).expect(200);
      expect(res.body).toMatchObject({
        id: 2,
        name: 'Renamed',
        email: 'customer02@example.org',
        phone: '+155500002',
      });
      const cleared = await http().patch(`${BASE}/2`).send({ phone: '' }).expect(200);
      expect((cleared.body as CustomerJson).phone).toBeNull();
    });

    it('422 on invalid data and on a duplicate email; 404 when missing', async () => {
      expect(
        (await http().patch(`${BASE}/2`).send({ email: 'nope' }).expect(422)).body.errors,
      ).toEqual({ email: ['Invalid email address'] });
      expect(
        (await http().patch(`${BASE}/2`).send({ email: 'customer03@example.com' }).expect(422)).body
          .errors,
      ).toEqual({ email: ['Has already been taken'] });
      expect((await http().patch(`${BASE}/999`).send({ name: 'Ghost' }).expect(404)).body).toEqual({
        statusCode: 404,
        message: 'Customer not found',
      });
    });
  });

  describe('DELETE /:id', () => {
    it('200 with the deleted record, then 404', async () => {
      const res = await http().delete(`${BASE}/3`).expect(200);
      expect(res.body).toMatchObject({ id: 3, name: 'Customer 03' });
      await http().get(`${BASE}/3`).expect(404);
      await http().delete(`${BASE}/3`).expect(404);
    });

    it('409 when the customer has orders (P2003), without Prisma details', async () => {
      await prisma.order.create({ data: { reference: 'ORD-1', customerId: 4, total: '10.00' } });
      const res = await http().delete(`${BASE}/4`).expect(409);
      expect(res.body).toEqual({
        statusCode: 409,
        message:
          'The record is referenced by other records (e.g. orders) and cannot be deleted or changed',
      });
    });
  });

  describe('POST /bulk/delete', () => {
    it('deletes the given ids and returns the count', async () => {
      const res = await http()
        .post(`${BASE}/bulk/delete`)
        .send({ ids: [5, 6, 7, 999] })
        .expect(200);
      expect(res.body).toEqual({ count: 3 });
      expect((await list({})).body.total).toBe(27);
    });

    it('422 on an invalid payload', async () => {
      expect(
        (await http().post(`${BASE}/bulk/delete`).send({ ids: [] }).expect(422)).body.errors,
      ).toEqual({ ids: ['Too small: expected array to have >=1 items'] });
      expect(
        (
          await http()
            .post(`${BASE}/bulk/delete`)
            .send({ ids: ['x'] })
            .expect(422)
        ).body.errors,
      ).toHaveProperty(['ids.0']);
    });

    it('409 and nothing deleted when one of them has orders', async () => {
      await prisma.order.create({ data: { reference: 'ORD-2', customerId: 8, total: '10.00' } });
      await http()
        .post(`${BASE}/bulk/delete`)
        .send({ ids: [8, 9] })
        .expect(409);
      expect((await list({})).body.total).toBe(30);
    });
  });
});
