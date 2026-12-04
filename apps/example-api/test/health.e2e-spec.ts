import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import type { HealthResponse } from '../src/health/health.controller.js';

describe('GET /api/health (fila_test)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('answers ok with data from the database', async () => {
    expect(process.env.DATABASE_URL).toMatch(/\/fila_test(_[a-z0-9]+)?(\?|$)/);
    const res = await request(app.getHttpServer()).get('/api/health').expect(200);
    const body = res.body as HealthResponse;
    expect(body.status).toBe('ok');
    expect(body.database.connected).toBe(true);
    expect(body.database.counts).toEqual({
      users: expect.any(Number),
      customers: expect.any(Number),
      products: expect.any(Number),
      orders: expect.any(Number),
    });
    expect(body.fila).toEqual({ version: expect.any(String), path: 'admin' });
  });

  it('is served under the /api prefix only', async () => {
    await request(app.getHttpServer()).get('/health').expect(404);
  });
});
