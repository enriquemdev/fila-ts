/**
 * CSV export over HTTP (WP2.10, docs/protocol.md §20).
 *
 * 1. The example app (AppModule): orders and customers export for admins, the `viewer` gets 403
 *    and no `export` in `GET /_me`; products have no export (404).
 * 2. A test module of its own: a scoped user (`alice`), a column only `root` may read, a small row
 *    cap on customers, and the audit hook.
 */
import { contentDisposition, EXPORT_LIMIT_HEADER, EXPORT_ROWS_HEADER } from '@fila-ts/core';
import { customers, orders, products } from '@fila-ts/example-resources';
import { defineResourceServer, type FilaExportEvent, FilaModule } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request, { type Response } from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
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
const BOM = '\uFEFF';

/** The raw bytes of a response (supertest would decode text and could hide the BOM). */
function bytes(res: Response): Buffer {
  return res.body as Buffer;
}

const binary = (
  res: NodeJS.ReadableStream,
  done: (error: Error | null, body: Buffer) => void,
): void => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
  res.on('error', (error: Error) => done(error, Buffer.concat(chunks)));
};

/** Minimal RFC 4180 reader for the assertions (quotes, doubled quotes, CRLF). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) throw new Error('The file does not end with CRLF');
  return rows;
}

const csvRows = (res: Response) =>
  parseCsv(
    bytes(res)
      .toString('utf8')
      .replace(/^\uFEFF/, ''),
  );

describe('CSV export · example app (AppModule)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (role: 'admin' | 'viewer') => ({
    get: (url: string) =>
      request(app.getHttpServer())
        .get(url)
        .set('x-fila-demo-role', role)
        .buffer(true)
        .parse(binary as never),
    head: (url: string) => request(app.getHttpServer()).head(url).set('x-fila-demo-role', role),
  });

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

  it('streams the orders with the declared columns, labels, BOM, CRLF and file headers', async () => {
    const res = await as('admin').get(`${ORDERS}/export/csv?sort=reference`).expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers[EXPORT_ROWS_HEADER]).toBe('4');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="orders-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.csv"; filename\*=UTF-8''orders-/,
    );
    expect(res.headers['transfer-encoding']).toBe('chunked');
    const text = bytes(res).toString('utf8');
    expect(text.startsWith(BOM)).toBe(true);
    expect(text.endsWith('\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(csvRows(res)).toEqual([
      ['Reference', 'Customer', 'Customer email', 'Status', 'Total (EUR)', 'Created'],
      [
        'ORD-001',
        'Ada Lovelace',
        'ada@example.com',
        'Pending',
        '10.00',
        '2026-02-01T00:00:00.000Z',
      ],
      ['ORD-002', 'Bob Builder', 'bob@example.org', 'Shipped', '20.00', '2026-02-02T00:00:00.000Z'],
      ['ORD-003', 'Cy Twombly', 'cy@example.com', 'Cancelled', '30.00', '2026-02-03T00:00:00.000Z'],
      [
        'ORD-004',
        'Ada Lovelace',
        'ada@example.com',
        'Shipped',
        '40.00',
        '2026-02-04T00:00:00.000Z',
      ],
    ]);
  });

  it('exports exactly the rows and order of the list for the same query string', async () => {
    const cases = [
      `sort=-total`,
      `search=ada`,
      `sort=customer.name,-reference&filters=${encodeURIComponent(filtersParam([{ field: 'status', operator: 'in', value: ['shipped', 'pending'] }]))}`,
      `filters=${encodeURIComponent(
        filtersParam([
          {
            operator: 'or',
            value: [
              { field: 'status', operator: 'eq', value: 'cancelled' },
              { field: 'customerId', operator: 'eq', value: 2 },
            ],
          },
        ]),
      )}`,
      `filters=${encodeURIComponent(filtersParam([{ field: 'createdAt', operator: 'between', value: ['2026-02-02', '2026-02-03'] }]))}`,
      '',
    ];
    for (const query of cases) {
      const list = await request(app.getHttpServer()).get(`${ORDERS}?perPage=100&${query}`);
      expect(list.status, `${query}: ${JSON.stringify(list.body)}`).toBe(200);
      const csv = await as('admin').get(`${ORDERS}/export/csv?${query}`).expect(200);
      expect(
        csvRows(csv)
          .slice(1)
          .map((row) => row[0]),
        query,
      ).toEqual(list.body.data.map((order: { reference: string }) => order.reference));
    }
  });

  it('customers export the table columns; trashed follows the list', async () => {
    await prisma.customer.update({ where: { id: 2 }, data: { deletedAt: new Date() } });
    const active = await as('admin').get(`${CUSTOMERS}/export/csv?sort=name`).expect(200);
    expect(csvRows(active).map((row) => row.slice(0, 3))).toEqual([
      ['Name', 'Email', 'Phone'],
      ['Ada Lovelace', 'ada@example.com', ''],
      ['Cy Twombly', 'cy@example.com', ''],
    ]);
    const only = await as('admin').get(`${CUSTOMERS}/export/csv?trashed=only`).expect(200);
    expect(
      csvRows(only)
        .slice(1)
        .map((row) => row[0]),
    ).toEqual(['Bob Builder']);
  });

  it('neutralizes formulas and quotes RFC 4180 specials in data', async () => {
    await prisma.customer.update({
      where: { id: 1 },
      data: { name: '=HYPERLINK("http://evil.test","x")', phone: '+34 600, "home"\nline' },
    });
    const res = await as('admin').get(`${CUSTOMERS}/export/csv?sort=email`).expect(200);
    const text = bytes(res).toString('utf8');
    expect(text).toContain(
      `"'=HYPERLINK(""http://evil.test"",""x"")",ada@example.com,"'+34 600, ""home""\nline"`,
    );
    expect(csvRows(res)[1]?.slice(0, 3)).toEqual([
      `'=HYPERLINK("http://evil.test","x")`,
      'ada@example.com',
      `'+34 600, "home"\nline`,
    ]);
  });

  it('the viewer may list but not export: 403, and no export in GET /_me', async () => {
    await as('viewer').get(ORDERS).expect(200);
    const denied = await as('viewer').get(`${ORDERS}/export/csv`).expect(403);
    expect(JSON.parse(bytes(denied).toString())).toMatchObject({
      statusCode: 403,
      code: 'forbidden',
      message: 'You are not allowed to export orders',
    });
    await as('viewer').head(`${CUSTOMERS}/export/csv`).expect(403);
    const viewerMe = await as('viewer').get('/api/admin/_me').expect(200);
    const me = JSON.parse(bytes(viewerMe).toString());
    expect(me.resources.orders.export).toBe(false);
    expect(me.resources.customers.export).toBe(false);
    const adminMe = JSON.parse(
      bytes(await as('admin').get('/api/admin/_me').expect(200)).toString(),
    );
    expect(adminMe.resources.orders.export).toBe(true);
    expect(adminMe.resources.customers.export).toBe(true);
    expect(adminMe.resources.products).not.toHaveProperty('export');
  });

  it('a resource without export is 404; 403 comes before a bad query (401 → 404 → 403 → 400)', async () => {
    const missing = await as('admin').get(`${PRODUCTS}/export/csv`).expect(404);
    expect(JSON.parse(bytes(missing).toString()).code).toBe('not_found');
    await as('viewer').get(`${ORDERS}/export/csv?nope=1`).expect(403);
    // Not shadowed by `:id`, and `GET /:id` still works next to it.
    await as('admin').get(`${ORDERS}/1`).expect(200);
  });

  it('rejects pagination, unknown and non-whitelisted parameters like the list (400)', async () => {
    for (const query of [
      'page=1',
      'perPage=10',
      'nope=1',
      'sort=notes',
      'sort=a&sort=b',
      `filters=${encodeURIComponent(filtersParam([{ field: 'notes', operator: 'eq', value: 'x' }]))}`,
      'trashed=only',
    ]) {
      const res = await as('admin').get(`${ORDERS}/export/csv?${query}`).expect(400);
      expect(JSON.parse(bytes(res).toString()).code, query).toBe('invalid_query');
    }
  });

  it('HEAD runs the same checks and answers the headers without a body', async () => {
    const res = await as('admin').head(`${ORDERS}/export/csv?search=ada`).expect(200);
    expect(res.headers[EXPORT_ROWS_HEADER]).toBe('2');
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="orders-/);
    expect(res.text ?? '').toBe('');
    await as('admin').head(`${ORDERS}/export/csv?page=1`).expect(400);
  });

  it('exposes the export headers to the browser (CORS)', async () => {
    const res = await request(app.getHttpServer())
      .get(`${ORDERS}/export/csv`)
      .set('origin', process.env.WEB_ORIGIN ?? 'http://localhost:3000')
      .expect(200);
    expect(res.headers['access-control-expose-headers']).toBe(
      'Content-Disposition,X-Fila-Export-Rows,X-Fila-Export-Limit',
    );
  });
});

describe('CSV export · scope, column rules, row cap and audit (test module)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const events: FilaExportEvent<DemoUser>[] = [];
  let auditFails = false;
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
  });

  const customerServer = defineResourceServer<
    typeof customers,
    DemoUser,
    Prisma.CustomerWhereInput
  >(customers, {
    scope: ({ user, operation }) =>
      // A scope that only restricts `list`: the export must get the same rows (operation 'list').
      user.id === 'alice' && operation === 'list'
        ? { email: { endsWith: '@example.com' } }
        : undefined,
    export: { maxRows: 2, bom: false, filename: 'clientes año' },
  });
  const orderServer = defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(
    orders,
    {
      actions: orderActions,
      scope: ({ user }) =>
        user.id === 'alice' ? { customer: { email: { endsWith: '@example.com' } } } : undefined,
      policy: {
        viewAny: () => true,
        view: () => true,
        export: (user) => user.id !== 'nobody',
        actions: { markDelivered: () => true, exportSummary: () => true, cancel: () => true },
      },
      export: {
        columns: [
          { field: 'reference' },
          { field: 'total', decimals: 1 },
          { field: 'notes', visible: (user) => user.id === 'root' },
          {
            field: 'customer.name',
            format: (value, record) => `${String(value)} (${record.reference})`,
          },
        ],
        booleans: ['Sí', 'No'],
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
          inject: [PrismaService],
          useFactory: (prismaService: PrismaService) => ({
            prisma: prismaService,
            getUser: (context) => {
              const header = context
                .switchToHttp()
                .getRequest<{ headers: Record<string, unknown> }>().headers['x-user'];
              return typeof header === 'string' ? { id: header, role: 'admin' as const } : null;
            },
            export: {
              batchSize: 2,
              onExport: (event) => {
                events.push(event);
                if (auditFails && event.outcome === 'completed') throw new Error('audit down');
              },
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
    events.length = 0;
    auditFails = false;
  });
  afterAll(async () => {
    await app?.close();
  });

  it('401 without a user, before anything else', async () => {
    const res = await as().get(`${ORDERS}/export/csv?page=1`).expect(401);
    expect(JSON.parse(bytes(res).toString()).code).toBe('unauthorized');
    await as().get(`${PRODUCTS}/export/csv`).expect(401);
    expect(events).toEqual([]);
  });

  it('a scoped user only exports the rows of the scope, in keyset batches', async () => {
    const res = await as('alice').get(`${ORDERS}/export/csv?sort=reference`).expect(200);
    expect(csvRows(res)).toEqual([
      ['Reference', 'Total (EUR)', 'Customer'],
      ['ORD-001', '10.0', 'Ada Lovelace (ORD-001)'],
      ['ORD-003', '30.0', 'Cy Twombly (ORD-003)'],
      ['ORD-004', '40.0', 'Ada Lovelace (ORD-004)'],
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      resource: 'orders',
      rows: 3,
      outcome: 'completed',
      columns: ['reference', 'total', 'customer.name'],
      user: { id: 'alice' },
      query: { sort: [{ field: 'reference', order: 'asc' }], filters: [] },
    });
  });

  it('columns a user may not read are absent from the header and the rows', async () => {
    await prisma.order.update({ where: { id: 1 }, data: { notes: 'secret note' } });
    const root = await as('root').get(`${ORDERS}/export/csv?sort=reference`).expect(200);
    expect(csvRows(root)[0]).toEqual(['Reference', 'Total (EUR)', 'Notes', 'Customer']);
    expect(bytes(root).toString()).toContain('secret note');
    const alice = await as('alice').get(`${ORDERS}/export/csv?sort=reference`).expect(200);
    expect(bytes(alice).toString()).not.toContain('secret note');
    expect(bytes(alice).toString()).not.toContain('Notes');
  });

  it('the policy export rule is enforced (403) and reported in GET /_me', async () => {
    await as('nobody').get(`${ORDERS}/export/csv`).expect(403);
    const me = JSON.parse(bytes(await as('nobody').get('/api/admin/_me').expect(200)).toString());
    expect(me.resources.orders.export).toBe(false);
    // No policy on customers: allowed, like every built-in.
    expect(me.resources.customers.export).toBe(true);
    expect(events).toEqual([]);
  });

  it('refuses up front above the row cap (422 export_too_large) and audits it', async () => {
    const res = await as('root').get(`${CUSTOMERS}/export/csv`).expect(422);
    expect(JSON.parse(bytes(res).toString())).toEqual({
      statusCode: 422,
      code: 'export_too_large',
      message: 'This export has 3 rows; the limit is 2. Narrow it down with filters or search.',
    });
    expect(res.headers[EXPORT_ROWS_HEADER]).toBe('3');
    expect(res.headers[EXPORT_LIMIT_HEADER]).toBe('2');
    expect(events.map((event) => [event.outcome, event.rows])).toEqual([['too_large', 3]]);
    const head = await as('root').head(`${CUSTOMERS}/export/csv`).expect(422);
    expect(head.headers[EXPORT_LIMIT_HEADER]).toBe('2');
    expect(events).toHaveLength(1);
    // Narrowed (or scoped to two rows), it passes.
    const narrowed = await as('root').get(`${CUSTOMERS}/export/csv?search=example.com`).expect(200);
    expect(csvRows(narrowed)).toHaveLength(3);
    const scoped = await as('alice').get(`${CUSTOMERS}/export/csv`).expect(200);
    expect(csvRows(scoped)).toHaveLength(3);
  });

  it('uses the resource options: no BOM, an RFC 5987 file name', async () => {
    const res = await as('alice').get(`${CUSTOMERS}/export/csv`).expect(200);
    expect(bytes(res)[0]).toBe('N'.charCodeAt(0));
    const header = res.headers['content-disposition'] as string;
    expect(header).toMatch(/^attachment; filename="clientes_a_o-\d{4}-/);
    expect(header).toContain(`filename*=UTF-8''clientes%20a%C3%B1o-`);
    expect(contentDisposition('x')).toBe(`attachment; filename="x"; filename*=UTF-8''x`);
  });

  it('an audit that fails on completion aborts the response instead of a clean file', async () => {
    auditFails = true;
    const error = await as('root')
      .get(`${ORDERS}/export/csv`)
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect(error).toBeInstanceOf(Error);
    expect(events.map((event) => event.outcome)).toEqual(['completed', 'failed']);
  });
});

describe('CSV export · column access, navigation errors, bulk cap (review WP2.10)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const get = (url: string, user?: string, headers: Record<string, string> = {}) => {
    const test = request(app.getHttpServer())
      .get(url)
      .buffer(true)
      .parse(binary as never)
      .set(headers);
    return user ? test.set('x-user', user) : test;
  };

  // `bob` may not list customers; the other users may.
  const customerServer = defineResourceServer<
    typeof customers,
    DemoUser,
    Prisma.CustomerWhereInput
  >(customers, {
    policy: {
      viewAny: (user) => user.id !== 'bob',
      view: () => true,
      export: () => true,
    },
    export: { maxRows: 2 },
  });
  const orderServer = defineResourceServer<typeof orders, DemoUser, Prisma.OrderWhereInput>(
    orders,
    {
      actions: orderActions,
      export: {
        columns: [
          { field: 'reference' },
          // Listed by the orders list (the relation's title): no extra check.
          { field: 'customer.name', label: 'Customer' },
          // Not in the list: needs `viewAny` on customers (M1).
          { field: 'customer.email', label: 'Customer email' },
          // `visible` includes a column only for `true` (N1).
          { field: 'status', visible: () => undefined as unknown as boolean },
          { field: 'notes', visible: () => 'yes' as unknown as boolean },
        ],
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
          inject: [PrismaService],
          useFactory: (prismaService: PrismaService) => ({
            prisma: prismaService,
            getUser: (context) => {
              const header = context
                .switchToHttp()
                .getRequest<{ headers: Record<string, unknown> }>().headers['x-user'];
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

  it('a relation attribute the list does not show needs viewAny on the target (M1)', async () => {
    const root = await get(`${ORDERS}/export/csv?sort=reference`, 'root').expect(200);
    expect(csvRows(root)[0]).toEqual(['Reference', 'Customer', 'Customer email']);
    expect(csvRows(root)[1]).toEqual(['ORD-001', 'Ada Lovelace', 'ada@example.com']);
    const bob = await get(`${ORDERS}/export/csv?sort=reference`, 'bob').expect(200);
    expect(csvRows(bob)[0]).toEqual(['Reference', 'Customer']);
    expect(bytes(bob).toString()).not.toContain('@example');
  });

  it('visible returning undefined or a truthy non-boolean leaves the column out (N1)', async () => {
    const res = await get(`${ORDERS}/export/csv`, 'root').expect(200);
    expect(csvRows(res)[0]).not.toContain('Status');
    expect(csvRows(res)[0]).not.toContain('Notes');
  });

  it('a resource without export answers like a route that does not exist (N8)', async () => {
    const missing = await get(`${PRODUCTS}/export/csv`, 'root').expect(404);
    const unknown = await get(`${PRODUCTS}/export/tsv`, 'root').expect(404);
    expect(JSON.parse(bytes(missing).toString())).toEqual({
      statusCode: 404,
      code: 'not_found',
      message: 'Cannot GET /api/admin/products/export/csv',
    });
    expect(JSON.parse(bytes(unknown).toString()).message).toBe(
      'Cannot GET /api/admin/products/export/tsv',
    );
  });

  it('a navigated export that fails downloads the error as text instead of leaving the panel (M3)', async () => {
    const navigate = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    // 200: Chrome does not download a non-2xx attachment (it shows its own error page instead).
    const tooLarge = await get(`${CUSTOMERS}/export/csv`, 'root', navigate).expect(200);
    expect(tooLarge.headers['x-fila-export-error']).toBe('422 export_too_large');
    expect(tooLarge.headers['cache-control']).toBe('no-store');
    expect(tooLarge.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(tooLarge.headers['content-disposition']).toBe(
      `attachment; filename="customers-export-error.txt"; filename*=UTF-8''customers-export-error.txt`,
    );
    expect(bytes(tooLarge).toString()).toBe(
      'This export has 3 rows; the limit is 2. Narrow it down with filters or search.\r\n',
    );
    const invalid = await get(`${ORDERS}/export/csv?page=1`, 'root', navigate).expect(200);
    expect(invalid.headers['x-fila-export-error']).toBe('400 invalid_query');
    expect(invalid.headers['content-disposition']).toMatch(
      /^attachment; filename="orders-export-error\.txt"/,
    );
    // A script's request (fetch, HEAD preflight) keeps the JSON error body.
    const json = await get(`${CUSTOMERS}/export/csv`, 'root', { 'sec-fetch-mode': 'cors' }).expect(
      422,
    );
    expect(JSON.parse(bytes(json).toString()).code).toBe('export_too_large');
  });

  it('bulk actions accept at most a page of ids, like bulk delete (N9)', async () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => 900_000 + i);
    const action = (count: number) =>
      request(app.getHttpServer())
        .post(`${ORDERS}/actions/cancel`)
        .set('x-user', 'root')
        .send({ ids: ids(count), data: { reason: 'Customer asked' } });
    expect((await action(100)).status).toBe(200);
    expect((await action(101)).status).toBe(422);
  });
});
