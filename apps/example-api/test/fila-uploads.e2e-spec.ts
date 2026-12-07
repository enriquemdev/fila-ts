/**
 * File upload e2e tests (WP2.7):
 * - POST /:resource/uploads/:field (multipart, getUser + policy BEFORE multipart parser)
 * - Per-field size (413) and type / magic-byte (422) limits
 * - Unguessable keys; write only accepts a key uploaded by the same user to the same field
 * - LocalFilaStorage put / url / delete lifecycle and retry after 422 rollback
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineResource } from '@fila-ts/core';
import { defineResourceServer, FilaExceptionFilter, FilaModule, isStorageKey } from '@fila-ts/nest';
import { type INestApplication, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { LocalFilaStorage } from '../src/fila/local-storage.js';
import { UploadsController } from '../src/fila/uploads.controller.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/** Valid 1x1 transparent PNG (67 bytes). */
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const userFromRequest = (context: {
  switchToHttp(): { getRequest(): unknown };
}): DemoUser | null => {
  const headers = (context.switchToHttp().getRequest() as { headers: Record<string, unknown> })
    .headers;
  const id = headers['x-user'];
  if (typeof id !== 'string' || !id) return null;
  const role: DemoUser['role'] = headers['x-role'] === 'viewer' ? 'viewer' : 'admin';
  return { id, role };
};

const uploadUsers = defineResource('users', {
  model: 'User',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    role: z.enum(['admin', 'editor']),
    avatar: z.string().nullable(),
  }),
  input: z.object({
    name: z.string().trim().min(2),
    email: z.string().trim().toLowerCase().pipe(z.email()),
    role: z.enum(['admin', 'editor']).default('editor'),
    avatar: z.string().nullable().optional(),
  }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
      { type: 'select', name: 'role' },
      {
        type: 'file',
        name: 'avatar',
        accept: ['image/png', 'image/jpeg'],
        maxSize: 512,
      },
    ],
  },
});

const uploadCustomers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
  }),
  input: z.object({
    name: z.string().trim().min(2),
    email: z.string().trim().toLowerCase().pipe(z.email()),
    phone: z.string().nullable().optional(),
  }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
      {
        type: 'file',
        name: 'phone',
        accept: ['image/png'],
        maxSize: 512,
      },
    ],
  },
});

describe('FilaModule: file uploads (WP2.7, fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: LocalFilaStorage;
  let uploadDir: string;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'fila-wp27-e2e-'));
    storage = new LocalFilaStorage(uploadDir);

    @Module({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          path: 'admin',
          metadata: filaMetadata,
          resources: [
            defineResourceServer(uploadUsers, {
              policy: {
                viewAny: () => true,
                view: () => true,
                create: (user: DemoUser) => user.role === 'admin' && user.id !== 'ed',
                update: (user: DemoUser) => user.role !== 'viewer',
                delete: (user: DemoUser) => user.role === 'admin',
                deleteAny: (user: DemoUser) => user.role === 'admin',
                fields: {
                  avatar: (user: DemoUser) => user.id !== 'no-avatar',
                },
              },
            }),
            defineResourceServer(uploadCustomers, {
              policy: {
                viewAny: () => true,
                view: () => true,
                create: (user: DemoUser) => user.role === 'admin',
                update: (user: DemoUser) => user.role === 'admin',
                delete: (user: DemoUser) => user.role === 'admin',
                deleteAny: (user: DemoUser) => user.role === 'admin',
              },
            }),
          ],
          inject: [PrismaService],
          useFactory: (db: PrismaService) => ({
            prisma: db,
            storage,
            getUser: userFromRequest,
          }),
        }),
      ],
      controllers: [UploadsController],
      providers: [
        { provide: LocalFilaStorage, useValue: storage },
        { provide: APP_FILTER, useExisting: FilaExceptionFilter },
      ],
    })
    class UploadTestModule {}

    const ref = await Test.createTestingModule({ imports: [UploadTestModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    expect(process.env.DATABASE_URL).toMatch(/\/fila_test(_[a-z0-9]+)?(\?|$)/);
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "User", "Customer" RESTART IDENTITY CASCADE');
    await prisma.user.createMany({
      data: [
        { name: 'Ada Admin', email: 'ada@example.com', role: 'admin' },
        { name: 'Bob Editor', email: 'bob@example.com', role: 'editor' },
      ],
    });
  });

  afterAll(async () => {
    await app?.close();
    if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
  });

  it('rejects upload without user with 401 BEFORE multipart parsing (even with non-multipart/huge body)', async () => {
    const res = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('content-type', 'application/octet-stream')
      .send('x'.repeat(2000))
      .expect(401);
    expect(res.body).toEqual({
      statusCode: 401,
      message: 'Authentication required',
      code: 'unauthorized',
    });
  });

  it('rejects upload without permission (403) BEFORE multipart parsing (even with non-multipart/huge body)', async () => {
    const viewer = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'v1')
      .set('x-role', 'viewer')
      .set('content-type', 'text/plain')
      .send('x'.repeat(2000))
      .expect(403);
    expect(viewer.body).toMatchObject({ statusCode: 403, code: 'forbidden' });

    const fieldDenied = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'no-avatar')
      .set('content-type', 'text/plain')
      .send('not-even-multipart')
      .expect(403);
    expect(fieldDenied.body).toMatchObject({ statusCode: 403, code: 'forbidden' });
  });

  it('returns 404 for non-file or unknown fields', async () => {
    await http()
      .post('/api/admin/users/uploads/email')
      .set('x-user', 'alice')
      .attach('file', VALID_PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(404);
    await http()
      .post('/api/admin/users/uploads/doesNotExist')
      .set('x-user', 'alice')
      .attach('file', VALID_PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(404);
  });

  it('rejects oversized files (413), disallowed MIME types (422), spoofed bytes (422), and non-multipart (415)', async () => {
    await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .set('content-type', 'application/json')
      .send({})
      .expect(415);

    const bigPng = Buffer.concat([VALID_PNG, Buffer.alloc(600)]);
    const tooLarge = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .attach('file', bigPng, { filename: 'big.png', contentType: 'image/png' })
      .expect(413);
    expect(tooLarge.body).toMatchObject({ statusCode: 413, code: 'payload_too_large' });

    const wrongType = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .attach('file', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' })
      .expect(422);
    expect(wrongType.body.errors?.avatar?.[0]).toMatch(/not allowed/i);

    const spoofed = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .attach('file', Buffer.from('<script>alert(1)</script>'), {
        filename: 'xss.png',
        contentType: 'image/png',
      })
      .expect(422);
    expect(spoofed.body.errors?.avatar?.[0]).toMatch(/does not match/i);
  });

  it('uploads an avatar, serves its preview URL, saves on create, and cleans up on replace/delete', async () => {
    const upload = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .attach('file', VALID_PNG, { filename: 'ada.png', contentType: 'image/png' })
      .expect(201);

    expect(upload.body).toEqual({
      key: expect.any(String),
      name: 'ada.png',
      size: VALID_PNG.byteLength,
      type: 'image/png',
    });
    const key = upload.body.key as string;
    expect(isStorageKey(key)).toBe(true);

    // Owner can preview the pending upload; another user cannot.
    const pendingUrl = await http()
      .get('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .query({ key })
      .expect(200);
    expect(pendingUrl.body).toEqual({ url: `/api/uploads/${key}` });

    await http()
      .get('/api/admin/users/uploads/avatar')
      .set('x-user', 'bob')
      .query({ key })
      .expect(404);

    // Served bytes carry security headers.
    const served = await http()
      .get(pendingUrl.body.url as string)
      .expect(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect(served.headers['content-security-policy']).toContain('sandbox');
    expect(Buffer.from(served.body).equals(VALID_PNG)).toBe(true);

    // Retry after failed create (duplicate email 422) still allows claiming the same upload key!
    await http()
      .post('/api/admin/users')
      .set('x-user', 'alice')
      .send({ name: 'Dup Ada', email: 'ada@example.com', avatar: key })
      .expect(422);

    const created = await http()
      .post('/api/admin/users')
      .set('x-user', 'alice')
      .send({ name: 'Cara Creator', email: 'cara@example.com', avatar: key })
      .expect(201);
    expect(created.body.avatar).toBe(key);

    // Once saved, any user with `view` ability can resolve its preview URL.
    await http()
      .get('/api/admin/users/uploads/avatar')
      .set('x-user', 'bob')
      .query({ key })
      .expect(200);

    // Re-sending the same existing key on PATCH of the same record succeeds.
    await http()
      .patch(`/api/admin/users/${created.body.id}`)
      .set('x-user', 'alice')
      .send({ name: 'Cara Updated', avatar: key })
      .expect(200);
    expect(await storage.read(key)).not.toBeNull();

    // Clearing the avatar on PATCH deletes the old file from storage.
    const cleared = await http()
      .patch(`/api/admin/users/${created.body.id}`)
      .set('x-user', 'alice')
      .send({ avatar: null })
      .expect(200);
    expect(cleared.body.avatar).toBeNull();
    expect(await storage.read(key)).toBeNull();

    // Upload a second avatar, attach it, then hard-delete the user → storage cleaned up.
    const upload2 = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .attach('file', VALID_PNG, { filename: 'cara2.png', contentType: 'image/png' })
      .expect(201);
    const key2 = upload2.body.key as string;
    await http()
      .patch(`/api/admin/users/${created.body.id}`)
      .set('x-user', 'alice')
      .send({ avatar: key2 })
      .expect(200);
    await http().delete(`/api/admin/users/${created.body.id}`).set('x-user', 'alice').expect(200);
    expect(await storage.read(key2)).toBeNull();
  });

  it('rejects foreign keys: other user, other resource, arbitrary key, and replay', async () => {
    const aliceUpload = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .attach('file', VALID_PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(201);
    const aliceKey = aliceUpload.body.key as string;

    // 1. Bob cannot use Alice's uploaded key on POST or PATCH.
    const bobPost = await http()
      .post('/api/admin/users')
      .set('x-user', 'bob')
      .send({ name: 'Stolen', email: 'stolen@example.com', avatar: aliceKey })
      .expect(422);
    expect(bobPost.body.errors?.avatar).toEqual(['Invalid or unauthorized file key']);

    const bobPatch = await http()
      .patch('/api/admin/users/2')
      .set('x-user', 'bob')
      .send({ avatar: aliceKey })
      .expect(422);
    expect(bobPatch.body.errors?.avatar).toEqual(['Invalid or unauthorized file key']);

    // 2. Key uploaded by Alice to `customers.phone` cannot be used on `users.avatar`.
    const otherResourceUpload = await http()
      .post('/api/admin/customers/uploads/phone')
      .set('x-user', 'alice')
      .attach('file', VALID_PNG, { filename: 'c.png', contentType: 'image/png' })
      .expect(201);
    const crossResource = await http()
      .patch('/api/admin/users/1')
      .set('x-user', 'alice')
      .send({ avatar: otherResourceUpload.body.key })
      .expect(422);
    expect(crossResource.body.errors?.avatar).toEqual(['Invalid or unauthorized file key']);

    // 3. Guessed / traversal / unknown key is rejected.
    for (const forged of ['../etc/passwd', 'a'.repeat(43), '']) {
      const res = await http()
        .patch('/api/admin/users/1')
        .set('x-user', 'alice')
        .send({ avatar: forged })
        .expect(422);
      expect(res.body.errors?.avatar).toEqual(['Invalid or unauthorized file key']);
    }

    // 4. After Alice commits her key on user 1, she cannot replay it onto user 2.
    await http()
      .patch('/api/admin/users/1')
      .set('x-user', 'alice')
      .send({ avatar: aliceKey })
      .expect(200);
    const replay = await http()
      .patch('/api/admin/users/2')
      .set('x-user', 'alice')
      .send({ avatar: aliceKey })
      .expect(422);
    expect(replay.body.errors?.avatar).toEqual(['Invalid or unauthorized file key']);
  });

  it('supports edit-only policies via ?id= and scopes the key to that record', async () => {
    // `ed` has create: false, update: true → upload without ?id is 403.
    await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'ed')
      .attach('file', VALID_PNG, { filename: 'ed.png', contentType: 'image/png' })
      .expect(403);

    // With ?id=1, upload succeeds and binds to record 1.
    const uploaded = await http()
      .post('/api/admin/users/uploads/avatar')
      .query({ id: '1' })
      .set('x-user', 'ed')
      .attach('file', VALID_PNG, { filename: 'ed.png', contentType: 'image/png' })
      .expect(201);
    const key = uploaded.body.key as string;

    // Cannot attach a key uploaded for record 1 onto record 2.
    await http().patch('/api/admin/users/2').set('x-user', 'ed').send({ avatar: key }).expect(422);

    // Attaching to record 1 succeeds.
    const patched = await http()
      .patch('/api/admin/users/1')
      .set('x-user', 'ed')
      .send({ avatar: key })
      .expect(200);
    expect(patched.body.avatar).toBe(key);
  });
});
