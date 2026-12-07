/**
 * A unique violation only names the resource's own writable fields (docs/protocol.md §9; Gate F1,
 * Gemini I2; WP1.2 N2): one raised by a hook on another model, or on a column the resource does not
 * expose, is a generic `_form` error and never reveals a column.
 */
import { customers, orders } from '@fila-ts/example-resources';
import { defineResourceServer, FilaExceptionFilter, FilaModule } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';
import { Module } from '@nestjs/common';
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
import { seedFila } from './fila-fixtures.js';

// `beforeCreate` of an order also writes a customer with a taken email (a P2002 on Customer.email).
const orderServer = defineResourceServer(orders, {
  actions: orderActions,
  hooks: {
    beforeCreate: async (data, { tx }) => {
      if (data.reference === 'ORD-HOOK') {
        await tx.customer.create({ data: { name: 'Dup', email: 'ada@example.com' } });
      }
      return data;
    },
  },
});

@Module({
  imports: [
    PrismaModule,
    FilaModule.forRootAsync({
      resources: [customers, orderServer],
      metadata: filaMetadata,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => ({
        prisma,
        getUser: () => ({ id: 'u', role: 'admin' as const }),
      }),
    }),
  ],
  providers: [{ provide: APP_FILTER, useExisting: FilaExceptionFilter }],
})
class TestModule {}

describe('P2002 scoped to the resource', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [TestModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
    await app.init();
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    await seedFila(prisma);
  });
  afterAll(async () => {
    await app?.close();
  });
  const http = () => request(app.getHttpServer());

  it("the resource's own unique field is named", async () => {
    const res = await http()
      .post('/api/admin/customers')
      .send({ name: 'Ada 2', email: 'ada@example.com' })
      .expect(422);
    expect(res.body).toMatchObject({
      code: 'unique',
      errors: { email: ['Has already been taken'] },
    });
  });

  it("a hook's unique violation on another model is _form, not another model's column", async () => {
    const res = await http()
      .post('/api/admin/orders')
      .send({ reference: 'ORD-HOOK', customerId: 1, total: '1.00' })
      .expect(422);
    expect(res.body).toEqual({
      statusCode: 422,
      code: 'unique',
      message: 'Validation failed',
      errors: { _form: ['Has already been taken'] },
    });
  });
});
