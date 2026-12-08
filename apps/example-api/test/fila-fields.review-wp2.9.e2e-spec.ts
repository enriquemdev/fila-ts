/**
 * Review WP2.9 (docs/reviews/wp2.9.md): attacks on virtual fields, the server-checked password
 * confirmation of a **resource** form (the branch only tests it on actions) and relation options
 * scopes, against a module of its own on `fila_test*`.
 *
 * `it.fails` = a finding (states the expected behaviour, fails today); plain `it` pins behaviour
 * verified as correct during the review.
 */
import { belongsTo, defineResource, intId } from '@fila-ts/core';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request, { type Response } from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { configureApp } from '../src/configure-app.js';
import type { DemoUser } from '../src/fila/demo-user.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { seedFila } from './fila-fixtures.js';

const MARKER = 'Rv29-secret-5d0b';
const OTHER = 'Rv29-other-9e2f';
const API = '/api/admin';

class CapturingLogger implements LoggerService {
  readonly lines: string[] = [];
  private push(...parts: unknown[]) {
    this.lines.push(parts.map((part) => String(part)).join(' '));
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

function expectNoMarker(res: Response, marker = MARKER): void {
  expect(res.text ?? '').not.toContain(marker);
  expect(JSON.stringify(res.headers)).not.toContain(marker);
}

const SECRET = z.string().min(8, 'Secret must have at least 8 characters').max(64);

/** A resource form with a server-checked confirmation (`confirm.name` in `input`, virtual). */
const lockers = defineResource('lockers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    deletedAt: z.iso.datetime().nullable(),
  }),
  input: z.object({
    name: z.string().trim().min(2),
    email: z.email(),
    secret: SECRET.optional(),
    secretAgain: z.string().optional(),
    // Only writable when the name is "Vault": a form rule (`visible`), enforced by the server.
    pin: SECRET.optional(),
  }),
  virtual: ['secret', 'secretAgain', 'pin'],
  softDeletes: true,
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name'] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
      { type: 'password', name: 'secret', confirm: { name: 'secretAgain' } },
      { type: 'password', name: 'pin', visible: ({ get }) => get('name') === 'Vault' },
    ],
  },
});

/** `Order` with a `replace` options scope that returns `undefined` for the user `wide`. */
const tickets = defineResource('tickets', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    customerId: z.number().int(),
    total: z.string(),
  }),
  input: z.object({
    reference: z.string().trim().min(3),
    customerId: intId().schema,
    total: z.string().regex(/^\d+(\.\d{1,2})?$/),
  }),
  relations: {
    customer: belongsTo(() => lockers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: { columns: [{ type: 'text', field: 'reference' }], search: ['reference'] },
});

interface Seen {
  readonly hook: string;
  readonly keys: readonly string[];
  readonly virtual: Readonly<Record<string, unknown>>;
}
const seen: Seen[] = [];

type U = DemoUser & { readonly tenant?: string };

const lockerServer = defineResourceServer<typeof lockers, U, Prisma.CustomerWhereInput>(lockers, {
  // "Tenant" scope: a user only sees customers whose email ends with their tenant domain.
  scope: ({ user }) => ({ email: { endsWith: `@${user.tenant ?? 'example.com'}` } }),
  hooks: {
    beforeCreate(data, { virtual }) {
      seen.push({ hook: 'beforeCreate', keys: Object.keys(data), virtual });
      return data;
    },
    beforeUpdate(data, { virtual }) {
      seen.push({ hook: 'beforeUpdate', keys: Object.keys(data), virtual });
      return data;
    },
  },
});

const ticketServer = defineResourceServer<typeof tickets, U>(tickets, {
  relations: {
    customer: {
      // The host meant "users with `wide` may pick any customer *of their tenant*", but in
      // `replace` mode `undefined` is "no restriction at all" (§19.3).
      scope: ({ user }) => (user.id === 'wide' ? undefined : { name: { not: 'Cy Twombly' } }),
      targetScope: 'replace',
    },
  },
});

describe('review WP2.9: virtual fields and relation scope (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const logger = new CapturingLogger();
  const as = (user: string, tenant = 'example.com') => {
    const agent = request(app.getHttpServer());
    const set = <T extends { set(k: string, v: string): T }>(r: T) =>
      r.set('x-user', user).set('x-tenant', tenant);
    return {
      get: (url: string) => set(agent.get(url)),
      post: (url: string) => set(agent.post(url).type('json')),
      patch: (url: string) => set(agent.patch(url).type('json')),
    };
  };

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [
        PrismaModule,
        FilaModule.forRootAsync({
          resources: [lockerServer, ticketServer],
          metadata: filaMetadata,
          inject: [PrismaService],
          useFactory: (client: PrismaService) => ({
            prisma: client,
            getUser: (context) => {
              const headers = context
                .switchToHttp()
                .getRequest<{ headers: Record<string, unknown> }>().headers;
              const id = headers['x-user'];
              const tenant = headers['x-tenant'];
              return typeof id === 'string'
                ? {
                    id,
                    role: 'admin' as const,
                    ...(typeof tenant === 'string' ? { tenant } : {}),
                  }
                : null;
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
  });

  afterEach(() => {
    expect(logger.lines.join('\n')).not.toContain(MARKER);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('server-checked confirmation on a resource form (§19.2)', () => {
    const LOCKERS = `${API}/lockers`;
    const body = { name: 'Vera', email: 'vera@example.com' };

    it('pinned: mismatch, missing or confirmation-only on create → 422, nothing reaches hooks', async () => {
      for (const extra of [
        { secret: MARKER, secretAgain: OTHER },
        { secret: MARKER },
        { secret: MARKER, secretAgain: null },
        { secret: MARKER, secretAgain: [MARKER] },
      ]) {
        const res = await as('root')
          .post(LOCKERS)
          .send({ ...body, ...extra })
          .expect(422);
        expect(res.body.errors.secretAgain).toEqual(
          expect.arrayContaining(['Passwords do not match']),
        );
        expectNoMarker(res);
        expectNoMarker(res, OTHER);
      }
      expect(seen).toEqual([]);
    });

    it('pinned: a matching confirmation is checked then dropped (never in virtual or data)', async () => {
      const res = await as('root')
        .post(LOCKERS)
        .send({ ...body, secret: MARKER, secretAgain: MARKER })
        .expect(201);
      expectNoMarker(res);
      expect(seen).toEqual([
        { hook: 'beforeCreate', keys: ['name', 'email'], virtual: { secret: MARKER } },
      ]);
    });

    it('pinned: PATCH — confirmation alone is dropped; password without it is a 422', async () => {
      seen.length = 0;
      await as('root').patch(`${LOCKERS}/1`).send({ secretAgain: MARKER }).expect(200);
      expect(seen).toEqual([{ hook: 'beforeUpdate', keys: [], virtual: {} }]);
      const res = await as('root').patch(`${LOCKERS}/1`).send({ secret: MARKER }).expect(422);
      expect(res.body.errors).toEqual({ secretAgain: ['Passwords do not match'] });
      expectNoMarker(res);
    });
  });

  describe('form rules on a virtual field (§14.2 + §19.1)', () => {
    const LOCKERS = `${API}/lockers`;

    it('pinned: a hidden virtual field is dropped before validation and hooks (create, edit)', async () => {
      await as('root')
        .post(LOCKERS)
        .send({ name: 'Vera', email: 'vera@example.com', pin: MARKER })
        .expect(201);
      expect(seen.at(-1)).toEqual({
        hook: 'beforeCreate',
        keys: ['name', 'email'],
        virtual: {},
      });
      // An invalid hidden value is not even validated.
      await as('root').patch(`${LOCKERS}/1`).send({ pin: 'x' }).expect(200);
      expect(seen.at(-1)).toEqual({ hook: 'beforeUpdate', keys: [], virtual: {} });
      // Visible: validated and delivered.
      await as('root').patch(`${LOCKERS}/1`).send({ name: 'Vault', pin: MARKER }).expect(200);
      expect(seen.at(-1)).toEqual({
        hook: 'beforeUpdate',
        keys: ['name'],
        virtual: { pin: MARKER },
      });
    });
  });

  describe('relation options scope (§19.3)', () => {
    const TICKETS = `${API}/tickets`;

    it('pinned: replace — pickable = the relation scope only; out of it, the same 422', async () => {
      // Target scope (tenant example.com): Ada, Cy. Relation scope: name ≠ Cy → Ada, Bob.
      const options = await as('root').get(`${TICKETS}/options/customer`).expect(200);
      expect(options.body.data.map((o: { label: string }) => o.label)).toEqual([
        'Ada Lovelace',
        'Bob Builder',
      ]);
      for (const customerId of [3, 999]) {
        const res = await as('root')
          .post(TICKETS)
          .send({ reference: 'T-1', customerId, total: '1.00' })
          .expect(422);
        expect(res.body.errors).toEqual({ customerId: ['The selected customer does not exist'] });
      }
      // `?ids=` labels target ∪ relation scope: Cy (target) yes, nothing else.
      const ids = await as('root')
        .get(`${TICKETS}/options/customer`)
        .query({ ids: ['2', '3'] })
        .expect(200);
      expect(ids.body.data).toEqual([
        { value: 2, label: 'Bob Builder' },
        { value: 3, label: 'Cy Twombly' },
      ]);
    });

    // N1 (doc): `replace` drops the target's scope entirely — tenancy included. Bob (tenant
    // example.org) is offered to and accepted for a user of example.com above, and a relation
    // scope that returns `undefined` offers every customer of every tenant. This is what §19.3
    // says ("solo el de la relación", "`undefined` = sin restricción"), but neither §19.3 nor the
    // usage example says that a multi-tenant host must re-add its tenant condition.
    it('N1: replace offers and accepts records of other tenants (Bob, and all with undefined)', async () => {
      await as('root')
        .post(TICKETS)
        .send({ reference: 'T-2', customerId: 2, total: '1.00' })
        .expect(201);
      const wide = await as('wide', 'example.org').get(`${TICKETS}/options/customer`).expect(200);
      expect(wide.body.data).toHaveLength(3);
    });

    it('pinned: the scope cannot be widened from the query (400) and a crafted FK body is 422', async () => {
      await as('root')
        .get(`${TICKETS}/options/customer`)
        .query({ search: 'Cy', where: '{}' })
        .expect(400);
      await as('root')
        .post(TICKETS)
        .send({ reference: 'T-3', customer: { connect: { id: 3 } }, total: '1.00' })
        .expect(422);
    });
  });
});
