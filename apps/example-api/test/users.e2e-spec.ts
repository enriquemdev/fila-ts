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
      avatar: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      $abilities: { view: true, update: true, delete: true, actions: { setPassword: true } },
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

  it('answers "Name/Email is required" for a body without them (WP1.7 review I2)', async () => {
    const res = await http().post(BASE).send({}).expect(422);
    expect(res.body.errors).toEqual({
      name: ['Name is required'],
      email: ['Email is required'],
    });
  });

  it('PATCH {} or a partial PATCH keeps the stored role (no reset to the default)', async () => {
    const admin = (await http().get(`${BASE}/1`).expect(200)).body;
    expect(admin.role).toBe('admin');

    const empty = await http().patch(`${BASE}/1`).send({}).expect(200);
    expect(empty.body).toMatchObject({ id: 1, name: 'Ada Admin', role: 'admin' });

    const renamed = await http().patch(`${BASE}/1`).send({ name: 'Ada Renamed' }).expect(200);
    expect(renamed.body).toMatchObject({ name: 'Ada Renamed', role: 'admin' });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: 1 } })).role).toBe('admin');
  });

  it('drops fields outside `input` on POST and PATCH (mass assignment)', async () => {
    const extra = {
      id: 999,
      passwordHash: 'x',
      apiToken: 'y',
      createdAt: '2001-01-01T00:00:00.000Z',
      updatedAt: '2001-01-01T00:00:00.000Z',
    };
    const created = await http()
      .post(BASE)
      .send({ name: 'Eve', email: 'eve@example.com', ...extra })
      .expect(201);
    expect(Object.keys(created.body).sort()).toEqual(
      ['$abilities', 'avatar', 'createdAt', 'email', 'id', 'name', 'role', 'updatedAt'].sort(),
    );
    expect(created.body.id).not.toBe(999);
    expect(created.body.createdAt).not.toBe(extra.createdAt);

    const patched = await http()
      .patch(`${BASE}/${created.body.id}`)
      .send({ name: 'Eve 2', ...extra })
      .expect(200);
    expect(patched.body).toMatchObject({ id: created.body.id, name: 'Eve 2' });
    expect(patched.body.createdAt).toBe(created.body.createdAt);
    expect(await prisma.user.count({ where: { id: 999 } })).toBe(0);
  });

  it('PATCH with a duplicate email (any case) is a 422 under the field and changes nothing', async () => {
    const res = await http().patch(`${BASE}/2`).send({ email: 'ADA@example.com' }).expect(422);
    expect(res.body).toMatchObject({ code: 'unique', errors: { email: [expect.any(String)] } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: 2 } })).email).toBe(
      'bob@example.com',
    );
  });

  it.each(['007', 'abc', '-1', '1.5', '0x2', '2147483648'])(
    'a malformed id (%s) is a 404 on GET, PATCH and DELETE',
    async (id) => {
      await http().get(`${BASE}/${id}`).expect(404);
      await http().patch(`${BASE}/${id}`).send({ name: 'Ghost' }).expect(404);
      await http().delete(`${BASE}/${id}`).expect(404);
    },
  );

  it.each([['role'], ['-updatedAt'], ['id,passwordHash']])(
    'sorting by %s is a 400 (only the declared sortable columns)',
    async (sort) => {
      const res = await http().get(BASE).query({ sort }).expect(400);
      expect(res.body).toMatchObject({ statusCode: 400, code: 'invalid_query' });
    },
  );

  it('rejects filters on fields that are not declared filterable', async () => {
    for (const field of ['passwordHash', 'createdAt', 'id']) {
      await http()
        .get(BASE)
        .query({ filters: filtersParam([{ field, operator: 'eq', value: 'x' }]) })
        .expect(400);
    }
  });

  it('has no relations: options/:relation is a 404', async () => {
    await http().get(`${BASE}/options/role`).expect(404);
    await http().get(`${BASE}/options/passwordHash`).expect(404);
  });

  it('bulk/delete removes the given ids and rejects invalid payloads', async () => {
    const res = await http()
      .post(`${BASE}/bulk/delete`)
      .send({ ids: [2, 3, 999] })
      .expect(200);
    expect(res.body).toEqual({ count: 2 });
    expect(await prisma.user.count()).toBe(1);

    expect(
      (await http().post(`${BASE}/bulk/delete`).send({ ids: [] }).expect(422)).body.errors,
    ).toEqual({ ids: ['Select at least one record'] });
    await http()
      .post(`${BASE}/bulk/delete`)
      .send({ ids: ['x'] })
      .expect(422);
    await http()
      .post(`${BASE}/bulk/delete`)
      .send({ ids: [1], extra: true })
      .expect(422);
    expect(await prisma.user.count()).toBe(1);
  });
});
