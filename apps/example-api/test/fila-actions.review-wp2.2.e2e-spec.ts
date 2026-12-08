/**
 * Independent review of WP2.2 (custom actions), see docs/reviews/wp2.2.md.
 *
 * - The S1 and S2 tests reproduced findings of the review as `it.fails(...)`; the fix lane
 *   (wp/2.12) flipped them to `it(...)`. The `WP2.2 fixes` tests pin the fixes (scope in every
 *   handler, `afterCommit`).
 * - `it(...)` pins behavior the review attacked and found correct (so a later change cannot regress
 *   it silently).
 *
 * Runs against `TEST_DATABASE_URL` (the `seedFila` fixtures: orders 1 pending, 2 shipped,
 * 3 cancelled, 4 shipped).
 */
import { defineResource } from '@fila-ts/core';
import { ORDER_STATUSES } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import { ConflictException, ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const API = '/api/admin';

// ── the example app (AppModule): attacks that must keep failing ──

describe('review WP2.2: example order actions (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const post = (url: string, role: 'admin' | 'viewer' = 'admin') =>
    request(app.getHttpServer()).post(url).set('x-fila-demo-role', role).type('json');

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

  it('resolution: prototype keys, another resource’s action and built-ins are 404', async () => {
    for (const path of [
      'orders/actions/__proto__',
      'orders/actions/constructor',
      'orders/actions/hasOwnProperty',
      'customers/actions/markDelivered',
      'products/actions/cancel',
    ]) {
      const res = await post(`${API}/${path}`).send({ id: 1 });
      expect(res.status, path).toBe(404);
    }
  });

  it('envelope: header with ids, row with ids, bulk with id are 422; ids are deduplicated', async () => {
    await post(`${API}/orders/actions/exportSummary`)
      .send({ ids: [1] })
      .expect(422);
    await post(`${API}/orders/actions/markDelivered`)
      .send({ ids: [1] })
      .expect(422);
    await post(`${API}/orders/actions/cancel`)
      .send({ id: 1, data: { reason: 'abc' } })
      .expect(422);
    const res = await post(`${API}/orders/actions/cancel`)
      .send({ ids: [1, 1, 1], data: { reason: 'abc' } })
      .expect(200);
    expect(res.body).toMatchObject({ count: 1, skipped: 0 });
    const many = Array.from({ length: 101 }, (_, i) => i + 1);
    const tooMany = await post(`${API}/orders/actions/cancel`)
      .send({ ids: many, data: { reason: 'abc' } })
      .expect(422);
    expect(Object.keys(tooMany.body.errors)).toEqual(['ids']);
  });

  it('error order: 404 (out of table) before 403 (policy) before 422 (form) for the viewer', async () => {
    await post(`${API}/orders/actions/markDelivered`, 'viewer').send({ id: 99999 }).expect(404);
    await post(`${API}/orders/actions/markDelivered`, 'viewer')
      .send({ id: 1, data: { notes: 5 } })
      .expect(403);
    // Bulk: the gate answers before any id is read (no existence oracle for the viewer).
    await post(`${API}/orders/actions/cancel`, 'viewer')
      .send({ ids: [99999], data: {} })
      .expect(403);
  });

  it('concurrency: parallel row actions on one order — one wins, the rest 409 or 403, never 500', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        post(`${API}/orders/actions/markDelivered`).send({ id: 1, data: { notes: `r${i}` } }),
      ),
    );
    const statuses = results.map((res) => res.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(statuses.every((status) => [200, 403, 409].includes(status))).toBe(true);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: 1 } });
    expect(order.status).toBe('delivered');
    // One note: the losers rolled back.
    expect(order.notes?.split('\n').filter((line) => line.startsWith('Delivered:'))).toHaveLength(
      1,
    );
  });
});

// ── a module of its own: scope, view-denied rows, form rules, all-or-nothing ──

/** Orders as a resource with a scope that hides cancelled orders (like a tenant filter). */
const probes = defineResource('probes', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(ORDER_STATUSES),
    notes: z.string().nullable(),
  }),
  input: z.object({ reference: z.string(), notes: z.string().nullish() }),
  table: { columns: [{ type: 'text', field: 'reference' }] },
  actions: ({ action }) => ({
    // The example handler, unchanged, under a scope.
    exportSummary: action({ kind: 'header' }),
    // Echoes what reached the handler's `data`.
    echo: action({
      kind: 'header',
      form: z.object({
        mode: z.enum(['open', 'closed']).default('closed'),
        secret: z.string().nullish(),
        locked: z.string().nullish(),
        plain: z.string().nullish(),
      }),
      fields: [
        {
          type: 'select',
          name: 'mode',
          options: [
            { value: 'open', label: 'Open' },
            { value: 'closed', label: 'Closed' },
          ],
        },
        { type: 'text', name: 'secret', visible: ({ get }) => get('mode') === 'open' },
        { type: 'text', name: 'locked', disabled: true },
        { type: 'text', name: 'plain' },
      ],
    }),
    boom: action({
      kind: 'header',
      visible: () => {
        throw new Error('closure bug');
      },
    }),
    boomBulk: action({
      kind: 'bulk',
      visible: () => {
        throw new Error('closure bug');
      },
    }),
    // Writes every record, then vetoes on the second: nothing may stay written.
    halfway: action({ kind: 'bulk' }),
    // WP2.2 fixes: what the handlers receive, and `afterCommit`.
    scopeOf: action({ kind: 'row' }),
    scopeOfBulk: action({ kind: 'bulk' }),
    notify: action({ kind: 'row' }),
    notifyThenVeto: action({ kind: 'row' }),
    notifyThenFailEffect: action({ kind: 'row' }),
  }),
});

/** What the `afterCommit` effects saw (notes of order 1 when they ran). */
const effects: string[] = [];
let probePrisma: PrismaService | undefined;

const probeServer = defineResourceServer<typeof probes, DemoUser, Prisma.OrderWhereInput>(probes, {
  // A tenant-like filter; a user without a tenant ("notenant") is refused by the scope itself.
  scope: ({ user }) => {
    if (user.id === 'notenant') {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'forbidden',
        message: 'No tenant',
      });
    }
    return { status: { not: 'cancelled' } };
  },
  actions: {
    exportSummary: orderActions.exportSummary as never,
    echo: ({ data }) => {
      const value = data as Record<string, unknown>;
      return {
        notification: {
          status: 'info',
          title: JSON.stringify({
            keys: Object.keys(value).sort(),
            proto: Object.getPrototypeOf(value) === Object.prototype,
            secret: value.secret ?? null,
            locked: value.locked ?? null,
            polluted: ({} as Record<string, unknown>).polluted ?? null,
          }),
        },
      };
    },
    boom: () => {},
    boomBulk: () => {},
    halfway: async ({ tx, records }) => {
      let n = 0;
      for (const record of records) {
        await tx.order.update({ where: { id: record.id }, data: { notes: 'halfway' } });
        n += 1;
        if (n === 2) {
          throw new ConflictException({ statusCode: 409, code: 'conflict', message: 'Veto' });
        }
      }
    },
    scopeOf: ({ scope }) => ({
      notification: { status: 'info', title: JSON.stringify(scope ?? null) },
    }),
    scopeOfBulk: ({ scope }) => ({
      notification: { status: 'info', title: JSON.stringify(scope ?? null) },
    }),
    notify: async ({ tx, record, afterCommit }) => {
      await tx.order.update({ where: { id: record.id }, data: { notes: 'committed' } });
      afterCommit(async () => {
        // Runs after the commit: the global client sees the write.
        const order = await probePrisma?.order.findUniqueOrThrow({ where: { id: record.id } });
        effects.push(`first:${order?.notes}`);
      });
      afterCommit(() => {
        effects.push('second');
      });
    },
    notifyThenVeto: async ({ tx, record, afterCommit }) => {
      await tx.order.update({ where: { id: record.id }, data: { notes: 'rolled back' } });
      afterCommit(() => {
        effects.push('must not run');
      });
      throw new ConflictException({ statusCode: 409, code: 'conflict', message: 'Veto' });
    },
    notifyThenFailEffect: ({ afterCommit }) => {
      afterCommit(() => {
        throw new Error('smtp down');
      });
      afterCommit(() => {
        effects.push('after the failed one');
      });
    },
  },
});

/** Orders nobody may list or open, but anyone may "peek" (a row action). */
const secrets = defineResource('secrets', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(ORDER_STATUSES),
    notes: z.string().nullable(),
  }),
  input: z.object({ reference: z.string() }),
  table: { columns: [{ type: 'text', field: 'reference' }] },
  actions: ({ action }) => ({ peek: action({ kind: 'row' }) }),
});

const secretServer = defineResourceServer<typeof secrets, DemoUser, Prisma.OrderWhereInput>(
  secrets,
  {
    policy: {
      viewAny: () => false,
      view: () => false,
      create: () => false,
      update: () => false,
      delete: () => false,
      deleteAny: () => false,
      actions: { peek: () => true },
    },
    actions: { peek: () => {} },
  },
);

describe('review WP2.2: actions on a module of its own (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (user: string) => ({
    post: (url: string) => request(app.getHttpServer()).post(url).set('x-user', user).type('json'),
    get: (url: string) => request(app.getHttpServer()).get(url).set('x-user', user),
  });

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          resources: [probeServer, secretServer],
          metadata: filaMetadata,
          inject: [PrismaService],
          useFactory: (client: PrismaService) => ({
            prisma: client,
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
    probePrisma = prisma;
  });
  beforeEach(async () => {
    await seedFila(prisma);
    effects.length = 0;
  });
  afterAll(async () => {
    await app?.close();
  });

  // S1 (docs/reviews/wp2.2.md): header actions never evaluate the scope and the handler context
  // has no scope, so the example's `exportSummary` (copied from docs/usage.md) counts rows
  // outside the user's scope.
  it('S1: a header action handler only sees rows inside the scope (example exportSummary)', async () => {
    // Control: the list hides the cancelled order 3.
    const list = await as('u').get(`${API}/probes`).expect(200);
    expect(list.body.total).toBe(3);
    const res = await as('u').post(`${API}/probes/actions/exportSummary`).send({}).expect(200);
    expect(res.body.notification.title).toBe('3 orders');
    expect(res.body.notification.body).not.toContain('cancelled');
  });

  // S1 (second half): a scope that refuses the user (throws) is consulted by list/get/row/bulk,
  // but never by header actions.
  it('S1: a scope that throws refuses header actions too', async () => {
    await as('notenant').get(`${API}/probes`).expect(403);
    await as('notenant').post(`${API}/probes/actions/exportSummary`).send({}).expect(403);
  });

  // S2 (docs/reviews/wp2.2.md): a row action returns the full record to a user whom the policy
  // denies `viewAny` and `view` (GET /:id is 403 for the same record).
  it('S2: a row action does not disclose a record the user may not view', async () => {
    await as('u').get(`${API}/secrets/1`).expect(403);
    const res = await as('u').post(`${API}/secrets/actions/peek`).send({ id: 1 }).expect(200);
    expect(res.body.record).toBeUndefined();
  });

  it('form data: hidden, disabled, unknown and __proto__ keys never reach the handler', async () => {
    const body =
      '{"data":{"mode":"closed","secret":"forged","locked":"forged","plain":"p","extra":"e",' +
      '"__proto__":{"secret":"via-proto","locked":"via-proto","polluted":"yes"}}}';
    const res = await as('u').post(`${API}/probes/actions/echo`).send(body).expect(200);
    expect(JSON.parse(res.body.notification.title)).toEqual({
      keys: ['mode', 'plain'],
      proto: true,
      secret: null,
      locked: null,
      polluted: null,
    });
    // With the field visible, the value goes through.
    const open = await as('u')
      .post(`${API}/probes/actions/echo`)
      .send({ data: { mode: 'open', secret: 's' } })
      .expect(200);
    expect(JSON.parse(open.body.notification.title)).toMatchObject({ secret: 's' });
  });

  it('visible that throws fails closed: header 403, bulk records skipped', async () => {
    await as('u').post(`${API}/probes/actions/boom`).send({}).expect(403);
    const res = await as('u')
      .post(`${API}/probes/actions/boomBulk`)
      .send({ ids: [1, 2, 3, 4] })
      .expect(200);
    // Order 3 is outside the scope: not counted; the other three are skipped.
    expect(res.body).toEqual({ count: 0, skipped: 3 });
  });

  it('bulk is all or nothing: a veto on the second record rolls back the first', async () => {
    const res = await as('u')
      .post(`${API}/probes/actions/halfway`)
      .send({ ids: [1, 2, 4] })
      .expect(409);
    expect(res.body).toMatchObject({ code: 'conflict', message: 'Veto' });
    const notes = await prisma.order.findMany({ where: { id: { in: [1, 2, 4] } } });
    expect(notes.map((order) => order.notes)).not.toContain('halfway');
  });
});

describe('WP2.2 fixes: scope and afterCommit in action handlers (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const post = (url: string) =>
    request(app.getHttpServer()).post(url).set('x-user', 'u').type('json');

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          resources: [probeServer],
          metadata: filaMetadata,
          inject: [PrismaService],
          useFactory: (client: PrismaService) => ({
            prisma: client,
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
    probePrisma = prisma;
  });
  beforeEach(async () => {
    await seedFila(prisma);
    effects.length = 0;
  });
  afterAll(async () => {
    await app?.close();
  });

  it('row and bulk handlers receive the scope too', async () => {
    const expected = JSON.stringify({ status: { not: 'cancelled' } });
    const row = await post(`${API}/probes/actions/scopeOf`).send({ id: 1 }).expect(200);
    expect(row.body.notification.title).toBe(expected);
    const bulk = await post(`${API}/probes/actions/scopeOfBulk`)
      .send({ ids: [1, 2] })
      .expect(200);
    expect(bulk.body.notification.title).toBe(expected);
  });

  it('afterCommit effects run in order after the commit', async () => {
    await post(`${API}/probes/actions/notify`).send({ id: 1 }).expect(200);
    expect(effects).toEqual(['first:committed', 'second']);
  });

  it('afterCommit effects never run when the action rolls back', async () => {
    await post(`${API}/probes/actions/notifyThenVeto`).send({ id: 1 }).expect(409);
    expect(effects).toEqual([]);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: 1 } });
    expect(order.notes).not.toBe('rolled back');
  });

  it('a failing afterCommit effect is logged; the action still answers 200 and later effects run', async () => {
    const res = await post(`${API}/probes/actions/notifyThenFailEffect`)
      .send({ id: 1 })
      .expect(200);
    expect(res.body).toMatchObject({ count: 1 });
    expect(effects).toEqual(['after the failed one']);
  });
});
