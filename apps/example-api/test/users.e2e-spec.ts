/**
 * The 4th resource (WP1.7): `users` is only a shared definition in @fila-ts/example-resources; the
 * API gets its endpoints from FilaModule with no code of its own.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { filtersParam } from './fila-fixtures.js';

const BASE = '/api/admin/users';

describe('FilaModule: users (fila_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(ref.createNestApplication<INestApplication<App>>());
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
        { name: 'Cy Editor', email: 'cy@example.org' },
      ],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lists with search, the role filter and the default sort (name asc)', async () => {
    const all = await http().get(BASE).expect(200);
    expect(all.body.total).toBe(3);
    expect(all.body.data[0]).toEqual({
      id: 1,
      name: 'Ada Admin',
      email: 'ada@example.com',
      role: 'admin',
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });

    const editors = await http()
      .get(BASE)
      .query({ filters: filtersParam([{ field: 'role', operator: 'eq', value: 'editor' }]) })
      .expect(200);
    expect(editors.body.data.map((u: { name: string }) => u.name)).toEqual([
      'Bob Editor',
      'Cy Editor',
    ]);
    expect((await http().get(BASE).query({ search: 'EXAMPLE.ORG' }).expect(200)).body.total).toBe(
      1,
    );
    await http()
      .get(BASE)
      .query({ filters: filtersParam([{ field: 'email', operator: 'eq', value: 'x' }]) })
      .expect(400);
  });

  it('creates, updates and deletes; a duplicate email is a 422 under the field', async () => {
    const created = await http()
      .post(BASE)
      .send({ name: ' Dee ', email: ' Dee@Example.com ' })
      .expect(201);
    expect(created.body).toMatchObject({ name: 'Dee', email: 'dee@example.com', role: 'editor' });

    const dup = await http().post(BASE).send({ name: 'Dup', email: 'ADA@example.com' }).expect(422);
    expect(dup.body).toMatchObject({ code: 'unique', errors: { email: [expect.any(String)] } });

    const id = created.body.id as number;
    await http().patch(`${BASE}/${id}`).send({ role: 'admin' }).expect(200);
    expect((await http().get(`${BASE}/${id}`).expect(200)).body.role).toBe('admin');
    await http().patch(`${BASE}/${id}`).send({ role: 'root' }).expect(422);
    await http().delete(`${BASE}/${id}`).expect(200);
    await http().get(`${BASE}/${id}`).expect(404);
  });
});
