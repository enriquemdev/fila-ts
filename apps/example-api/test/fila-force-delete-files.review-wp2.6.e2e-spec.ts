/**
 * Review WP2.6 × WP2.7 (docs/reviews/wp2.6.md, finding M2): `forceDelete` is the only operation that
 * removes a soft-delete row for good, but it never deletes the row's stored files. `DELETE /:id`
 * on a resource *without* soft deletes does (`FilaUploadService.deleteKeysForRecord`); on a
 * soft-delete resource the files survive the soft delete (right: restore needs them) and then the
 * force delete (wrong: nothing references them any more).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineResource } from '@fila-ts/core';
import { defineResourceServer, FilaExceptionFilter, FilaModule } from '@fila-ts/nest';
import { type INestApplication, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { configureApp } from '../src/configure-app.js';
import { LocalFilaStorage } from '../src/fila/local-storage.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/** Valid 1x1 transparent PNG (67 bytes). */
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

// A soft-delete resource with a file field (`phone` doubles as the file column, as in
// fila-uploads.e2e-spec.ts).
const softFileCustomers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    deletedAt: z.iso.datetime().nullable(),
  }),
  input: z.object({
    name: z.string().trim().min(2),
    email: z.string().trim().toLowerCase().pipe(z.email()),
    phone: z.string().nullable().optional(),
  }),
  softDeletes: true,
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
      { type: 'file', name: 'phone', accept: ['image/png'], maxSize: 512 },
    ],
  },
});

describe('Review WP2.6: forceDelete and stored files', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: LocalFilaStorage;
  let uploadDir: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'fila-rv26-e2e-'));
    storage = new LocalFilaStorage(uploadDir);

    @Module({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          metadata: filaMetadata,
          resources: [defineResourceServer(softFileCustomers, {})],
          inject: [PrismaService],
          useFactory: (db: PrismaService) => ({
            prisma: db,
            storage,
            getUser: (context) => {
              const id = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
                .headers['x-user'];
              return typeof id === 'string' ? { id, role: 'admin' as const } : null;
            },
          }),
        }),
      ],
      providers: [{ provide: APP_FILTER, useExisting: FilaExceptionFilter }],
    })
    class ForceDeleteFilesModule {}

    const ref = await Test.createTestingModule({ imports: [ForceDeleteFilesModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    expect(process.env.DATABASE_URL).toMatch(/\/fila_test(_[a-z0-9]+)?(\?|$)/);
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "OrderItem", "Order", "Customer" RESTART IDENTITY CASCADE',
    );
  });

  afterAll(async () => {
    await app?.close();
    if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
  });

  async function customerWithFile(): Promise<{ id: number; key: string }> {
    const upload = await http()
      .post('/api/admin/customers/uploads/phone')
      .set('x-user', 'alice')
      .attach('file', VALID_PNG, { filename: 'card.png', contentType: 'image/png' })
      .expect(201);
    const key = upload.body.key as string;
    const created = await http()
      .post('/api/admin/customers')
      .set('x-user', 'alice')
      .send({ name: 'Filed Customer', email: 'filed@example.com', phone: key })
      .expect(201);
    expect(await storage.read(key)).not.toBeNull();
    return { id: created.body.id as number, key };
  }

  it('a soft delete keeps the file (a restore needs it)', async () => {
    const { id, key } = await customerWithFile();
    await http().delete(`/api/admin/customers/${id}`).set('x-user', 'alice').expect(200);
    expect(await storage.read(key)).not.toBeNull();
  });

  it.fails('a row forceDelete deletes the stored file, as DELETE does without soft deletes', async () => {
    const { id, key } = await customerWithFile();
    await http().delete(`/api/admin/customers/${id}`).set('x-user', 'alice').expect(200);
    await http()
      .post('/api/admin/customers/actions/forceDelete')
      .set('x-user', 'alice')
      .send({ id })
      .expect(200);
    expect(await prisma.customer.count({ where: { id } })).toBe(0);
    expect(await storage.read(key)).toBeNull();
  });

  it.fails('a bulk forceDelete deletes the stored files', async () => {
    const { id, key } = await customerWithFile();
    await http().delete(`/api/admin/customers/${id}`).set('x-user', 'alice').expect(200);
    await http()
      .post('/api/admin/customers/actions/forceDelete')
      .set('x-user', 'alice')
      .send({ ids: [id] })
      .expect(200);
    expect(await storage.read(key)).toBeNull();
  });
});
