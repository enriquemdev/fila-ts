/**
 * Without a user, everything under the admin prefix answers 401 first (docs/protocol.md §1, §11.1;
 * Gate F1, Gemini I1): an unknown route must not be a 404 (an enumeration oracle for resources), and
 * with `FilaAuthMiddleware` installed a malformed or oversized body is not a 400/413 either.
 */
import { customers, orders, products } from '@fila-ts/example-resources';
import {
  defineResourceServer,
  FilaAuthMiddleware,
  FilaExceptionFilter,
  FilaModule,
} from '@fila-ts/nest';
import {
  type INestApplication,
  Module,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/configure-app.js';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const UNAUTHORIZED = {
  statusCode: 401,
  message: 'Authentication required',
  code: 'unauthorized',
};

let calls = 0;
const getUser = (context: { switchToHttp(): { getRequest(): unknown } }) => {
  calls += 1;
  const headers = (context.switchToHttp().getRequest() as { headers: Record<string, unknown> })
    .headers;
  if (headers['x-user'] === 'unavailable')
    throw new ServiceUnavailableException('Auth provider down');
  if (headers['x-user'] === 'denied') throw new UnauthorizedException('Token expired');
  return typeof headers['x-user'] === 'string'
    ? { id: headers['x-user'], role: 'admin' as const }
    : null;
};

function module(path: string) {
  @Module({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        path,
        resources: [
          customers,
          products,
          defineResourceServer(orders, { controller: false, actions: orderActions }),
        ],
        metadata: filaMetadata,
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) => ({ prisma, getUser }),
      }),
    ],
    providers: [{ provide: APP_FILTER, useExisting: FilaExceptionFilter }],
  })
  class TestModule {}
  return TestModule;
}

async function start(path: string, middleware: boolean): Promise<INestApplication<App>> {
  const ref = await Test.createTestingModule({ imports: [module(path)] }).compile();
  const app = ref.createNestApplication<INestApplication<App>>();
  if (middleware) configureApp(app);
  else app.setGlobalPrefix('api');
  return app.init();
}

const hugeBody = JSON.stringify({ name: 'x'.repeat(200_000) });

describe.each([
  ['guard only', false],
  ['with FilaAuthMiddleware', true],
] as const)('path "admin" (%s)', (_label, middleware) => {
  let app: INestApplication<App>;
  beforeAll(async () => {
    app = await start('admin', middleware);
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    calls = 0;
  });
  const http = () => request(app.getHttpServer());

  it.each([
    ['get', '/api/admin/customers'],
    ['get', '/api/admin/nonexistent-resource'],
    ['get', '/api/admin/customers/1/deeper/than/that'],
    ['get', '/api/admin'],
    ['put', '/api/admin/customers'],
    ['post', '/api/admin/nonexistent-resource'],
    ['delete', '/api/admin/%6Eonexistent'],
  ] as const)('no user: %s %s → 401, known or not', async (method, url) => {
    const res = await http()[method](url).expect(401);
    expect(res.body).toEqual(UNAUTHORIZED);
  });

  it('with a user, an unknown route is a 404 with the protocol body', async () => {
    for (const url of ['/api/admin/nonexistent-resource', '/api/admin/customers/1/deeper']) {
      const res = await http().get(url).set('x-user', 'u').expect(404);
      expect(res.body).toMatchObject({ statusCode: 404, code: 'not_found' });
    }
  });

  it('known routes are untouched, and getUser runs once per request', async () => {
    await http().get('/api/admin/customers').set('x-user', 'u').expect(200);
    expect(calls).toBe(1);
    await http().get('/api/admin/customers').expect(401);
    expect(calls).toBe(2);
  });

  it('does not touch routes outside the prefix', async () => {
    await http().get('/api/other').expect(404);
    await http().get('/other').expect(404);
    expect(calls).toBe(0);
  });

  it(`no user, broken or huge JSON body: ${middleware ? '401' : '400/413 (the parser runs first)'}`, async () => {
    const broken = await http()
      .post('/api/admin/customers')
      .set('content-type', 'application/json')
      .send('{broken');
    const huge = await http()
      .post('/api/admin/customers')
      .set('content-type', 'application/json')
      .send(hugeBody);
    expect([broken.status, huge.status]).toEqual(middleware ? [401, 401] : [400, 413]);
    if (middleware) expect([broken.body, huge.body]).toEqual([UNAUTHORIZED, UNAUTHORIZED]);
  });

  it('an error thrown by getUser keeps the guard-path answer (also through the middleware)', async () => {
    const down = await http().get('/api/admin/customers').set('x-user', 'unavailable').expect(503);
    expect(down.body).toEqual({
      statusCode: 503,
      message: 'Internal server error',
      code: 'internal',
    });
    const denied = await http().get('/api/admin/customers').set('x-user', 'denied').expect(401);
    expect(denied.body).toMatchObject({ statusCode: 401, message: 'Token expired' });
  });

  it('with a user, a malformed body is still a 400', async () => {
    const res = await http()
      .post('/api/admin/customers')
      .set('x-user', 'u')
      .set('content-type', 'application/json')
      .send('{broken')
      .expect(400);
    expect(res.body.message).toBe('Malformed JSON body');
  });
});

describe('path "" (resources at the root of the prefix)', () => {
  let app: INestApplication<App>;
  beforeAll(async () => {
    app = await start('', true);
  });
  afterAll(async () => {
    await app?.close();
  });
  const http = () => request(app.getHttpServer());

  it('no user: 401 under a resource, whatever the route or body', async () => {
    for (const url of ['/api/customers', '/api/customers/1/deeper', '/api/products/nope/x/y']) {
      await http().get(url).expect(401);
    }
    await http()
      .post('/api/customers')
      .set('content-type', 'application/json')
      .send('{broken')
      .expect(401);
  });

  it('leaves the rest of the app alone', async () => {
    const res = await http().get('/api/nope').expect(404);
    expect(res.body.code).toBeUndefined();
  });

  it('the middleware is exported', () => {
    expect(FilaAuthMiddleware).toBeTypeOf('function');
  });
});
