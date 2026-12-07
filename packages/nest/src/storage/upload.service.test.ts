import { Readable } from 'node:stream';
import { defineResource, ResourceDefinitionError } from '@fila-ts/core';
import { type ExecutionContext, HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PrismaClientLike } from '../contracts.ts';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { buildRegistry } from '../module/registry.ts';
import { type FilaRequest, setRequestUser } from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import type { FilaStorage } from './storage.types.ts';
import { FilaUploadService, generateStorageKey, isStorageKey } from './upload.service.ts';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const profiles = defineResource('profiles', {
  model: 'Person',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    nickname: z.string().nullable(),
  }),
  input: z.object({
    name: z.string().min(1),
    nickname: z.string().nullable().optional(),
  }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'file', name: 'nickname', accept: ['image/png'], maxSize: 1024 },
    ],
  },
});

function createMemoryStorage() {
  const files = new Map<string, { body: Buffer; name: string; type: string; size: number }>();
  const storage: FilaStorage = {
    put: vi.fn(async ({ key, body, name, type, size }) => {
      files.set(key, { body, name, type, size });
    }),
    url: vi.fn(async (key) => `/api/uploads/${key}`),
    delete: vi.fn(async (key) => {
      files.delete(key);
    }),
  };
  return { storage, files };
}

function fakePrisma(findFirstImpl?: (args: unknown) => Promise<unknown>): PrismaClientLike {
  const person = {
    findMany: async () => [],
    findFirst: findFirstImpl ?? (async () => null),
    count: async () => 0,
    create: async () => ({}),
    update: async () => ({}),
    updateMany: async () => ({ count: 0 }),
    delete: async () => ({}),
    deleteMany: async () => ({ count: 0 }),
  };
  const client: Record<string, unknown> = {
    person,
    $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
  };
  return client as unknown as PrismaClientLike;
}

function multipartCall(
  user: unknown,
  options: { query?: string; data?: Buffer; type?: string; onRead?: () => void } = {},
): FilaCall {
  const boundary = '----FilaUploadUnitTest';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="avatar.png"\r\nContent-Type: ${options.type ?? 'image/png'}\r\n\r\n`,
    ),
    options.data ?? VALID_PNG,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const stream = new Readable({
    read() {
      options.onRead?.();
      this.push(payload);
      this.push(null);
    },
  }) as Readable & FilaRequest;
  Object.defineProperty(stream, 'headers', {
    value: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  });
  Object.defineProperty(stream, 'url', {
    value: `/api/admin/profiles/uploads/nickname${options.query ?? ''}`,
  });
  setRequestUser(stream, user);
  return { request: stream, execution: {} as ExecutionContext };
}

async function expectStatus(promise: Promise<unknown>, status: number) {
  try {
    await promise;
    expect.unreachable(`Expected status ${status}`);
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(status);
    return (error as HttpException).getResponse();
  }
}

describe('FilaUploadService (WP2.7)', () => {
  it('generates opaque unguessable storage keys', () => {
    const a = generateStorageKey();
    const b = generateStorageKey();
    expect(isStorageKey(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(isStorageKey('../etc/passwd')).toBe(false);
    expect(isStorageKey('short')).toBe(false);
  });

  it('requires storage in onModuleInit when any resource declares a file field', () => {
    const registry = buildRegistry({ resources: [profiles], metadata: fixtureMetadata });
    const service = new FilaUploadService(registry, {
      prisma: fakePrisma(),
      getUser: () => ({ id: 'u1' }),
    });
    expect(() => service.onModuleInit()).toThrow(ResourceDefinitionError);
  });

  it('checks policy BEFORE reading the multipart stream', async () => {
    const { storage } = createMemoryStorage();
    const registry = buildRegistry({
      resources: [
        defineResourceServer(profiles, {
          policy: {
            viewAny: () => true,
            view: () => true,
            create: (user: { role: string }) => user.role === 'admin',
            update: () => false,
            delete: () => false,
            deleteAny: () => false,
          },
        }),
      ],
      metadata: fixtureMetadata,
    });
    const service = new FilaUploadService(registry, {
      prisma: fakePrisma(),
      getUser: () => null,
      storage,
    });
    service.onModuleInit();

    let streamRead = false;
    await expectStatus(
      service.upload(
        'profiles',
        'nickname',
        multipartCall({ id: 'viewer1', role: 'viewer' }, { onRead: () => (streamRead = true) }),
      ),
      403,
    );
    expect(streamRead).toBe(false);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('binds uploaded keys to user + resource + field and supports rollback/commit', async () => {
    const { storage } = createMemoryStorage();
    const registry = buildRegistry({ resources: [profiles], metadata: fixtureMetadata });
    const service = new FilaUploadService(registry, {
      prisma: fakePrisma(),
      getUser: () => null,
      storage,
    });
    service.onModuleInit();

    const uploaded = await service.upload('profiles', 'nickname', multipartCall({ id: 'alice' }));
    expect(isStorageKey(uploaded.key)).toBe(true);
    expect(uploaded).toMatchObject({
      name: 'avatar.png',
      type: 'image/png',
      size: VALID_PNG.byteLength,
    });

    const runtime = registry.runtimes.get('profiles');
    if (!runtime) throw new Error('missing runtime');

    // Another user cannot claim alice's uploaded key.
    expect(() =>
      service.reserveForWrite(runtime, { nickname: uploaded.key }, { id: 'bob' }),
    ).toThrow(HttpException);

    // Same user reserves, rolls back (e.g. failed DB write), then reserves again and commits.
    const handle1 = service.reserveForWrite(runtime, { nickname: uploaded.key }, { id: 'alice' });
    handle1.rollback();

    const handle2 = service.reserveForWrite(runtime, { nickname: uploaded.key }, { id: 'alice' });
    await handle2.commit();

    // Once committed, replaying the same key on a new record is rejected.
    expect(() =>
      service.reserveForWrite(runtime, { nickname: uploaded.key }, { id: 'alice' }),
    ).toThrow(HttpException);

    // Keeping the same key on the already-saved record during update is allowed.
    const keepHandle = service.reserveForWrite(
      runtime,
      { nickname: uploaded.key },
      { id: 'bob' },
      { id: 1, name: 'Ada', nickname: uploaded.key },
    );
    await keepHandle.commit();
    expect(storage.delete).not.toHaveBeenCalled();

    // Clearing the key on update deletes the replaced file after commit.
    const clearHandle = service.reserveForWrite(
      runtime,
      { nickname: null },
      { id: 'bob' },
      { id: 1, name: 'Ada', nickname: uploaded.key },
    );
    await clearHandle.commit();
    expect(storage.delete).toHaveBeenCalledWith(uploaded.key);
  });
});
