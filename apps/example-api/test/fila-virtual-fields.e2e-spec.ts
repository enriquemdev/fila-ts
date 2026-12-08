/**
 * Virtual input fields and the password field (WP2.9, docs/protocol.md §19.1–§19.2): attack tests.
 *
 * A unique marker is sent as the virtual value; it must never come back from any read path (list,
 * get, getMany, options, relation managers, global search, action results), from an error body
 * (422, unique conflict, policy 403, a hook that throws), nor reach the server logs.
 *
 * 1. The example app's `users`: virtual `password` hashed into `passwordHash`, "Set password" action.
 * 2. A module of its own: `vaults` (model Customer) and `vaultOrders` (model Order), each with a
 *    virtual `secret`, hooks that record what they receive, global search, a relation manager,
 *    options and an action; `policy.fields` denies `secret` to the user `nosecret`.
 */
import { type AnyResource, belongsTo, defineResource, hasMany, intId } from '@fila-ts/core';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request, { type Response } from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { verifyPassword } from '../src/fila/passwords.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { filtersParam, seedFila } from './fila-fixtures.js';

/** Never stored in a readable column, never returned, never logged. */
const MARKER = 'Mk7-virtual-9f3a1c';
const OTHER = 'Mk7-other-pass-42';
const API = '/api/admin';
const USERS = `${API}/users`;

/** Collects every log line Nest writes (the exception filter logs through `Logger`). */
class CapturingLogger implements LoggerService {
  readonly lines: string[] = [];
  private push(...parts: unknown[]) {
    this.lines.push(
      parts.map((part) => (typeof part === 'string' ? part : String(part))).join(' '),
    );
  }
  log(...parts: unknown[]) {
    this.push(...parts);
  }
  error(...parts: unknown[]) {
    this.push(...parts);
  }
  warn(...parts: unknown[]) {
    this.push(...parts);
  }
  debug(...parts: unknown[]) {
    this.push(...parts);
  }
  verbose(...parts: unknown[]) {
    this.push(...parts);
  }
  fatal(...parts: unknown[]) {
    this.push(...parts);
  }
}

/** The marker is nowhere in the response: body, raw text or headers. */
function expectNoMarker(res: Response, marker = MARKER): void {
  expect(res.text ?? '').not.toContain(marker);
  expect(JSON.stringify(res.body ?? null)).not.toContain(marker);
  expect(JSON.stringify(res.headers)).not.toContain(marker);
}

describe('Virtual password on the example users (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const logger = new CapturingLogger();
  const http = () => request(app.getHttpServer());
  const viewer = { 'x-fila-demo-role': 'viewer' };

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    app.useLogger(logger);
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    expect(process.env.DATABASE_URL).toMatch(/\/fila_test(_[a-z0-9]+)?(\?|$)/);
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" RESTART IDENTITY CASCADE');
    await prisma.user.createMany({
      data: [
        { name: 'Ada Admin', email: 'ada@example.com', role: 'admin' },
        { name: 'Bob Editor', email: 'bob@example.com' },
      ],
    });
  });

  afterEach(() => {
    expect(logger.lines.join('\n')).not.toContain(MARKER);
  });

  afterAll(async () => {
    await app?.close();
  });

  const hashOf = async (id: number) =>
    (await prisma.user.findUniqueOrThrow({ where: { id } })).passwordHash;

  it('create: hashes the virtual password; the response never has it nor the hash', async () => {
    const created = await http()
      .post(USERS)
      .send({ name: 'Dee', email: 'dee@example.com', password: MARKER })
      .expect(201);
    expectNoMarker(created);
    expect(Object.keys(created.body).sort()).toEqual(
      ['$abilities', 'avatar', 'createdAt', 'email', 'id', 'name', 'role', 'updatedAt'].sort(),
    );
    const hash = await hashOf(created.body.id);
    expect(hash).toMatch(/^scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(hash).not.toContain(MARKER);
    expect(await verifyPassword(MARKER, hash)).toBe(true);
    expect(await verifyPassword(OTHER, hash)).toBe(false);

    // Without a password: no hash (optional on create in the demo).
    const plain = await http()
      .post(USERS)
      .send({ name: 'Eve', email: 'eve@example.com' })
      .expect(201);
    expect(await hashOf(plain.body.id)).toBeNull();
  });

  it('no read path returns it: list, get, getMany, search, global search, _me', async () => {
    const { body } = await http()
      .post(USERS)
      .send({ name: 'Dee', email: 'dee@example.com', password: MARKER })
      .expect(201);
    const reads = [
      http().get(USERS),
      http().get(`${USERS}/${body.id}`),
      http()
        .get(USERS)
        .query({ filters: filtersParam([{ field: 'id', operator: 'in', value: [body.id] }]) }),
      http().get(USERS).query({ search: 'Dee' }),
      http().get(USERS).query({ search: MARKER }),
      http().get(`${API}/_search`).query({ q: 'Dee' }),
      http().get(`${API}/_me`),
    ];
    for (const read of reads) {
      const res = await read.expect(200);
      expectNoMarker(res);
      expect(res.text).not.toContain('passwordHash');
      expect(res.text).not.toContain('scrypt$');
    }
    expect((await http().get(USERS).query({ search: MARKER }).expect(200)).body.total).toBe(0);
  });

  it('update: an absent password keeps the hash; a new one replaces it', async () => {
    const { body } = await http()
      .post(USERS)
      .send({ name: 'Dee', email: 'dee@example.com', password: MARKER })
      .expect(201);
    const before = await hashOf(body.id);

    expectNoMarker(await http().patch(`${USERS}/${body.id}`).send({ name: 'Dee 2' }).expect(200));
    expect(await hashOf(body.id)).toBe(before);
    expectNoMarker(await http().patch(`${USERS}/${body.id}`).send({}).expect(200));
    expect(await hashOf(body.id)).toBe(before);

    const changed = await http().patch(`${USERS}/${body.id}`).send({ password: OTHER }).expect(200);
    expectNoMarker(changed, OTHER);
    const after = await hashOf(body.id);
    expect(after).not.toBe(before);
    expect(await verifyPassword(OTHER, after)).toBe(true);
  });

  it('a 422 never echoes the password (too short, too long, wrong type)', async () => {
    const short = await http()
      .post(USERS)
      .send({ name: 'Dee', email: 'dee@example.com', password: 'Mk7' })
      .expect(422);
    expect(short.body.errors).toEqual({ password: ['Password must have at least 8 characters'] });
    expectNoMarker(short, 'Mk7');

    const long = MARKER.repeat(10);
    const tooLong = await http()
      .post(USERS)
      .send({ name: 'Dee', email: 'dee@example.com', password: long })
      .expect(422);
    expect(Object.keys(tooLong.body.errors)).toEqual(['password']);
    expectNoMarker(tooLong);

    // Another field fails: the valid password is not echoed either.
    const other = await http()
      .patch(`${USERS}/1`)
      .send({ email: 'not-an-email', password: MARKER })
      .expect(422);
    expectNoMarker(other);
    expect(await hashOf(1)).toBeNull();

    const wrongType = await http()
      .patch(`${USERS}/1`)
      .send({ password: { $gt: MARKER } })
      .expect(422);
    expectNoMarker(wrongType);
  });

  it('a unique conflict (422 unique) never echoes it and rolls back', async () => {
    const res = await http()
      .post(USERS)
      .send({ name: 'Ada 2', email: 'ada@example.com', password: MARKER })
      .expect(422);
    expect(res.body).toMatchObject({ code: 'unique', errors: { email: [expect.any(String)] } });
    expectNoMarker(res);
    expect(await prisma.user.count()).toBe(2);

    const patch = await http()
      .patch(`${USERS}/2`)
      .send({ email: 'ada@example.com', password: MARKER })
      .expect(422);
    expectNoMarker(patch);
    expect(await hashOf(2)).toBeNull();
  });

  it('a policy 403 (viewer) never echoes it and writes nothing', async () => {
    const created = await http()
      .post(USERS)
      .set(viewer)
      .send({ name: 'Dee', email: 'dee@example.com', password: MARKER })
      .expect(403);
    expectNoMarker(created);
    const patched = await http()
      .patch(`${USERS}/1`)
      .set(viewer)
      .send({ password: MARKER })
      .expect(403);
    expectNoMarker(patched);
    const action = await http()
      .post(`${USERS}/actions/setPassword`)
      .set(viewer)
      .send({ id: 1, data: { password: MARKER, passwordConfirmation: MARKER } })
      .expect(403);
    expectNoMarker(action);
    expect(await hashOf(1)).toBeNull();
    expect(await prisma.user.count()).toBe(2);
  });

  it('is never filterable, sortable, searchable nor selectable (400 / 404)', async () => {
    for (const field of ['password', 'passwordHash', 'passwordConfirmation']) {
      const filter = await http()
        .get(USERS)
        .query({ filters: filtersParam([{ field, operator: 'eq', value: MARKER }]) })
        .expect(400);
      expectNoMarker(filter);
      await http().get(USERS).query({ sort: field }).expect(400);
      await http()
        .get(USERS)
        .query({ sort: `-${field}` })
        .expect(400);
      await http().get(`${USERS}/options/${field}`).expect(404);
    }
    for (const query of [
      { password: MARKER },
      { select: 'password' },
      { fields: 'password' },
      { search: 'x', searchFields: 'password' },
    ]) {
      const res = await http().get(USERS).query(query).expect(400);
      expectNoMarker(res);
    }
    const nested = await http()
      .get(USERS)
      .query({
        filters: filtersParam([
          { or: [{ field: 'password', operator: 'contains', value: MARKER }] },
        ]),
      })
      .expect(400);
    expectNoMarker(nested);
  });

  describe('Set password action', () => {
    const SET = `${USERS}/actions/setPassword`;

    it('mismatched or missing confirmation → 422 under data.passwordConfirmation, no echo', async () => {
      const mismatch = await http()
        .post(SET)
        .send({ id: 1, data: { password: MARKER, passwordConfirmation: OTHER } })
        .expect(422);
      expect(mismatch.body.errors).toEqual({
        'data.passwordConfirmation': ['Passwords do not match'],
      });
      expectNoMarker(mismatch);
      expectNoMarker(mismatch, OTHER);

      const missing = await http()
        .post(SET)
        .send({ id: 1, data: { password: MARKER } })
        .expect(422);
      expect(missing.body.errors).toEqual({
        'data.passwordConfirmation': ['Passwords do not match'],
      });
      expectNoMarker(missing);

      const short = await http()
        .post(SET)
        .send({ id: 1, data: { password: 'Mk7', passwordConfirmation: 'Mk7' } })
        .expect(422);
      expect(Object.keys(short.body.errors)).toEqual(['data.password']);
      expectNoMarker(short, 'Mk7');
      expect(await hashOf(1)).toBeNull();
    });

    it('a matching confirmation sets the hash; the result has no password', async () => {
      const res = await http()
        .post(SET)
        .send({ id: 1, data: { password: MARKER, passwordConfirmation: MARKER } })
        .expect(200);
      expectNoMarker(res);
      expect(res.text).not.toContain('scrypt$');
      // `successNotification` is shown by the client; the handler returns nothing.
      expect(res.body).toMatchObject({ count: 1 });
      expect(await verifyPassword(MARKER, await hashOf(1))).toBe(true);
      expect(await hashOf(2)).toBeNull();
    });

    it('unknown ids are a 404, also without leaking the body', async () => {
      const res = await http()
        .post(SET)
        .send({ id: 999, data: { password: MARKER, passwordConfirmation: MARKER } })
        .expect(404);
      expectNoMarker(res);
    });
  });
});

// ── a module of its own: every read path of a resource with a virtual field ──

const SECRET = z.string().min(8, 'Secret must have at least 8 characters').max(64);
/** Values the vault hooks react to. */
const THROW = `${MARKER}-throw`;
const SMUGGLE = `${MARKER}-smuggle`;

const vaults = defineResource('vaults', {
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
    email: z.email(),
    phone: z.string().nullish(),
    secret: SECRET.optional(),
  }),
  virtual: ['secret'],
  softDeletes: true,
  globalSearch: { details: ['email', 'phone'] },
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'email' },
    ],
    search: ['name', 'email'],
  },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
      { type: 'password', name: 'secret', confirm: true },
    ],
  },
  relationManagers: {
    orders: hasMany((): AnyResource => vaultOrders, { inverse: 'customer' }),
  },
  actions: ({ action }) => ({
    // An action form with a password field and a server-checked confirmation (§19.2).
    rotate: action({
      kind: 'row',
      form: z.object({ secret: SECRET, secretAgain: z.string().optional() }),
      fields: [{ type: 'password', name: 'secret', confirm: { name: 'secretAgain' } }],
    }),
    rotateMany: action({
      kind: 'bulk',
      form: z.object({ secret: SECRET }),
      fields: [{ type: 'password', name: 'secret' }],
    }),
  }),
});

const vaultOrders = defineResource('vault-orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    customerId: z.number().int(),
    total: z.string(),
    notes: z.string().nullable(),
  }),
  input: z.object({
    reference: z.string().trim().min(3),
    customerId: intId().schema,
    total: z.string().regex(/^\d+(\.\d{1,2})?$/),
    pin: SECRET.optional(),
  }),
  virtual: ['pin'],
  relations: {
    customer: belongsTo(() => vaults, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: {
    columns: [{ type: 'text', field: 'reference', sortable: true }],
    search: ['reference'],
  },
});

interface Seen {
  readonly hook: string;
  readonly keys: readonly string[];
  readonly virtual: Readonly<Record<string, unknown>>;
}
const seen: Seen[] = [];
const actionData: unknown[] = [];

const vaultServer = defineResourceServer<typeof vaults, DemoUser, Prisma.CustomerWhereInput>(
  vaults,
  {
    policy: {
      viewAny: () => true,
      view: () => true,
      create: () => true,
      update: () => true,
      delete: () => true,
      deleteAny: () => true,
      fields: { secret: (user) => user.id !== 'nosecret' },
      actions: { rotate: () => true, rotateMany: () => true },
    },
    hooks: {
      beforeCreate(data, { virtual }) {
        seen.push({ hook: 'beforeCreate', keys: Object.keys(data), virtual });
        if (virtual.secret === THROW) throw new Error('Vault hook failed');
        // A hook that hands a virtual key back: the server strips it before Prisma (no 500).
        if (virtual.secret === SMUGGLE) return { ...data, secret: virtual.secret } as never;
        return { ...data, phone: typeof virtual.secret === 'string' ? 'has secret' : null };
      },
      beforeUpdate(data, { virtual }) {
        seen.push({ hook: 'beforeUpdate', keys: Object.keys(data), virtual });
        if (virtual.secret === THROW) throw new Error('Vault hook failed');
        return data;
      },
      afterSave(record, { virtual, operation }) {
        seen.push({ hook: `afterSave:${operation}`, keys: Object.keys(record), virtual });
      },
    },
    actions: {
      rotate: ({ data }) => {
        actionData.push(data);
        return { notification: { status: 'success', title: 'Rotated' } };
      },
      rotateMany: ({ data }) => {
        actionData.push(data);
      },
    },
  },
);

const vaultOrderServer = defineResourceServer<typeof vaultOrders, DemoUser>(vaultOrders, {
  hooks: {
    beforeCreate(data, { virtual }) {
      seen.push({ hook: 'order:beforeCreate', keys: Object.keys(data), virtual });
      return data;
    },
  },
});

describe('Virtual fields on a module of its own (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const logger = new CapturingLogger();
  const VAULTS = `${API}/vaults`;
  const VAULT_ORDERS = `${API}/vault-orders`;
  const as = (user: string) => {
    const agent = request(app.getHttpServer());
    return {
      get: (url: string) => agent.get(url).set('x-user', user),
      post: (url: string) => agent.post(url).set('x-user', user).type('json'),
      patch: (url: string) => agent.patch(url).set('x-user', user).type('json'),
    };
  };
  const root = () => as('root');

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          resources: [vaultServer, vaultOrderServer],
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
    app.useLogger(logger);
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await seedFila(prisma);
    seen.length = 0;
    actionData.length = 0;
  });

  afterEach(() => {
    expect(logger.lines.join('\n')).not.toContain(MARKER);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('hooks get the virtual value apart from the column data; Prisma never sees it', async () => {
    const created = await root()
      .post(VAULTS)
      .send({ name: 'Vera', email: 'vera@example.com', secret: MARKER })
      .expect(201);
    expectNoMarker(created);
    expect(created.body).toMatchObject({ name: 'Vera', phone: 'has secret' });
    expect(seen).toEqual([
      { hook: 'beforeCreate', keys: ['name', 'email'], virtual: { secret: MARKER } },
      {
        hook: 'afterSave:create',
        keys: expect.not.arrayContaining(['secret']),
        virtual: { secret: MARKER },
      },
    ]);
    expect(Object.isFrozen(seen[0]?.virtual)).toBe(true);

    // Update: an absent virtual key is absent (unchanged), not undefined.
    seen.length = 0;
    expectNoMarker(
      await root().patch(`${VAULTS}/${created.body.id}`).send({ name: 'Vera 2' }).expect(200),
    );
    expect(seen[0]).toEqual({ hook: 'beforeUpdate', keys: ['name'], virtual: {} });
    expect(Object.hasOwn(seen[0]?.virtual ?? {}, 'secret')).toBe(false);

    seen.length = 0;
    expectNoMarker(
      await root().patch(`${VAULTS}/${created.body.id}`).send({ secret: MARKER }).expect(200),
    );
    expect(seen[0]).toEqual({ hook: 'beforeUpdate', keys: [], virtual: { secret: MARKER } });
  });

  it('a client-only confirmation (key outside input) never reaches the hooks', async () => {
    // `confirm: true` without the key in the input schema: a client-side check only; the server
    // treats `secretConfirmation` as an unknown key (dropped like any key outside input).
    const res = await root()
      .post(VAULTS)
      .send({ name: 'Vera', email: 'vera@example.com', secret: MARKER, secretConfirmation: 'x' })
      .expect(201);
    expectNoMarker(res);
    expect(seen[0]).toEqual({
      hook: 'beforeCreate',
      keys: ['name', 'email'],
      virtual: { secret: MARKER },
    });
  });

  it('a hook that returns a virtual key: it is stripped before Prisma (201, never 500)', async () => {
    const res = await root()
      .post(VAULTS)
      .send({ name: 'Vera', email: 'vera@example.com', secret: SMUGGLE })
      .expect(201);
    expectNoMarker(res);
  });

  it('a hook that throws: generic 500, rolled back, nothing echoed nor logged', async () => {
    const res = await root()
      .post(VAULTS)
      .send({ name: 'Vera', email: 'vera@example.com', secret: THROW })
      .expect(500);
    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
      code: 'internal',
    });
    expectNoMarker(res);
    expect(await prisma.customer.count({ where: { email: 'vera@example.com' } })).toBe(0);
    // The collector works: the failure was logged (without the marker, checked in afterEach).
    expect(logger.lines.join('\n')).toContain('Vault hook failed');

    expectNoMarker(await root().patch(`${VAULTS}/1`).send({ secret: THROW }).expect(500));
  });

  it('policy.fields: a denied virtual field is dropped before validation and hooks', async () => {
    const res = await as('nosecret')
      .post(VAULTS)
      .send({ name: 'Vera', email: 'vera@example.com', secret: MARKER })
      .expect(201);
    expectNoMarker(res);
    expect(res.body.$abilities.fields).toEqual({ secret: false });
    expect(seen[0]).toEqual({ hook: 'beforeCreate', keys: ['name', 'email'], virtual: {} });

    seen.length = 0;
    // Even an invalid value is ignored: it never gets to validation.
    await as('nosecret').patch(`${VAULTS}/1`).send({ secret: 'x' }).expect(200);
    expect(seen[0]).toEqual({ hook: 'beforeUpdate', keys: [], virtual: {} });
  });

  it('422: the body has messages only, never the submitted virtual value', async () => {
    const res = await root()
      .post(VAULTS)
      .send({ name: 'V', email: 'vera@example.com', secret: MARKER })
      .expect(422);
    expect(Object.keys(res.body.errors)).toEqual(['name']);
    expectNoMarker(res);
    const tooLong = await root()
      .post(VAULTS)
      .send({ name: 'Vera', email: 'vera@example.com', secret: MARKER.repeat(5) })
      .expect(422);
    expect(Object.keys(tooLong.body.errors)).toEqual(['secret']);
    expectNoMarker(tooLong);
    expect(seen).toEqual([]);
  });

  it('a unique-style database error (P2002 mapping) never echoes it', async () => {
    // Customer.email is unique: the Prisma error mapping must not carry the request data.
    const res = await root()
      .post(VAULTS)
      .send({ name: 'Ada 2', email: 'ada@example.com', secret: MARKER })
      .expect(422);
    expect(res.body.code).toBe('unique');
    expectNoMarker(res);
  });

  it('no read path returns it: list, get, getMany, options, relation manager, global search, _me', async () => {
    const { body } = await root()
      .post(VAULTS)
      .send({ name: 'Vera', email: 'vera@example.com', secret: MARKER })
      .expect(201);
    const order = await root()
      .post(VAULT_ORDERS)
      .send({ reference: 'ORD-V1', customerId: body.id, total: '1.00', pin: MARKER })
      .expect(201);
    expectNoMarker(order);
    expect(seen.at(-1)).toEqual({
      hook: 'order:beforeCreate',
      keys: ['reference', 'customerId', 'total'],
      virtual: { pin: MARKER },
    });

    const reads = [
      root().get(VAULTS),
      root().get(`${VAULTS}/${body.id}`),
      root()
        .get(VAULTS)
        .query({ filters: filtersParam([{ field: 'id', operator: 'in', value: [body.id] }]) }),
      root().get(VAULTS).query({ search: 'Vera' }),
      root().get(VAULT_ORDERS),
      root().get(`${VAULT_ORDERS}/${order.body.id}`),
      root().get(`${VAULT_ORDERS}/options/customer`).query({ search: 'Vera' }),
      root()
        .get(`${VAULT_ORDERS}/options/customer`)
        .query({ ids: String(body.id) }),
      root().get(`${VAULTS}/${body.id}/relations/orders`),
      root().get(`${API}/_search`).query({ q: 'Vera' }),
      root().get(`${API}/_me`),
    ];
    for (const read of reads) {
      const res = await read.expect(200);
      expectNoMarker(res);
      // `$abilities.fields` may say whether `secret` is writable (a permission), never its value.
      expect(res.text.replace(/"fields":\{[^}]*\}/g, '')).not.toMatch(/"(secret|pin)"\s*:/);
    }
    const search = await root().get(`${API}/_search`).query({ q: 'Vera' }).expect(200);
    expect(JSON.stringify(search.body)).toContain('Vera');
  });

  it('virtual names are never filterable, sortable, searchable nor options (400 / 404)', async () => {
    for (const [url, field] of [
      [VAULTS, 'secret'],
      [VAULT_ORDERS, 'pin'],
    ] as const) {
      await root()
        .get(url)
        .query({ filters: filtersParam([{ field, operator: 'eq', value: MARKER }]) })
        .expect(400);
      await root().get(url).query({ sort: field }).expect(400);
      await root()
        .get(url)
        .query({ [field]: MARKER })
        .expect(400);
      await root().get(`${url}/options/${field}`).expect(404);
    }
    await root()
      .get(`${VAULTS}/1/relations/orders`)
      .query({ filters: filtersParam([{ field: 'pin', operator: 'eq', value: MARKER }]) })
      .expect(400);
    await root().get(`${VAULTS}/1/relations/orders`).query({ sort: 'pin' }).expect(400);
  });

  it('action forms: a virtual-only form works; confirmation checked then dropped', async () => {
    const mismatch = await root()
      .post(`${VAULTS}/actions/rotate`)
      .send({ id: 1, data: { secret: MARKER, secretAgain: OTHER } })
      .expect(422);
    expect(mismatch.body.errors).toEqual({ 'data.secretAgain': ['Passwords do not match'] });
    expectNoMarker(mismatch);
    expectNoMarker(mismatch, OTHER);
    expect(actionData).toEqual([]);

    const ok = await root()
      .post(`${VAULTS}/actions/rotate`)
      .send({ id: 1, data: { secret: MARKER, secretAgain: MARKER } })
      .expect(200);
    expectNoMarker(ok);
    expect(ok.body).toMatchObject({ count: 1, notification: { title: 'Rotated' } });
    // The handler gets the password, never the confirmation.
    expect(actionData).toEqual([{ secret: MARKER }]);

    const bulk = await root()
      .post(`${VAULTS}/actions/rotateMany`)
      .send({ ids: [1, 2], data: { secret: MARKER } })
      .expect(200);
    expectNoMarker(bulk);
    // One handler call for the batch, with the virtual-only form data.
    expect(actionData).toEqual([{ secret: MARKER }, { secret: MARKER }]);
  });
});
