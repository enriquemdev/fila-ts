/**
 * Independent review of WP2.10 (CSV export, page cap) over HTTP, see docs/reviews/wp2.10.md.
 *
 * - A test with a finding id in its name reproduced that finding as `it.fails(...)`; the fix lane
 *   flipped it to `it(...)` (see "Fixes (wp/2.10)" in the review).
 * - `it(...)` pins behavior the review attacked and found correct.
 *
 * Runs against `TEST_DATABASE_URL` (the `seedFila` fixtures: customers Ada/Cy `@example.com`, Bob
 * `@example.org`; orders 1–4).
 */
import { customers, orders, products } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request, { type Response } from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/fila.config.js';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const API = '/api/admin';

const binary = (
  res: NodeJS.ReadableStream,
  done: (error: Error | null, body: Buffer) => void,
): void => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
  res.on('error', (error: Error) => done(error, Buffer.concat(chunks)));
};
const text = (res: Response) => (res.body as Buffer).toString('utf8');

describe('review WP2.10: export over HTTP (test module)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (user?: string) => ({
    get: (url: string) => {
      const test = request(app.getHttpServer())
        .get(url)
        .buffer(true)
        .parse(binary as never);
      return user ? test.set('x-user', user) : test;
    },
    head: (url: string) => {
      const test = request(app.getHttpServer()).head(url);
      return user ? test.set('x-user', user) : test;
    },
    post: (url: string, body: unknown) => {
      const test = request(app.getHttpServer())
        .post(url)
        .type('json')
        .send(body as object);
      return user ? test.set('x-user', user) : test;
    },
  });

  // `bob` may work with orders but not see customers at all (`viewAny: false`, `GET /customers`
  // → 403). `tenantless` makes the orders scope throw (the list refuses it).
  const customerServer = defineResourceServer<
    typeof customers,
    DemoUser,
    Prisma.CustomerWhereInput
  >(customers, {
    policy: {
      viewAny: (user) => user.id !== 'bob',
      view: (user) => user.id !== 'bob',
      create: () => true,
      update: () => true,
      delete: () => true,
      deleteAny: () => true,
      restore: () => true,
      restoreAny: () => true,
      forceDelete: () => true,
      forceDeleteAny: () => true,
      export: () => true,
    },
    export: { maxRows: 2 },
  });
  const orderServer = defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(
    orders,
    {
      actions: orderActions,
      scope: ({ user }) => {
        if (user.id === 'tenantless') throw new ForbiddenException('No tenant');
        return undefined;
      },
      policy: {
        before: (user, check) => (user.id === 'frozen' && check === 'export' ? false : undefined),
        viewAny: () => true,
        view: () => true,
        export: (user) => user.id !== 'nobody',
        actions: { markDelivered: () => true, exportSummary: () => true, cancel: () => true },
      },
      export: {
        columns: [{ field: 'reference' }, { field: 'customer.email', label: 'Customer email' }],
      },
    },
  );

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          resources: [customerServer, defineResourceServer(products), orderServer],
          metadata: filaMetadata,
          // The module page cap (§20.10): 200 instead of 100.
          maxPerPage: 200,
          inject: [PrismaService],
          useFactory: (prismaService: PrismaService) => ({
            prisma: prismaService,
            getUser: (context) => {
              const header = context
                .switchToHttp()
                .getRequest<{ headers: Record<string, unknown> }>().headers['x-user'];
              return typeof header === 'string' ? { id: header, role: 'admin' as const } : null;
            },
            export: { batchSize: 2 },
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

  // M1: a `relation.field` column reads the target's record schema without the target's policy:
  // `bob` cannot list or open customers (403) but downloads every customer's email with the orders.
  // The list itself only returns the relation's title (`customer.name`) for the same rows.
  it('M1: a relation column does not disclose a target the user may not view', async () => {
    await as('bob').get(`${API}/customers`).expect(403);
    const list = await as('bob').get(`${API}/orders?perPage=10`).expect(200);
    expect(text(list)).not.toContain('ada@example.com');
    const csv = await as('bob').get(`${API}/orders/export/csv`).expect(200);
    expect(text(csv)).not.toContain('ada@example.com');
  });

  it('order 401 → 404 → 403 → 400 → 422 is the same for GET and HEAD', async () => {
    const cases: [string | undefined, string, number][] = [
      [undefined, `${API}/orders/export/csv?page=1`, 401],
      [undefined, `${API}/products/export/csv`, 401],
      ['root', `${API}/products/export/csv?page=1`, 404],
      ['nobody', `${API}/orders/export/csv?page=1`, 403],
      ['frozen', `${API}/orders/export/csv?page=1`, 403],
      ['bob', `${API}/customers/export/csv?page=1`, 403],
      ['root', `${API}/orders/export/csv?page=1`, 400],
      ['root', `${API}/orders/export/csv?sort=notes`, 400],
      ['root', `${API}/customers/export/csv`, 422],
    ];
    for (const [user, url, status] of cases) {
      const get = await as(user).get(url);
      const head = await as(user).head(url);
      expect([url, user, get.status, head.status]).toEqual([url, user, status, status]);
      expect(head.headers['content-disposition']).toBeUndefined();
    }
  });

  it('a scope that throws refuses the export exactly like the list', async () => {
    const list = await as('tenantless').get(`${API}/orders`);
    const csv = await as('tenantless').get(`${API}/orders/export/csv`);
    expect(list.status).toBe(403);
    expect(csv.status).toBe(list.status);
    expect(text(csv)).not.toContain('ORD-001');
  });

  it('policy.before intercepts export (403) and GET /_me reports it', async () => {
    const me = JSON.parse(text(await as('frozen').get(`${API}/_me`).expect(200)));
    expect(me.resources.orders.export).toBe(false);
    expect(me.resources.orders.viewAny).toBe(true);
    // No export declared: no key at all (not `false`).
    expect(me.resources.products).not.toHaveProperty('export');
  });

  it('page cap 200 (module): perPage 200 passes, 201 is 400; bulk ids follow it', async () => {
    await as('root').get(`${API}/products?perPage=200`).expect(200);
    await as('root').get(`${API}/products?perPage=201`).expect(400);
    const ids = (n: number) => Array.from({ length: n }, (_, i) => 900_000 + i);
    const ok = await as('root').post(`${API}/products/bulk/delete`, { ids: ids(200) });
    expect(ok.status).toBe(200);
    const over = await as('root').post(`${API}/products/bulk/delete`, { ids: ids(201) });
    expect(over.status).toBe(422);
  });
});
