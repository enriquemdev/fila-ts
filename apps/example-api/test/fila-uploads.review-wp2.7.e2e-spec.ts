/**
 * Independent review of WP2.7 (file upload), docs/reviews/wp2.7.md.
 *
 * - `it(...)`: behaviour verified as correct, pinned so the mutation check of the review kills the
 *   mutants the original suite let survive (`?id=` scope and field policy, `view` on the URL lookup,
 *   ticket resource / field / expiry / reservation checks).
 * - `it.fails(...)`: findings (S*, M*). Each one asserts the fixed behaviour and fails today; the
 *   fix lane turns it into a plain `it`.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineResource } from '@fila-ts/core';
import {
  defineResourceServer,
  FilaExceptionFilter,
  FilaModule,
  FilaUploadService,
} from '@fila-ts/nest';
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
const SVG_WITH_SCRIPT = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>',
);
/** An MP4 header (ISO-BMFF `ftyp` box, brand `isom`): not an AVIF image. */
const MP4_HEADER = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x20]),
  Buffer.from('ftypisom'),
  Buffer.alloc(24),
]);
const MINIMAL_PDF = Buffer.from('%PDF-1.4\n%%EOF\n');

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

const userSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string(),
  role: z.enum(['admin', 'editor']),
  avatar: z.string().nullable(),
});
const userInput = z.object({
  name: z.string().trim().min(2),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: z.enum(['admin', 'editor']).default('editor'),
  avatar: z.string().nullable().optional(),
});
const avatarFields = [
  { type: 'text', name: 'name' },
  { type: 'email', name: 'email' },
  { type: 'select', name: 'role' },
  { type: 'file', name: 'avatar', accept: ['image/png', 'image/jpeg'], maxSize: 512 },
] as const;

const rvUsers = defineResource('users', {
  model: 'User',
  recordTitle: 'name',
  schema: userSchema,
  input: userInput,
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: avatarFields },
});

/** Same model and same file field name as `users`: a key of one must not be accepted by the other. */
const rvStaff = defineResource('staff', {
  model: 'User',
  recordTitle: 'name',
  schema: userSchema,
  input: userInput,
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: avatarFields },
});

/** Two file fields on one resource, one with a wildcard `accept`, one that takes PDFs. */
const rvContacts = defineResource('contacts', {
  model: 'Customer',
  recordTitle: 'email',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
  }),
  input: z.object({
    name: z.string().min(1),
    email: z.string().trim().toLowerCase().pipe(z.email()),
    phone: z.string().nullable().optional(),
  }),
  table: { columns: [{ type: 'text', field: 'email' }] },
  form: {
    fields: [
      { type: 'file', name: 'name', accept: ['image/png'], maxSize: 512 },
      { type: 'email', name: 'email' },
      { type: 'file', name: 'phone', accept: ['image/*', 'application/pdf'], maxSize: 4096 },
    ],
  },
});

const allow = () => true;

function uploadModule(storage: LocalFilaStorage, uploadTtlMs?: number) {
  @Module({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        path: 'admin',
        metadata: filaMetadata,
        resources: [
          defineResourceServer(rvUsers, {
            // `scoped` only sees editors.
            scope: ({ user }: { user: DemoUser }) =>
              user.id === 'scoped' ? { role: 'editor' } : undefined,
            policy: {
              viewAny: allow,
              // `noview` may not view admins.
              view: (user: DemoUser, record: { role: string }) =>
                !(user.id === 'noview' && record.role === 'admin'),
              create: (user: DemoUser) => user.role === 'admin',
              update: (user: DemoUser) => user.role !== 'viewer',
              delete: allow,
              deleteAny: allow,
              fields: {
                // `lockedadmins` may not change the avatar of an admin record.
                avatar: (user: DemoUser, record?: { role: string }) =>
                  !(user.id === 'lockedadmins' && record?.role === 'admin'),
              },
            },
          }),
          defineResourceServer(rvStaff, {
            policy: { viewAny: allow, view: allow, create: allow, update: allow },
          }),
          defineResourceServer(rvContacts, {
            policy: { viewAny: allow, view: allow, create: allow, update: allow },
          }),
        ],
        inject: [PrismaService],
        useFactory: (db: PrismaService) => ({
          prisma: db,
          storage,
          getUser: userFromRequest,
          ...(uploadTtlMs !== undefined ? { uploadTtlMs } : {}),
        }),
      }),
    ],
    controllers: [UploadsController],
    providers: [
      { provide: LocalFilaStorage, useValue: storage },
      { provide: APP_FILTER, useExisting: FilaExceptionFilter },
    ],
  })
  class ReviewUploadModule {}
  return ReviewUploadModule;
}

async function startApp(storage: LocalFilaStorage, uploadTtlMs?: number) {
  const ref = await Test.createTestingModule({
    imports: [uploadModule(storage, uploadTtlMs)],
  }).compile();
  const app = configureApp(ref.createNestApplication<INestApplication<App>>());
  await app.init();
  return app;
}

async function resetUsers(prisma: PrismaService) {
  expect(process.env.DATABASE_URL).toMatch(/\/fila_test(_[a-z0-9]+)?(\?|$)/);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User", "Customer" RESTART IDENTITY CASCADE');
  await prisma.user.createMany({
    data: [
      { name: 'Ada Admin', email: 'ada@example.com', role: 'admin' },
      { name: 'Bob Editor', email: 'bob@example.com', role: 'editor' },
    ],
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('WP2.7 review: uploads (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: LocalFilaStorage;
  let uploadDir: string;
  const http = () => request(app.getHttpServer());

  const upload = (
    path: string,
    user: string,
    file: { data: Buffer; filename: string; contentType: string } = {
      data: VALID_PNG,
      filename: 'a.png',
      contentType: 'image/png',
    },
  ) =>
    http()
      .post(`/api/admin/${path}`)
      .set('x-user', user)
      .attach('file', file.data, { filename: file.filename, contentType: file.contentType });

  const uploadKey = async (path: string, user: string) => {
    const res = await upload(path, user);
    expect(res.status).toBe(201);
    return res.body.key as string;
  };

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'fila-rv27-e2e-'));
    storage = new LocalFilaStorage(uploadDir);
    app = await startApp(storage);
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetUsers(prisma);
  });

  afterAll(async () => {
    await app?.close();
    if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
  });

  // ── verified (pins surviving mutants) ──

  it('?id= of a record outside the scope is 404 before the body is read (not 415)', async () => {
    // User 1 is an admin: outside the scope of `scoped`.
    const res = await http()
      .post('/api/admin/users/uploads/avatar?id=1')
      .set('x-user', 'scoped')
      .set('content-type', 'text/plain')
      .send('not multipart at all');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'not_found' });
    // In scope (user 2 is an editor): the same body reaches the parser.
    await http()
      .post('/api/admin/users/uploads/avatar?id=2')
      .set('x-user', 'scoped')
      .set('content-type', 'text/plain')
      .send('not multipart at all')
      .expect(415);
  });

  it('?id= applies the record-dependent field policy (403) before the body is read', async () => {
    await http()
      .post('/api/admin/users/uploads/avatar?id=1')
      .set('x-user', 'lockedadmins')
      .set('content-type', 'text/plain')
      .send('not multipart')
      .expect(403);
    await upload('users/uploads/avatar?id=2', 'lockedadmins').expect(201);
  });

  it('GET uploads/:field?key= of a stored key needs `view` on the record holding it', async () => {
    const key = await uploadKey('users/uploads/avatar?id=1', 'alice');
    await http()
      .patch('/api/admin/users/1')
      .set('x-user', 'alice')
      .send({ avatar: key })
      .expect(200);
    await http()
      .get('/api/admin/users/uploads/avatar')
      .query({ key })
      .set('x-user', 'noview')
      .expect(403);
    await http()
      .get('/api/admin/users/uploads/avatar')
      .query({ key })
      .set('x-user', 'viewer-ok')
      .expect(200);
  });

  it('rejects a key uploaded to the same field name of another resource', async () => {
    const key = await uploadKey('staff/uploads/avatar', 'alice');
    const res = await http()
      .post('/api/admin/users')
      .set('x-user', 'alice')
      .send({ name: 'Cross Resource', email: 'cross@example.com', avatar: key });
    expect(res.status).toBe(422);
    expect(res.body.errors?.avatar).toEqual(['Invalid or unauthorized file key']);
  });

  it('rejects a key uploaded to another file field of the same resource', async () => {
    const key = await uploadKey('contacts/uploads/phone', 'alice');
    const res = await http()
      .post('/api/admin/contacts')
      .set('x-user', 'alice')
      .send({ name: key, email: 'field@example.com', phone: null });
    expect(res.status).toBe(422);
    expect(res.body.errors?.name).toEqual(['Invalid or unauthorized file key']);
  });

  it('two concurrent creates claiming one key: exactly one wins', async () => {
    const key = await uploadKey('users/uploads/avatar', 'alice');
    const statuses = await Promise.all(
      [1, 2].map(async (n) => {
        const res = await http()
          .post('/api/admin/users')
          .set('x-user', 'alice')
          .send({ name: `Racer ${n}`, email: `racer${n}@example.com`, avatar: key });
        return res.status;
      }),
    );
    expect(statuses.sort()).toEqual([201, 422]);
    expect(await prisma.user.count({ where: { avatar: key } })).toBe(1);
  });

  // ── findings ──

  it.fails('S1: a hard delete through bulk delete removes the record files from storage', async () => {
    const key = await uploadKey('users/uploads/avatar', 'alice');
    const created = await http()
      .post('/api/admin/users')
      .set('x-user', 'alice')
      .send({ name: 'Bulk Victim', email: 'bulk@example.com', avatar: key })
      .expect(201);
    await http()
      .post('/api/admin/users/bulk/delete')
      .set('x-user', 'alice')
      .send({ ids: [created.body.id] })
      .expect(200);
    expect(await storage.read(key)).toBeNull();
  });

  it.fails('S2: one user filling the pending store does not evict another user’s upload', async () => {
    const pending = (app.get(FilaUploadService) as unknown as { pending: Map<string, unknown> })
      .pending;
    pending.clear(); // tickets left by earlier tests would be evicted first
    const victimKey = await uploadKey('users/uploads/avatar', 'victim');
    // Stand-in for 10 000 real uploads by `mallory` (over HTTP that took 4.7 s, see the review):
    // the store is global and FIFO-evicted at 10 000 entries.
    const now = Date.now();
    for (let i = 0; pending.size < 9_999; i += 1) {
      const key = `mallory${String(i).padStart(40, '0')}`;
      pending.set(key, {
        key,
        ownerId: 'str:mallory',
        resource: 'users',
        field: 'avatar',
        name: 'a.png',
        type: 'image/png',
        size: 67,
        createdAt: now,
        expiresAt: now + 3_600_000,
      });
    }
    await upload('users/uploads/avatar', 'mallory').expect(201);
    await upload('users/uploads/avatar', 'mallory').expect(201);
    await http()
      .post('/api/admin/users')
      .set('x-user', 'victim')
      .send({ name: 'Victim', email: 'victim@example.com', avatar: victimKey })
      .expect(201);
  });

  it.fails('S3: a wildcard `image/*` field refuses an SVG carrying a script', async () => {
    const res = await upload('contacts/uploads/phone', 'alice', {
      data: SVG_WITH_SCRIPT,
      filename: 'logo.svg',
      contentType: 'image/svg+xml',
    });
    expect(res.status).toBe(422);
  });

  it.fails('S3: `image/avif` is only accepted with an AVIF brand (an MP4 is refused)', async () => {
    const res = await upload('contacts/uploads/phone', 'alice', {
      data: MP4_HEADER,
      filename: 'clip.avif',
      contentType: 'image/avif',
    });
    expect(res.status).toBe(422);
  });

  it.fails('S4: a stored file is not served to a request without a user', async () => {
    const key = await uploadKey('users/uploads/avatar?id=1', 'alice');
    await http()
      .patch('/api/admin/users/1')
      .set('x-user', 'alice')
      .send({ avatar: key })
      .expect(200);
    // No `x-user`: `getUser` returns null for this request everywhere under /api/admin.
    const res = await http().get(`/api/uploads/${key}`);
    expect(res.status).not.toBe(200);
  });

  it.fails('M2: a cross-site multipart upload (simple request, no preflight) is refused', async () => {
    const res = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', 'alice')
      .set('origin', 'https://evil.example')
      .attach('file', VALID_PNG, { filename: 'a.png', contentType: 'image/png' });
    expect(res.status).toBe(403);
  });

  it.fails('M3: a download whose name is not Latin-1 is served (no 500 from Content-Disposition)', async () => {
    const res = await upload('contacts/uploads/phone', 'alice', {
      data: MINIMAL_PDF,
      filename: '合同.pdf',
      contentType: 'application/pdf',
    });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('合同.pdf');
    const served = await http().get(`/api/uploads/${res.body.key}`);
    expect(served.status).toBe(200);
    expect(served.headers['content-disposition']).toMatch(/^attachment;/);
  });
});

describe('WP2.7 review: upload expiry (fila_test, uploadTtlMs 300)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: LocalFilaStorage;
  let uploadDir: string;
  const http = () => request(app.getHttpServer());
  const uploadKey = async (user: string) => {
    const res = await http()
      .post('/api/admin/users/uploads/avatar')
      .set('x-user', user)
      .attach('file', VALID_PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(201);
    return res.body.key as string;
  };

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'fila-rv27-ttl-'));
    storage = new LocalFilaStorage(uploadDir);
    app = await startApp(storage, 300);
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetUsers(prisma);
  });

  afterAll(async () => {
    await app?.close();
    if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
  });

  it('an expired upload can no longer be attached (422)', async () => {
    const key = await uploadKey('alice');
    await sleep(400);
    const res = await http()
      .post('/api/admin/users')
      .set('x-user', 'alice')
      .send({ name: 'Too Late', email: 'late@example.com', avatar: key });
    expect(res.status).toBe(422);
    expect(res.body.errors?.avatar).toEqual(['Invalid or unauthorized file key']);
  });

  it.fails('S1: an expired, never attached upload is deleted from storage', async () => {
    const key = await uploadKey('alice');
    expect(await storage.read(key)).not.toBeNull();
    await sleep(400);
    // Any later upload runs the pruning of expired tickets.
    await uploadKey('bob');
    await sleep(50);
    expect(await storage.read(key)).toBeNull();
  });
});
