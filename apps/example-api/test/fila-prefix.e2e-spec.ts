/**
 * The global FilaExceptionFilter only answers with the protocol body under the real admin prefix
 * (WP1.2 review I4): not on lookalike routes of other controllers, and with `path: ''` not on the
 * whole app.
 */
import { products } from '@fila-ts/example-resources';
import { FilaExceptionFilter, FilaModule } from '@fila-ts/nest';
import { Controller, Get, type INestApplication, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/** Not part of fila: its path merely contains `/admin/`. */
@Controller('users/admin')
class DecoyController {
  @Get('fail')
  fail(): never {
    throw new Error('decoy failure');
  }
}

@Controller('status')
class StatusController {
  @Get('fail')
  fail(): never {
    throw new Error('status failure');
  }
}

const NEST_404 = (path: string) => ({
  statusCode: 404,
  message: `Cannot GET ${path}`,
  error: 'Not Found',
});
const NEST_500 = { statusCode: 500, message: 'Internal server error' };

describe('FilaExceptionFilter scope: path "admin" (AppModule)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [DecoyController],
    }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });
  const http = () => request(app.getHttpServer());

  it('does not take routes that only contain /admin/ in a later segment', async () => {
    const unknown = await http().get('/api/users/admin/profile').expect(404);
    expect(unknown.body).toEqual(NEST_404('/api/users/admin/profile'));
    const failure = await http().get('/api/users/admin/fail').expect(500);
    expect(failure.body).toEqual(NEST_500);
  });

  it('still answers unknown routes under the real prefix, also percent-encoded', async () => {
    for (const path of ['/api/admin/nope', '/api/%61dmin/nope', '/api/ADMIN/nope']) {
      const res = await http().get(path).expect(404);
      expect(res.body).toMatchObject({ statusCode: 404, code: 'not_found' });
    }
  });

  it('requires the global prefix before the admin path', async () => {
    const res = await http().get('/admin/nope').expect(404);
    expect(res.body.code).toBeUndefined();
  });
});

describe('FilaExceptionFilter scope: path "" (resources at the root of the global prefix)', () => {
  let app: INestApplication<App>;

  @Module({
    imports: [
      PrismaModule,
      FilaModule.forRootAsync({
        path: '',
        resources: [products],
        metadata: filaMetadata,
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) => ({
          prisma,
          getUser: () => ({ id: 'u', role: 'admin' as const }),
        }),
      }),
    ],
    controllers: [StatusController],
    providers: [{ provide: APP_FILTER, useExisting: FilaExceptionFilter }],
  })
  class RootModule {}

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [RootModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });
  const http = () => request(app.getHttpServer());

  it('does not capture the rest of the app', async () => {
    const unknown = await http().get('/api/nope').expect(404);
    expect(unknown.body).toEqual(NEST_404('/api/nope'));
    const failure = await http().get('/api/status/fail').expect(500);
    expect(failure.body).toEqual(NEST_500);
  });

  it('answers the protocol body under the resources', async () => {
    const res = await http().get('/api/products/nope/deeper').expect(404);
    expect(res.body).toMatchObject({ statusCode: 404, code: 'not_found' });
    const unknown = await http().get('/api/products/999999').expect(404);
    expect(unknown.body).toMatchObject({ statusCode: 404, code: 'not_found' });
  });
});
