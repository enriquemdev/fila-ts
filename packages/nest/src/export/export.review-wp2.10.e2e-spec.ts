/**
 * Independent review of WP2.10 (CSV export), see docs/reviews/wp2.10.md. Real Postgres (the
 * integration fixture of `src/query/integration`), a real HTTP server, tiny keyset batches.
 *
 * - A test with a finding id in its name reproduced that finding as `it.fails(...)`; the fix lane
 *   flipped it to `it(...)` (see "Fixes (wp/2.10)" in the review).
 * - `it(...)` pins what the review attacked and found correct.
 *
 * Rows live under teams named `RV210-…` and the resource is scoped to them; this file removes its
 * own rows and restores the column type it changes (S2).
 */
import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { defineResource, type ModelMetadata } from '@fila-ts/core';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FilaModule } from '../fila.module.ts';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { connect, type FixtureClient, generatedMetadata } from '../query/integration/db.ts';
import { DB_SCHEMA } from '../query/integration/global-setup.ts';
import { people, teams } from '../query/test/fixtures.ts';
import type { FilaExportEvent } from './export.types.ts';

const TEAM = 'RV210-A';

/** `people` with `status` and `seenAt` sortable (and the id exported first, to compare orders). */
const reviewPeople = defineResource('review-people', {
  model: 'Person',
  recordTitle: 'name',
  schema: people.schema,
  input: people.input,
  relations: people.relations,
  table: {
    columns: [
      { type: 'text', field: 'id', sortable: true },
      { type: 'text', field: 'name', sortable: true },
      { type: 'badge', field: 'status', sortable: true },
      { type: 'datetime', field: 'seenAt', sortable: true },
    ],
    defaultSort: [{ field: 'name', order: 'asc' }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

let prisma: FixtureClient;
let metadata: ModelMetadata;
let teamId: number;
const events: FilaExportEvent[] = [];
const apps: INestApplication[] = [];

async function sql(text: string, values: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.FILA_IT_DATABASE_URL });
  await client.connect();
  try {
    await client.query(`SET search_path TO "${DB_SCHEMA}"`);
    await client.query(text, values);
  } finally {
    await client.end();
  }
}

/** An app over `metadata` with export batches of `batchSize` rows. */
async function createApp(meta: ModelMetadata, batchSize: number): Promise<string> {
  const server = defineResourceServer(reviewPeople, {
    scope: () => ({ team: { name: TEAM } }),
    export: { maxRows: 1000, columns: [{ field: 'id' }, { field: 'status' }, { field: 'seenAt' }] },
  });
  const ref = await Test.createTestingModule({
    imports: [
      FilaModule.forRoot({
        prisma: prisma as never,
        metadata: meta,
        resources: [teams, server],
        getUser: () => ({ id: 'u' }),
        export: { batchSize, onExport: (event) => void events.push(event) },
      }),
    ],
  }).compile();
  const app = ref.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  apps.push(app);
  const { port } = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${port}/admin/review-people`;
}

/** Ids of the list (every page) and of the export, for one query string. */
async function listAndExport(base: string, query: string) {
  const list = await fetch(`${base}?perPage=100&${query}`);
  expect(list.status).toBe(200);
  const body = (await list.json()) as { data: { id: number }[]; total: number };
  events.length = 0;
  let status = 0;
  let text = '';
  try {
    const csv = await fetch(`${base}/export/csv?${query}`);
    status = csv.status;
    text = await csv.text();
  } catch {
    // An aborted response (error after the headers) rejects while reading the body.
    status = -1;
  }
  const exported = text
    .replace(/^﻿/, '')
    .split('\r\n')
    .slice(1, -1)
    .map((line) => Number(line.split(',')[0]));
  return { list: body.data.map((row) => row.id), total: body.total, status, exported };
}

beforeAll(async () => {
  ({ prisma } = await connect());
  metadata = await generatedMetadata();
  teamId = (await prisma.team.create({ data: { name: TEAM, code: 'rv' } })).id as number;
  // 12 rows: statuses blocked/active/null interleaved, so every batch of 4 crosses enum values.
  const statuses = ['blocked', 'active', null, 'active', 'blocked', 'active'] as const;
  await prisma.person.createMany({
    data: Array.from({ length: 12 }, (_, i) => ({
      name: `R-${String(i).padStart(2, '0')}`,
      status: statuses[i % statuses.length],
      teamId,
    })),
  });
});

afterAll(async () => {
  for (const app of apps) await app.close();
  const raw = prisma as unknown as {
    person: { deleteMany(args: unknown): Promise<unknown> };
    team: { deleteMany(args: unknown): Promise<unknown> };
  };
  if (teamId !== undefined) {
    await raw.person.deleteMany({ where: { teamId } });
    await raw.team.deleteMany({ where: { id: teamId } });
  }
  // S2 changes the column's precision; give the fixture its Prisma default back.
  await sql('ALTER TABLE "Person" ALTER COLUMN "seenAt" TYPE TIMESTAMP(3)');
  await prisma?.$disconnect();
});

describe('review WP2.10 · keyset on enums (S1)', () => {
  it('control: with the schema order equal to Postgres’ order, sort=status matches the list', async () => {
    const base = await createApp(metadata, 4);
    for (const query of ['sort=status', 'sort=-status']) {
      const { list, total, status, exported } = await listAndExport(base, query);
      expect(total).toBe(12);
      expect(status).toBe(200);
      expect(exported).toEqual(list);
    }
  });

  // S1: `compareAfter` compares enums by the order of the Prisma schema (`metadata.enums`), while
  // `ORDER BY` uses Postgres' order (`pg_enum.enumsortorder`). They drift apart as soon as an enum
  // value is added anywhere but at the end (Prisma emits `ALTER TYPE … ADD VALUE 'x'`, which
  // appends) or the schema's values are reordered (an empty migration). Reproduced here by the
  // metadata a reordered `enum PersonStatus { blocked active }` would generate: the database still
  // sorts `active < blocked`. Rows go missing (or repeat) across batches, in a file that looks
  // complete.
  it('S1: sort=status exports the list’s rows when the schema enum order differs from Postgres', async () => {
    const values = metadata.enums.PersonStatus;
    expect(values).toEqual(['active', 'blocked']);
    const drifted: ModelMetadata = {
      ...metadata,
      enums: { ...metadata.enums, PersonStatus: [...(values ?? [])].reverse() },
    };
    const base = await createApp(drifted, 4);
    for (const query of ['sort=status', 'sort=-status']) {
      const { list, status, exported } = await listAndExport(base, query);
      expect(status).toBe(200);
      expect(exported).toEqual(list);
    }
  });
});

describe('review WP2.10 · keyset on sub-millisecond timestamps (S2)', () => {
  let base: string;
  beforeAll(async () => {
    // `@db.Timestamp` / `@db.Timestamptz` without a precision (and `db pull` of a `timestamptz`
    // column) is microseconds; Prisma reads it into a JS Date (milliseconds).
    await sql('ALTER TABLE "Person" ALTER COLUMN "seenAt" TYPE TIMESTAMP(6)');
    await sql(
      `UPDATE "Person" SET "seenAt" = TIMESTAMP '2026-03-02 10:00:00' + ("id" % 5) * INTERVAL '1 millisecond' + ("id" % 7 + 1) * INTERVAL '1 microsecond' WHERE "teamId" = $1`,
      [teamId],
    );
    base = await createApp(metadata, 4);
  });

  // S2: the cursor of the next batch is the last row's `seenAt` truncated to milliseconds, so
  // `seenAt > cursor` is true again for that row (asc: duplicates) and `seenAt < cursor` is false
  // for the rows of the same millisecond that follow it (desc: missing rows).
  it('S2: sort=seenAt exports each row once, like the list (microsecond column)', async () => {
    const { list, status, exported } = await listAndExport(base, 'sort=seenAt');
    expect(status).toBe(200);
    expect(exported).toEqual(list);
  });

  it('S2: sort=-seenAt exports every row of the list (microsecond column)', async () => {
    const { list, status, exported } = await listAndExport(base, 'sort=-seenAt');
    expect(status).toBe(200);
    expect(exported).toEqual(list);
  });

  // S2 (worse case): rows written by one statement or transaction share `now()` to the
  // microsecond. With a batch of rows on the same instant the cursor never moves past them: the
  // same batch comes back until the row cap aborts the response (`failed`).
  it('S2: rows that share one microsecond instant still export (no loop until the cap)', async () => {
    await sql(
      `UPDATE "Person" SET "seenAt" = TIMESTAMP '2026-03-02 11:00:00.000123' WHERE "teamId" = $1`,
      [teamId],
    );
    const { list, status, exported } = await listAndExport(base, 'sort=seenAt');
    expect(events.map((event) => event.outcome)).toEqual(['completed']);
    expect(status).toBe(200);
    expect(exported).toEqual(list);
  });
});
