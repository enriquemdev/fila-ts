/**
 * Review WP2.6 (docs/reviews/wp2.6.md): attacks on global search (§17) and soft deletes (§18).
 *
 * Plain `it` = verified on `main` d8adb16 and kept as a regression test. The restore/forceDelete
 * scope tests kill the "drop the scope from restore/forceDelete" mutations, which no other suite
 * kills. `it.fails` = a finding that still reproduces (flip it to `it` with the fix).
 */
import { ABILITIES_KEY, globalSearchResponseSchema } from '@fila-ts/core';
import { customers, orders } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const API = '/api/admin';
const CUSTOMERS = `${API}/customers`;
const SEARCH = `${API}/_search`;

// Seed: customers #1 Ada (@example.com), #2 Bob (@example.org), #3 Cy (@example.com).
// `scoped` sees @example.com customers only; `no-list` may not list customers.
const SCOPED = { email: { endsWith: '@example.com' } } satisfies Prisma.CustomerWhereInput;

describe('Review WP2.6: global search and soft deletes', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          metadata: filaMetadata,
          resources: [
            defineResourceServer<typeof customers, DemoUser, Prisma.CustomerWhereInput>(customers, {
              scope: ({ user }) => (user.id === 'scoped' ? SCOPED : undefined),
              policy: {
                viewAny: (user) => user.id !== 'no-list',
                view: () => true,
                create: () => true,
                update: () => true,
                delete: () => true,
                deleteAny: () => true,
                restore: () => true,
                restoreAny: () => true,
                forceDelete: () => true,
                forceDeleteAny: () => true,
              },
            }),
            defineResourceServer(orders, { actions: orderActions }),
          ],
          inject: [PrismaService],
          useFactory: (db: PrismaService) => ({
            prisma: db,
            getUser: (context) => {
              const id = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
                .headers['x-user'];
              return typeof id === 'string' ? { id, role: 'admin' as const } : null;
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

  const as = (user: string) => {
    const http = request(app.getHttpServer());
    return {
      get: (url: string) => http.get(url).set('x-user', user),
      post: (url: string) => http.post(url).set('x-user', user),
      patch: (url: string) => http.patch(url).set('x-user', user),
    };
  };
  const trash = (ids: number[]) =>
    prisma.customer.updateMany({ where: { id: { in: ids } }, data: { deletedAt: new Date() } });
  const trashedIds = async () =>
    (
      await prisma.customer.findMany({
        where: { deletedAt: { not: null } },
        orderBy: { id: 'asc' },
      })
    ).map((row) => row.id);

  describe('§18.4 restore / forceDelete re-check the scope', () => {
    it('row restore and forceDelete of a trashed record outside the scope are 404 and change nothing', async () => {
      await trash([1, 2]);
      await as('scoped').post(`${CUSTOMERS}/actions/restore`).send({ id: 2 }).expect(404);
      await as('scoped').post(`${CUSTOMERS}/actions/forceDelete`).send({ id: 2 }).expect(404);
      expect(await trashedIds()).toEqual([1, 2]);
      // Inside the scope it works.
      await as('scoped').post(`${CUSTOMERS}/actions/restore`).send({ id: 1 }).expect(200);
      expect(await trashedIds()).toEqual([2]);
    });

    it('bulk restore and forceDelete do not count or touch ids outside the scope', async () => {
      await trash([1, 2, 3]);
      const restored = await as('scoped')
        .post(`${CUSTOMERS}/actions/restore`)
        .send({ ids: [1, 2] })
        .expect(200);
      expect(restored.body).toEqual({ count: 1, skipped: 0 });
      // Customer 3 has an order (P2003 on force delete), so only out-of-scope #2 is tried here.
      const forced = await as('scoped')
        .post(`${CUSTOMERS}/actions/forceDelete`)
        .send({ ids: [2] })
        .expect(200);
      expect(forced.body).toEqual({ count: 0, skipped: 0 });
      expect(await trashedIds()).toEqual([2, 3]);
      expect(await prisma.customer.count({ where: { id: 2 } })).toBe(1);
    });

    it('a bulk restore that collides with a partial unique index restores nothing (all or nothing)', async () => {
      await prisma.$executeRawUnsafe(
        'CREATE UNIQUE INDEX IF NOT EXISTS "Customer_review_phone_idx" ON "Customer" ("phone") WHERE "deletedAt" IS NULL',
      );
      try {
        await prisma.customer.update({ where: { id: 1 }, data: { phone: '+1 555 0101' } });
        await trash([1, 3]);
        await prisma.customer.update({ where: { id: 2 }, data: { phone: '+1 555 0101' } });
        const res = await as('admin')
          .post(`${CUSTOMERS}/actions/restore`)
          .send({ ids: [1, 3] })
          .expect(422);
        expect(res.body.code).toBe('unique');
        // Under `_form`, not a field (N8, fixed in wp/2.15): a bulk has no form to point at.
        expect(res.body.errors).toEqual({
          _form: [expect.stringContaining('Nothing was restored')],
        });
        expect(await trashedIds()).toEqual([1, 3]);
      } finally {
        await prisma.$executeRawUnsafe('DROP INDEX IF EXISTS "Customer_review_phone_idx"');
      }
    });
  });

  describe('§18.2 `trashed` is whitelisted', () => {
    it('rejects repeated, array, wrong-case or padded values and the param on options', async () => {
      for (const query of [
        'trashed=with&trashed=only',
        'trashed[]=with',
        'trashed=WITH',
        'trashed=%20with',
      ]) {
        await as('admin').get(`${CUSTOMERS}?${query}`).expect(400);
      }
      await as('admin').get(`${API}/orders/options/customer?trashed=with`).expect(400);
    });
  });

  describe('§17 global search', () => {
    it('treats % and _ literally, excludes trash, applies the scope and viewAny, and returns only declared details', async () => {
      await prisma.customer.createMany({
        data: [
          { name: 'Percent 100% Real', email: 'percent@example.com' },
          { name: 'Under_score Person', email: 'under@example.com' },
          { name: 'Trashed Percent 100%', email: 'trashed@example.com', deletedAt: new Date() },
        ],
      });
      const titles = async (user: string, q: string) => {
        const res = await as(user)
          .get(`${SEARCH}?q=${encodeURIComponent(q)}`)
          .expect(200);
        expect(globalSearchResponseSchema.safeParse(res.body).success).toBe(true);
        return (res.body.data as { results: { title: string }[] }[]).flatMap((group) =>
          group.results.map((result) => result.title),
        );
      };
      expect(await titles('admin', '%')).toEqual(['Percent 100% Real']);
      expect(await titles('admin', '_')).toEqual(['Under_score Person']);
      expect(await titles('admin', '\\')).toEqual([]);
      // Scope: Bob (@example.org) is invisible to `scoped`; viewAny: `no-list` gets no group.
      expect(await titles('admin', 'Bob')).toEqual(['Bob Builder']);
      expect(await titles('scoped', 'Bob')).toEqual([]);
      expect(await titles('no-list', 'Ada')).toEqual([]);
      // Results carry only id, title and the declared details (Email, Phone; nulls omitted).
      const res = await as('admin').get(`${SEARCH}?q=Ada`).expect(200);
      const result = res.body.data[0].results[0];
      expect(Object.keys(result).sort()).toEqual(['details', 'id', 'title']);
      expect(Object.keys(result.details)).toEqual(['Email']);
    });
  });

  describe('§12.4 `$abilities` of trashed and active records', () => {
    // Finding M1 of docs/reviews/wp2.6.md (fixed in wp/2.15): the abilities combine the policy with
    // the trash state, so a trashed record reports `update`/`delete` false (PATCH/DELETE answer
    // 404, §18.5) and an active one `restore`/`forceDelete` false (both 404).
    it('a trashed record reports update/delete false; an active one restore/forceDelete false', async () => {
      await trash([1]);
      const trashed = await as('admin').get(`${CUSTOMERS}/1`).expect(200);
      expect(trashed.body[ABILITIES_KEY]).toMatchObject({ update: false, delete: false });
      await as('admin').patch(`${CUSTOMERS}/1`).send({ name: 'Ada' }).expect(404);
      const active = await as('admin').get(`${CUSTOMERS}/2`).expect(200);
      expect(active.body[ABILITIES_KEY]).toMatchObject({ restore: false, forceDelete: false });
    });
  });
});
