/**
 * Custom actions (docs/protocol.md §13, WP2.2): `POST /:resource/actions/:action`.
 *
 * - Through AppModule: the three actions of the example `orders` (`markDelivered` row with a form,
 *   `exportSummary` header without a form, `cancel` bulk with a form) as `admin` and `viewer`.
 * - On a test module of its own (`tickets`, a local resource on the Order model with a scope that
 *   hides cancelled orders): what the example does not need — a handler that moves its record out
 *   of the scope (`record: undefined`), a vetoing handler (rollback), header `visible`, schema
 *   defaults checked by the form rules, redirects and invalid handler results.
 */
import { actionResponseSchema, defineResource, recordAbilitiesSchema } from '@fila-ts/core';
import { ORDER_STATUSES } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import { ConflictException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const API = '/api/admin';
const ORDER_ACTIONS = `${API}/orders/actions`;

const FORBIDDEN = { statusCode: 403, code: 'forbidden', message: expect.any(String) };
const NOT_FOUND = { statusCode: 404, code: 'not_found', message: expect.any(String) };
const validation = (errors: Record<string, unknown>) => ({
  statusCode: 422,
  code: 'validation',
  message: expect.any(String),
  errors,
});

describe('Example order actions (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (role: 'admin' | 'viewer') => ({
    post: (url: string) =>
      request(app.getHttpServer()).post(url).set('x-fila-demo-role', role).type('json'),
  });
  const statusOf = async (id: number) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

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

  describe('resolution and envelope (§13.2)', () => {
    it('404 for an action the resource does not have, a built-in or a prototype key', async () => {
      for (const name of ['nope', 'delete', 'create', 'edit', 'view', 'restore', 'toString']) {
        const res = await as('admin').post(`${ORDER_ACTIONS}/${name}`).send({ id: 1 }).expect(404);
        expect(res.body).toEqual(NOT_FOUND);
      }
    });

    it('422 when a form-less action receives data, or the body has unknown keys', async () => {
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/exportSummary`)
        .send({ data: { format: 'csv' } })
        .expect(422);
      expect(res.body).toEqual(validation({ data: [expect.any(String)] }));
      await as('admin').post(`${ORDER_ACTIONS}/exportSummary`).send({ data: {} }).expect(200);
      const extra = await as('admin').post(`${ORDER_ACTIONS}/exportSummary`).send({ id: 1 });
      expect(extra.status).toBe(422);
    });

    it('422 for a missing or invalid id, empty ids and NUL characters', async () => {
      expect(
        (await as('admin').post(`${ORDER_ACTIONS}/markDelivered`).send({}).expect(422)).body.errors,
      ).toHaveProperty('id');
      expect(
        (await as('admin').post(`${ORDER_ACTIONS}/markDelivered`).send({ id: '1' }).expect(422))
          .body.errors,
      ).toHaveProperty('id');
      expect(
        (
          await as('admin')
            .post(`${ORDER_ACTIONS}/cancel`)
            .send({ ids: [], data: { reason: 'Customer asked' } })
            .expect(422)
        ).body.errors,
      ).toHaveProperty('ids');
      const nul = await as('admin')
        .post(`${ORDER_ACTIONS}/markDelivered`)
        .send({ id: 1, data: { notes: 'a\u0000b' } })
        .expect(422);
      expect(nul.body.errors).toHaveProperty(['data.notes']);
    });
  });

  describe('row: markDelivered', () => {
    it('runs the handler and returns the record read again, with $abilities and fields', async () => {
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/markDelivered`)
        .send({ id: 1, data: { notes: '  Left at the door  ' } })
        .expect(200);
      expect(actionResponseSchema.safeParse(res.body).success).toBe(true);
      expect(res.body).toMatchObject({
        count: 1,
        skipped: 0,
        record: { id: 1, status: 'delivered', notes: 'Delivered: Left at the door' },
      });
      expect(res.body.notification).toBeUndefined();
      const abilities = res.body.record.$abilities;
      expect(recordAbilitiesSchema.safeParse(abilities).success).toBe(true);
      // Delivered: it cannot be deleted nor delivered again (`visible`), and `fields` is there.
      expect(abilities).toEqual({
        view: true,
        update: true,
        delete: false,
        actions: { markDelivered: false },
        fields: {},
      });
      expect(await statusOf(1)).toBe('delivered');
    });

    it('works without data (the note is optional)', async () => {
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/markDelivered`)
        .send({ id: 2 })
        .expect(200);
      expect(res.body.record).toMatchObject({ status: 'delivered', notes: null });
    });

    it('422 under data.<field> for an invalid form', async () => {
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/markDelivered`)
        .send({ id: 1, data: { notes: 'x'.repeat(201) } })
        .expect(422);
      expect(res.body).toEqual(validation({ 'data.notes': [expect.any(String)] }));
      expect(await statusOf(1)).toBe('pending');
    });

    it('403 by the policy (viewer), even with an invalid form', async () => {
      const res = await as('viewer')
        .post(`${ORDER_ACTIONS}/markDelivered`)
        .send({ id: 1, data: { notes: 'x'.repeat(201) } })
        .expect(403);
      expect(res.body).toEqual(FORBIDDEN);
      expect(await statusOf(1)).toBe('pending');
    });

    it('403 by visible: a cancelled order cannot be delivered (visible is enforced)', async () => {
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/markDelivered`)
        .send({ id: 3 })
        .expect(403);
      expect(res.body).toEqual(FORBIDDEN);
      expect(await statusOf(3)).toBe('cancelled');
    });

    it('404 for an id that does not exist', async () => {
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/markDelivered`)
        .send({ id: 999 })
        .expect(404);
      expect(res.body).toEqual(NOT_FOUND);
    });
  });

  describe('header: exportSummary', () => {
    it('returns the handler notification (also for the viewer: read-only)', async () => {
      for (const role of ['admin', 'viewer'] as const) {
        const res = await as(role).post(`${ORDER_ACTIONS}/exportSummary`).send({}).expect(200);
        expect(res.body).toEqual({
          count: 0,
          skipped: 0,
          notification: {
            status: 'info',
            title: '4 orders',
            body: '1 cancelled, 1 pending, 2 shipped',
          },
        });
      }
    });

    it('accepts an empty body', async () => {
      await as('admin').post(`${ORDER_ACTIONS}/exportSummary`).expect(200);
    });
  });

  describe('bulk: cancel', () => {
    it('skips what the policy denies or visible hides; ids outside the table do not count', async () => {
      // 1 pending → cancelled; 2 and 4 shipped → policy (record) denies; 3 cancelled → not visible.
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/cancel`)
        .send({ ids: [1, 2, 3, 4, 999], data: { reason: 'Customer asked' } })
        .expect(200);
      expect(res.body).toEqual({
        count: 1,
        skipped: 3,
        notification: { status: 'success', title: 'Cancelled 1 order' },
      });
      const rows = await prisma.order.findMany({ orderBy: { id: 'asc' } });
      expect(rows.map((row) => row.status)).toEqual([
        'cancelled',
        'shipped',
        'cancelled',
        'shipped',
      ]);
      expect(rows[0]?.notes).toBe('Cancelled: Customer asked');
    });

    it('does not call the handler when every record is skipped', async () => {
      const res = await as('admin')
        .post(`${ORDER_ACTIONS}/cancel`)
        .send({ ids: [2, 3], data: { reason: 'Customer asked' } })
        .expect(200);
      expect(res.body).toEqual({ count: 0, skipped: 2 });
    });

    it('422 under data.reason when it is missing or too short', async () => {
      const missing = await as('admin')
        .post(`${ORDER_ACTIONS}/cancel`)
        .send({ ids: [1] })
        .expect(422);
      expect(missing.body).toEqual(validation({ 'data.reason': ['Required'] }));
      const short = await as('admin')
        .post(`${ORDER_ACTIONS}/cancel`)
        .send({ ids: [1], data: { reason: 'no' } })
        .expect(422);
      expect(short.body.errors).toEqual({ 'data.reason': [expect.stringMatching(/reason/)] });
      expect(await statusOf(1)).toBe('pending');
    });

    it('403 at the gate for the viewer (before reading any record)', async () => {
      const res = await as('viewer')
        .post(`${ORDER_ACTIONS}/cancel`)
        .send({ ids: [1], data: { reason: 'Customer asked' } })
        .expect(403);
      expect(res.body).toEqual(FORBIDDEN);
      expect(await statusOf(1)).toBe('pending');
    });
  });

  describe('abilities', () => {
    it('_me lists header (policy + visible) and bulk (gate) actions; rows list row actions', async () => {
      const admin = await request(app.getHttpServer()).get(`${API}/_me`).expect(200);
      expect(admin.body.resources.orders.actions).toEqual({ exportSummary: true, cancel: true });
      const viewer = await request(app.getHttpServer())
        .get(`${API}/_me`)
        .set('x-fila-demo-role', 'viewer')
        .expect(200);
      expect(viewer.body.resources.orders.actions).toEqual({ exportSummary: true, cancel: false });
      const list = await request(app.getHttpServer()).get(`${API}/orders`).expect(200);
      const byReference = Object.fromEntries(
        list.body.data.map((row: { reference: string; $abilities: { actions: unknown } }) => [
          row.reference,
          row.$abilities.actions,
        ]),
      );
      expect(byReference).toEqual({
        'ORD-001': { markDelivered: true },
        'ORD-002': { markDelivered: true },
        'ORD-003': { markDelivered: false },
        'ORD-004': { markDelivered: true },
      });
    });
  });
});

// ── a module of its own ──

const tickets = defineResource('tickets', {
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
    // Cancels the order: it leaves the scope (cancelled orders are hidden).
    archive: action({ kind: 'row' }),
    // Writes, then vetoes: the write must roll back.
    veto: action({ kind: 'row' }),
    hidden: action({ kind: 'header', visible: false }),
    // Visible only to who may bulk delete (built-in abilities in `can`).
    gated: action({ kind: 'header', visible: ({ can }) => can('deleteAny') }),
    // `level` defaults to `x`, which is not an option: omitting it is still an invalid option.
    tag: action({
      kind: 'header',
      form: z.object({ level: z.string().default('x') }),
      fields: [
        {
          type: 'select',
          name: 'level',
          options: [
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ],
        },
      ],
    }),
    // Row action whose `can('update')` comes from the record abilities.
    touch: action({ kind: 'row', visible: ({ can }) => can('update') }),
    bad: action({ kind: 'header' }),
  }),
});

const ticketServer = defineResourceServer<typeof tickets, DemoUser, Prisma.OrderWhereInput>(
  tickets,
  {
    scope: () => ({ status: { not: 'cancelled' } }),
    policy: {
      viewAny: () => true,
      view: () => true,
      create: () => true,
      update: (_user, ticket) => ticket.status !== 'shipped',
      delete: () => true,
      deleteAny: (user) => user.id !== 'nobulk',
      actions: {
        archive: () => true,
        veto: () => true,
        hidden: () => true,
        gated: () => true,
        tag: () => true,
        touch: () => true,
        bad: () => true,
      },
    },
    actions: {
      archive: async ({ tx, record }) => {
        await tx.order.update({ where: { id: record.id }, data: { status: 'cancelled' } });
        return { redirect: { resource: 'tickets', view: 'list' } };
      },
      veto: async ({ tx, record }) => {
        await tx.order.update({ where: { id: record.id }, data: { notes: 'vetoed' } });
        throw new ConflictException({
          statusCode: 409,
          code: 'conflict',
          message: 'Not now',
        });
      },
      hidden: () => {},
      gated: () => ({ redirect: { resource: 'tickets', view: 'view', id: 1 } }),
      tag: ({ data }) => ({ notification: { status: 'success', title: `Tagged ${data.level}` } }),
      touch: () => {},
      bad: () => ({ redirect: { resource: 'nowhere', view: 'list' } }) as never,
    },
  },
);

describe('Action rules on a module of its own (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = (user: string) => ({
    post: (url: string) => request(app.getHttpServer()).post(url).set('x-user', user).type('json'),
  });
  const TICKETS = `${API}/tickets/actions`;

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          resources: [ticketServer],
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
  });
  beforeEach(async () => {
    await seedFila(prisma);
  });
  afterAll(async () => {
    await app?.close();
  });

  it('401 without a user, before resolving the action', async () => {
    await request(app.getHttpServer()).post(`${TICKETS}/nope`).send({}).expect(401);
  });

  it('a row action that moves its record out of the scope answers record: undefined', async () => {
    const res = await as('u').post(`${TICKETS}/archive`).send({ id: 1 }).expect(200);
    expect(res.body).toEqual({
      count: 1,
      skipped: 0,
      redirect: { resource: 'tickets', view: 'list' },
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: 1 } })).status).toBe('cancelled');
  });

  it('a record outside the scope is 404 (never 403)', async () => {
    await as('u').post(`${TICKETS}/archive`).send({ id: 3 }).expect(404);
  });

  it('an HttpException from the handler aborts with its status and rolls back', async () => {
    const res = await as('u').post(`${TICKETS}/veto`).send({ id: 1 }).expect(409);
    expect(res.body).toMatchObject({ code: 'conflict', message: 'Not now' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: 1 } })).notes).toBeNull();
  });

  it('header visible is enforced: false → 403; with can(), per user', async () => {
    await as('u').post(`${TICKETS}/hidden`).send({}).expect(403);
    await as('nobulk').post(`${TICKETS}/gated`).send({}).expect(403);
    const res = await as('u').post(`${TICKETS}/gated`).send({}).expect(200);
    expect(res.body.redirect).toEqual({ resource: 'tickets', view: 'view', id: 1 });
  });

  it('row visible sees the record abilities: can("update") is false on a shipped order', async () => {
    await as('u').post(`${TICKETS}/touch`).send({ id: 2 }).expect(403);
    await as('u').post(`${TICKETS}/touch`).send({ id: 1 }).expect(200);
  });

  it('form rules run with the form schema defaults (omitting a key is no bypass)', async () => {
    const omitted = await as('u').post(`${TICKETS}/tag`).send({}).expect(422);
    expect(omitted.body.errors).toEqual({ 'data.level': ['Invalid option'] });
    await as('u')
      .post(`${TICKETS}/tag`)
      .send({ data: { level: 'z' } })
      .expect(422);
    const ok = await as('u')
      .post(`${TICKETS}/tag`)
      .send({ data: { level: 'b' } })
      .expect(200);
    expect(ok.body.notification).toEqual({ status: 'success', title: 'Tagged b' });
  });

  it('an invalid handler result is a 500 (never sent)', async () => {
    const res = await as('u').post(`${TICKETS}/bad`).send({}).expect(500);
    expect(JSON.stringify(res.body)).not.toContain('nowhere');
  });
});
