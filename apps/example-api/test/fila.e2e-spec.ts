/**
 * FilaModule as wired in AppModule: the generated products and orders endpoints against the
 * lane's test database. Scope, hooks and getUser → 401 are in fila-scope.e2e-spec.ts.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { filtersParam, seedFila } from './fila-fixtures.js';

const PRODUCTS = '/api/admin/products';
const ORDERS = '/api/admin/orders';

interface ProductJson {
  id: number;
  name: string;
  sku: string;
  price: string;
  stock: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}
interface OrderJson {
  id: number;
  reference: string;
  status: string;
  customerId: number;
  total: string;
  notes: string | null;
  customer: { id: number; name: string; email?: string } | null;
}
interface ListJson<T> {
  data: T[];
  total: number;
}

describe('FilaModule: products and orders (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const list = async <T>(base: string, query: Record<string, string | number>) => {
    const res = await http().get(base).query(query).expect(200);
    return res.body as ListJson<T>;
  };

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

  describe('GET /:resource (list)', () => {
    it('paginates with the defaults (perPage 10, name asc) and returns exactly the schema keys', async () => {
      const body = await list<ProductJson>(PRODUCTS, {});
      expect(body.total).toBe(30);
      expect(body.data.map((p) => p.name)).toEqual(
        Array.from({ length: 10 }, (_, i) => `Product ${String(i + 1).padStart(2, '0')}`),
      );
      expect(body.data[0]).toEqual({
        id: 1,
        name: 'Product 01',
        sku: 'SKU-001',
        price: '1.5',
        stock: 1,
        active: true,
        createdAt: '2026-01-01T12:00:00.000Z',
        updatedAt: expect.any(String),
        // Record abilities of the demo admin (docs/protocol.md §12.4); no `fields` in lists.
        $abilities: { view: true, update: true, delete: true, actions: {} },
      });

      const page3 = await list<ProductJson>(PRODUCTS, { page: 3, perPage: 12 });
      expect(page3.total).toBe(30);
      expect(page3.data.map((p) => p.id)).toEqual([25, 26, 27, 28, 29, 30]);
      const beyond = await list<ProductJson>(PRODUCTS, { page: 9, perPage: 10 });
      expect(beyond).toEqual({ data: [], total: 30 });
    });

    it('sorts, searches and filters by the whitelist', async () => {
      const byPrice = await list<ProductJson>(PRODUCTS, { sort: '-price', perPage: 3 });
      expect(byPrice.data.map((p) => p.price)).toEqual(['30.5', '29.5', '28.5']);

      const search = await list<ProductJson>(PRODUCTS, { search: 'sku-02 product' });
      expect(search.total).toBe(10);
      expect(search.data.every((p) => p.sku.startsWith('SKU-02'))).toBe(true);

      const filtered = await list<ProductJson>(PRODUCTS, {
        perPage: 50,
        filters: filtersParam([
          { field: 'active', operator: 'eq', value: true },
          { field: 'sku', operator: 'startswith', value: 'SKU-01' },
        ]),
      });
      expect(filtered.data.map((p) => p.sku)).toEqual([
        'SKU-011',
        'SKU-013',
        'SKU-015',
        'SKU-017',
        'SKU-019',
      ]);

      const outOfStock = await list<ProductJson>(PRODUCTS, {
        filters: filtersParam([{ field: 'stock', operator: 'eq', value: 0 }]),
      });
      expect(outOfStock.total).toBe(6);
    });

    it('getMany: filters id in […]', async () => {
      const body = await list<ProductJson>(PRODUCTS, {
        perPage: 100,
        filters: filtersParam([{ field: 'id', operator: 'in', value: [3, 1, 999] }]),
      });
      expect(body.data.map((p) => p.id).sort()).toEqual([1, 3]);
      expect(body.total).toBe(2);
    });

    it('orders: embeds the customer, searches and sorts through the relation', async () => {
      const body = await list<OrderJson>(ORDERS, { search: 'ada', sort: 'reference' });
      expect(body.total).toBe(2);
      expect(body.data.map((o) => o.reference)).toEqual(['ORD-001', 'ORD-004']);
      expect(body.data[0]).toMatchObject({
        customerId: 1,
        total: '10',
        notes: null,
        customer: { id: 1, name: 'Ada Lovelace' },
      });

      const byCustomer = await list<OrderJson>(ORDERS, { sort: '-customer.name,reference' });
      expect(byCustomer.data.map((o) => o.reference)).toEqual([
        'ORD-003',
        'ORD-002',
        'ORD-001',
        'ORD-004',
      ]);

      const filtered = await list<OrderJson>(ORDERS, {
        filters: filtersParam([
          { field: 'status', operator: 'in', value: ['shipped', 'pending'] },
          { field: 'customerId', operator: 'in', value: [1] },
        ]),
      });
      expect(filtered.data.map((o) => o.reference).sort()).toEqual(['ORD-001', 'ORD-004']);
    });

    it.each([
      [{ sort: 'stockx' }, 'sort'],
      [{ sort: 'active' }, 'sort'],
      [{ perPage: '1000' }, 'perPage'],
      [{ page: '0' }, 'page'],
      [{ foo: '1' }, 'foo'],
      [
        { filters: filtersParam([{ field: 'name', operator: 'eq', value: 'x' }]) },
        'filters.0.field',
      ],
      [
        { filters: filtersParam([{ field: 'stock', operator: 'contains', value: 1 }]) },
        'filters.0.operator',
      ],
      [{ filters: '[' }, 'filters'],
    ])('whitelist violation %j → 400 invalid_query', async (query, key) => {
      const res = await http().get(PRODUCTS).query(query).expect(400);
      expect(res.body).toMatchObject({ statusCode: 400, code: 'invalid_query' });
      expect(res.body.message).toMatch(/^Invalid query: /);
      expect(Object.keys(res.body.errors)).toContain(key);
    });

    it('a repeated parameter → 400', async () => {
      const res = await http().get(`${PRODUCTS}?sort=name&sort=sku`).expect(400);
      expect(res.body.errors).toHaveProperty('sort');
    });
  });

  describe('GET /:resource/:id', () => {
    it('returns the record', async () => {
      const res = await http().get(`${ORDERS}/2`).expect(200);
      expect(res.body).toMatchObject({
        id: 2,
        reference: 'ORD-002',
        customer: { id: 2, name: 'Bob Builder' },
      });
    });

    it.each(['999', 'abc', '1.5', '01', '-1', '99999999999'])('id %s → 404', async (id) => {
      const res = await http().get(`${PRODUCTS}/${id}`).expect(404);
      expect(res.body).toEqual({
        statusCode: 404,
        message: 'Product not found',
        code: 'not_found',
      });
    });
  });

  describe('POST /:resource (create)', () => {
    it('validates, writes and returns the record (201)', async () => {
      const res = await http()
        .post(PRODUCTS)
        .send({ name: '  New thing ', sku: 'new-1', price: '19.99', extra: 'ignored' })
        .expect(201);
      expect(res.body).toEqual({
        id: 31,
        name: 'New thing',
        sku: 'NEW-1',
        price: '19.99',
        stock: 0,
        active: true,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        // A single-record response always carries `fields` (docs/protocol.md §12.4).
        $abilities: { view: true, update: true, delete: true, actions: {}, fields: {} },
      });
      expect(await prisma.product.count()).toBe(31);
    });

    it('creates an order for an existing customer, with the relation embedded', async () => {
      const res = await http()
        .post(ORDERS)
        .send({ reference: 'ord-100', customerId: 3, total: '5.5' })
        .expect(201);
      expect(res.body).toMatchObject({
        reference: 'ORD-100',
        status: 'pending',
        total: '5.5',
        customer: { id: 3, name: 'Cy Twombly' },
      });
    });

    it('invalid body → 422 per field', async () => {
      const res = await http()
        .post(PRODUCTS)
        .send({ name: 'x', price: '1.234', stock: -1 })
        .expect(422);
      expect(res.body).toMatchObject({ statusCode: 422, code: 'validation' });
      expect(Object.keys(res.body.errors).sort()).toEqual(['name', 'price', 'sku', 'stock']);
      expect(res.body.errors.name).toEqual(['Name must have at least 2 characters']);
    });

    it('a body that is not an object → 422 _form; a NUL → 422 at its path', async () => {
      const array = await http().post(PRODUCTS).send([1]).expect(422);
      expect(array.body.errors).toHaveProperty('_form');
      const nul = await http()
        .post(PRODUCTS)
        .send({ name: 'A\u0000B', sku: 'SKU-900', price: '1' })
        .expect(422);
      expect(nul.body.errors).toEqual({ name: ['Must not contain NUL characters (\\u0000)'] });
    });

    it('a duplicate unique value → 422 unique on the field', async () => {
      const res = await http()
        .post(PRODUCTS)
        .send({ name: 'Dup', sku: 'sku-001', price: '1' })
        .expect(422);
      expect(res.body).toEqual({
        statusCode: 422,
        message: expect.any(String),
        code: 'unique',
        errors: { sku: [expect.any(String)] },
      });
    });

    it('a foreign key to a missing record → 422 on that field', async () => {
      const res = await http()
        .post(ORDERS)
        .send({ reference: 'ORD-200', customerId: 999, total: '1' })
        .expect(422);
      expect(res.body).toEqual({
        statusCode: 422,
        message: expect.any(String),
        code: 'validation',
        errors: { customerId: ['The selected customer does not exist'] },
      });
      expect(await prisma.order.count()).toBe(4);
    });

    it('not JSON → 415; malformed JSON → 400, both with the protocol body', async () => {
      const text = await http()
        .post(PRODUCTS)
        .set('content-type', 'text/plain')
        .send('name=x')
        .expect(415);
      expect(text.body).toMatchObject({ statusCode: 415, code: 'unsupported_media_type' });
      const malformed = await http()
        .post(PRODUCTS)
        .set('content-type', 'application/json')
        .send('{"name":')
        .expect(400);
      // A fixed message: not the text of `JSON.parse` (Gate F1 N5).
      expect(malformed.body).toEqual({
        statusCode: 400,
        message: 'Malformed JSON body',
        code: 'bad_request',
      });
    });
  });

  describe('PATCH /:resource/:id (update)', () => {
    it('updates only the sent keys', async () => {
      const res = await http().patch(`${PRODUCTS}/2`).send({ stock: 7 }).expect(200);
      expect(res.body).toMatchObject({ id: 2, name: 'Product 02', stock: 7, active: false });
      const empty = await http().patch(`${PRODUCTS}/2`).send({}).expect(200);
      expect(empty.body).toMatchObject({ stock: 7, active: false });
    });

    it('404 for a missing record, 422 for invalid data, unique and foreign keys', async () => {
      await http().patch(`${PRODUCTS}/999`).send({ stock: 1 }).expect(404);
      const invalid = await http().patch(`${PRODUCTS}/2`).send({ stock: 'x' }).expect(422);
      expect(Object.keys(invalid.body.errors)).toEqual(['stock']);
      const unique = await http().patch(`${PRODUCTS}/2`).send({ sku: 'SKU-001' }).expect(422);
      expect(unique.body).toMatchObject({ code: 'unique', errors: { sku: [expect.any(String)] } });
      const fk = await http().patch(`${ORDERS}/1`).send({ customerId: 42 }).expect(422);
      expect(fk.body.errors).toEqual({ customerId: ['The selected customer does not exist'] });
      const moved = await http().patch(`${ORDERS}/1`).send({ customerId: 2 }).expect(200);
      expect(moved.body.customer).toEqual({ id: 2, name: 'Bob Builder' });
    });
  });

  describe('DELETE /:resource/:id', () => {
    it('deletes and returns the deleted record', async () => {
      const res = await http().delete(`${PRODUCTS}/2`).expect(200);
      expect(res.body).toMatchObject({ id: 2, sku: 'SKU-002' });
      await http().get(`${PRODUCTS}/2`).expect(404);
      await http().delete(`${PRODUCTS}/2`).expect(404);
    });

    it('a record in use (P2003) → 409 conflict, nothing deleted', async () => {
      const res = await http().delete(`${PRODUCTS}/1`).expect(409);
      expect(res.body).toEqual({ statusCode: 409, message: expect.any(String), code: 'conflict' });
      expect(JSON.stringify(res.body)).not.toMatch(/prisma|constraint|OrderItem/i);
      expect(await prisma.product.count()).toBe(30);
    });

    it('cascades as the schema says (order → items)', async () => {
      await http().delete(`${ORDERS}/1`).expect(200);
      expect(await prisma.orderItem.count()).toBe(0);
    });
  });

  describe('POST /:resource/bulk/delete', () => {
    it('deletes the existing ids and counts them (200)', async () => {
      const res = await http()
        .post(`${PRODUCTS}/bulk/delete`)
        .send({ ids: [2, 3, 3, 999] })
        .expect(200);
      expect(res.body).toEqual({ count: 2 });
      expect(await prisma.product.count()).toBe(28);
    });

    it('all or nothing: one record in use → 409 and nothing deleted', async () => {
      await http()
        .post(`${PRODUCTS}/bulk/delete`)
        .send({ ids: [1, 2] })
        .expect(409);
      expect(await prisma.product.count()).toBe(30);
    });

    it.each([{}, { ids: [] }, { ids: ['1'] }, { ids: [1], extra: true }, { ids: [1.5] }])(
      'invalid body %j → 422',
      async (body) => {
        const res = await http().post(`${PRODUCTS}/bulk/delete`).send(body).expect(422);
        expect(res.body).toMatchObject({ statusCode: 422, code: 'validation' });
      },
    );
  });

  describe('GET /:resource/options/:relation', () => {
    const options = (query = '') => http().get(`${ORDERS}/options/customer${query}`);

    it('lists the target records by title, then id', async () => {
      const res = await options().expect(200);
      expect(res.body).toEqual({
        data: [
          { value: 1, label: 'Ada Lovelace' },
          { value: 2, label: 'Bob Builder' },
          { value: 3, label: 'Cy Twombly' },
        ],
      });
    });

    it('?search= matches the searchable fields of the relation', async () => {
      expect((await options('?search=ADA').expect(200)).body.data).toEqual([
        { value: 1, label: 'Ada Lovelace' },
      ]);
      expect((await options('?search=example.org').expect(200)).body.data).toEqual([
        { value: 2, label: 'Bob Builder' },
      ]);
      expect((await options('?search=nobody').expect(200)).body.data).toEqual([]);
    });

    it('?ids= resolves the labels of current values', async () => {
      const res = await options('?ids=3&ids=1&ids=3&ids=999').expect(200);
      expect(res.body.data).toEqual([
        { value: 1, label: 'Ada Lovelace' },
        { value: 3, label: 'Cy Twombly' },
      ]);
    });

    it.each([
      ['?ids=abc', 'ids.0'],
      ['?ids=1,2', 'ids.0'],
      ['?ids=1&ids=01', 'ids.1'],
      ['?ids=1&search=ada', 'ids'],
      ['?search=a&search=b', 'search'],
      ['?foo=1', 'foo'],
    ])('%s → 400', async (query, key) => {
      const res = await options(query).expect(400);
      expect(res.body).toMatchObject({ statusCode: 400 });
      expect(Object.keys(res.body.errors)).toContain(key);
    });

    it('an unknown relation → 404', async () => {
      const res = await http().get(`${ORDERS}/options/nope`).expect(404);
      expect(res.body).toMatchObject({ statusCode: 404, code: 'not_found' });
      await http().get(`${PRODUCTS}/options/customer`).expect(404);
    });
  });

  describe('routing and coexistence', () => {
    it('an unknown route under the admin prefix → 404 with the protocol body', async () => {
      const res = await http().get('/api/admin/nope').expect(404);
      expect(res.body).toEqual({
        statusCode: 404,
        message: 'Cannot GET /api/admin/nope',
        code: 'not_found',
      });
    });

    it('other routes keep Nest default handling', async () => {
      const res = await http().get('/api/nope').expect(404);
      expect(res.body).toEqual({
        statusCode: 404,
        message: 'Cannot GET /api/nope',
        error: 'Not Found',
      });
    });

    it('customers is served by its generated controller', async () => {
      const res = await http().get('/api/admin/customers/999').expect(404);
      expect(res.body).toMatchObject({ statusCode: 404, code: 'not_found' });
      // customers declares no relations: options/:relation is an unknown relation → 404.
      await http().get('/api/admin/customers/options/customer').expect(404);
    });

    it('health reports the fila path', async () => {
      const res = await http().get('/api/health').expect(200);
      expect(res.body.fila).toEqual({ version: expect.any(String), path: 'admin' });
    });
  });
});
