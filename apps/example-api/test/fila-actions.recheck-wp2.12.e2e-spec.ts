/**
 * Re-check of wp/2.12 (docs/reviews/wp2.2.md, "Re-check of wp/2.12"): pins what the fix lane changed
 * but left untested.
 *
 * - S2 also covers the row `restore` built-in (`actions.service.ts`, `runSoftDeleteAction`): a
 *   mutation that removes its `view` check passed the whole API suite before this file.
 *
 * Runs against `TEST_DATABASE_URL` (the `seedFila` fixtures: customers 1–3).
 */
import { defineResource } from '@fila-ts/core';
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

const API = '/api/admin';

/** Customers nobody may list or open, but anyone may restore from the trash. */
const vault = defineResource('vault', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    deletedAt: z.iso.datetime().nullable(),
  }),
  input: z.object({ name: z.string() }),
  softDeletes: true,
  table: { columns: [{ type: 'text', field: 'name' }] },
});

const vaultServer = defineResourceServer<typeof vault, DemoUser, Prisma.CustomerWhereInput>(vault, {
  policy: {
    viewAny: () => false,
    view: () => false,
    create: () => false,
    update: () => false,
    delete: () => false,
    deleteAny: () => false,
    restore: () => true,
    restoreAny: () => true,
    forceDelete: () => false,
    forceDeleteAny: () => false,
  },
});

describe('re-check wp/2.12 · S2 on the row restore built-in (fila_test)', () => {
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
          resources: [vaultServer],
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
    await prisma.customer.update({ where: { id: 1 }, data: { deletedAt: new Date() } });
  });
  afterAll(async () => {
    await app?.close();
  });

  it('a row restore does not return a record the user may not view', async () => {
    await as('u').get(`${API}/vault/1`).expect(403);
    const res = await as('u').post(`${API}/vault/actions/restore`).send({ id: 1 }).expect(200);
    expect(res.body).toMatchObject({ count: 1 });
    expect(res.body.record).toBeUndefined();
    // The restore itself happened.
    const customer = await prisma.customer.findUniqueOrThrow({ where: { id: 1 } });
    expect(customer.deletedAt).toBeNull();
  });
});
