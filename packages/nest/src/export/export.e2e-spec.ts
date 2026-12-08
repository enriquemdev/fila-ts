/**
 * CSV export against real Postgres and a real HTTP server (WP2.10, docs/protocol.md §20.5):
 *
 * - keyset batches give exactly the list's rows and order for every sortable type, with NULLs,
 *   duplicates, enums, booleans, decimals, dates and relation keys, across batch boundaries;
 * - relation columns are read without N+1 (queries per batch, never per row);
 * - 20 000 rows stream with backpressure (a client that stops reading stops the batches), a client
 *   that disconnects stops the loop (`aborted`), and an error after the headers aborts the response
 *   (`failed`, no final chunk).
 *
 * Rows live under teams named `EXP-…` and the resource is scoped to them, so the data of the other
 * integration files never shows up here (and this file removes its own rows).
 */
import 'reflect-metadata';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defineResource, type ModelMetadata } from '@fila-ts/core';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FilaUser } from '../contracts.ts';
import { FilaModule } from '../fila.module.ts';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { connect, type FixtureClient, generatedMetadata } from '../query/integration/db.ts';
import { people, teams } from '../query/test/fixtures.ts';
import type { FilaExportEvent } from './export.types.ts';
import { KeysetSafety } from './keyset-safety.ts';

/** `people` with every column sortable (enums and booleans included) and an id column. */
const exportPeople = defineResource('export-people', {
  model: 'Person',
  recordTitle: 'name',
  schema: people.schema,
  input: people.input,
  relations: people.relations,
  table: {
    columns: [
      { type: 'text', field: 'id', sortable: true },
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'nickname', sortable: true },
      { type: 'badge', field: 'status', sortable: true },
      { type: 'boolean', field: 'active', sortable: true },
      { type: 'number', field: 'score', sortable: true },
      { type: 'number', field: 'big', sortable: true },
      { type: 'money', field: 'balance', currency: 'EUR', sortable: true },
      { type: 'date', field: 'birthday', sortable: true },
      { type: 'datetime', field: 'seenAt', sortable: true },
      { type: 'text', field: 'team.name', sortable: true },
      { type: 'text', field: 'team.code', sortable: true },
    ],
    filters: [{ type: 'text', field: 'name' }],
    search: ['name', 'nickname', 'team.name'],
    defaultSort: [{ field: 'name', order: 'asc' }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

const TEAMS = ['EXP-A', 'EXP-B', 'EXP-C'] as const;
const BIG_TEAM = 'EXP-BIG';
const BIG_ROWS = 20_000;
const STATUSES = [null, 'active', 'blocked'] as const;

let prisma: FixtureClient;
let queries: string[];
let metadata: ModelMetadata;
const teamIds = new Map<string, number>();
const events: FilaExportEvent<FilaUser>[] = [];
/** Makes a cell of the 9th exported row throw (an error after the headers). */
let explodeAt: string | undefined;
/** Runs inside the `completed` audit (N3). */
let onCompleted: (() => Promise<void>) | undefined;

/** Deterministic, with NULLs and duplicates in every column. */
function personRow(i: number): Record<string, unknown> {
  const pick = <T>(values: readonly T[], salt: number) => values[(i * 7 + salt) % values.length];
  return {
    name: `P-${String(i % 23).padStart(2, '0')}`,
    nickname: pick([null, 'x', 'y', 'Z'], 1),
    status: pick(STATUSES, 2),
    active: pick([null, true, false], 3),
    score: pick([null, -1.5, 0, 2.25], 4),
    big: pick([null, -1n, 0n, 9007199254740993n], 5),
    balance: pick([null, '0', '0.10', '-3.5', '12345678901234567890.0000000001'], 6),
    birthday: pick([null, new Date('1815-12-10'), new Date('2026-03-02')], 7),
    seenAt: pick([null, new Date('2026-03-02T10:00:00Z'), new Date('2026-03-02T10:00:00.001Z')], 8),
    teamId: teamIds.get(pick(TEAMS, 9) ?? TEAMS[0]),
  };
}

async function seed(): Promise<void> {
  for (const [name, code] of [
    ['EXP-A', 'a'],
    ['EXP-B', null],
    ['EXP-C', 'c'],
    [BIG_TEAM, 'big'],
  ] as const) {
    teamIds.set(name, (await prisma.team.create({ data: { name, code } })).id as number);
  }
  await prisma.person.createMany({ data: Array.from({ length: 47 }, (_, i) => personRow(i)) });
  const padding = 'x'.repeat(400);
  const teamId = teamIds.get(BIG_TEAM);
  for (let start = 0; start < BIG_ROWS; start += 5000) {
    await prisma.person.createMany({
      data: Array.from({ length: 5000 }, (_, i) => ({
        name: `B-${String(start + i).padStart(5, '0')}-${padding}`,
        teamId,
      })),
    });
  }
}

async function unseed(): Promise<void> {
  const raw = prisma as unknown as {
    person: { deleteMany(args: unknown): Promise<unknown> };
    team: { deleteMany(args: unknown): Promise<unknown> };
  };
  const ids = [...teamIds.values()];
  if (ids.length === 0) return;
  await raw.person.deleteMany({ where: { teamId: { in: ids } } });
  await raw.team.deleteMany({ where: { id: { in: ids } } });
}

/** An app with its own export batch size (the keyset suite wants tiny batches, the stream big ones). */
type Row = Record<string, unknown>;
/** Hooks of the wrapped client (the consistency guards): they see each call and its real result. */
let findManyHook: ((rows: Row[], call: number) => Row[] | Promise<Row[]>) | undefined;
let countHook: ((count: number, call: number) => number | Promise<number>) | undefined;

/** The fixture client with `person.findMany`/`count` going through the hooks above. */
function hookedClient(): unknown {
  let finds = 0;
  let counts = 0;
  const person = new Proxy(prisma.person as object, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (prop === 'findMany') {
        return async (args: unknown) => {
          const rows = (await (value as (a: unknown) => Promise<Row[]>).call(
            target,
            args,
          )) as Row[];
          return findManyHook ? findManyHook(rows, finds++) : rows;
        };
      }
      if (prop === 'count') {
        return async (args: unknown) => {
          const count = await (value as (a: unknown) => Promise<number>).call(target, args);
          return countHook ? countHook(count, counts++) : count;
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(prisma as object, {
    get(target, prop) {
      if (prop === 'person') return person;
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function createApp(
  batchSize: number,
  options: { maxRows?: number; client?: unknown } = {},
): Promise<{ app: INestApplication; base: string }> {
  const server = defineResourceServer(exportPeople, {
    scope: ({ user }) =>
      (user as { id: string }).id === 'big'
        ? { team: { name: BIG_TEAM } }
        : { team: { name: { in: [...TEAMS] } } },
    export: {
      maxRows: options.maxRows ?? 50_000,
      columns: [
        { field: 'id' },
        { field: 'name' },
        { field: 'status' },
        { field: 'balance' },
        {
          field: 'team.name',
          format: (value, record) => {
            if (explodeAt !== undefined && String(record.name).startsWith(explodeAt))
              throw new Error('boom');
            return value as string;
          },
        },
        { field: 'team.code' },
      ],
    },
  });
  const ref = await Test.createTestingModule({
    imports: [
      FilaModule.forRoot({
        prisma: (options.client ?? prisma) as never,
        metadata,
        resources: [teams, server],
        getUser: (context) => {
          const header = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
            .headers['x-user'];
          return typeof header === 'string' ? { id: header } : null;
        },
        export: {
          batchSize,
          onExport: async (event) => {
            events.push(event);
            if (event.outcome === 'completed') await onCompleted?.();
          },
        },
      }),
    ],
  }).compile();
  const app = ref.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, base: `http://127.0.0.1:${port}/admin/export-people` };
}

async function get(url: string, user = 'u') {
  const res = await fetch(url, { headers: { 'x-user': user } });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

/** Rows of a CSV whose cells never hold a comma, quote or line break (enough for the ids). */
const csvIds = (text: string) =>
  text
    .replace(/^\uFEFF/, '')
    .split('\r\n')
    .slice(1, -1)
    .map((line) => Number(line.split(',')[0]));

const personQueries = () =>
  queries.filter((query) => query.includes('"Person"') && !/COUNT\(/i.test(query));

const until = async (check: () => boolean, ms = 5000, every = 10) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, every));
  }
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

beforeAll(async () => {
  ({ prisma, queries } = await connect());
  metadata = await generatedMetadata();
  await seed();
});

afterAll(async () => {
  await unseed();
  await prisma?.$disconnect();
});

beforeEach(() => {
  events.length = 0;
  explodeAt = undefined;
  findManyHook = undefined;
  countHook = undefined;
});

describe('keyset batches (batch size 4)', () => {
  let app: INestApplication;
  let base: string;
  beforeAll(async () => {
    ({ app, base } = await createApp(4));
  });
  afterAll(async () => {
    await app?.close();
  });

  const sorts = [
    '',
    'id',
    '-id',
    'name',
    '-name',
    'nickname',
    '-nickname',
    'status',
    '-status',
    'active',
    '-active',
    'score',
    '-score',
    'big',
    '-big',
    'balance',
    '-balance',
    'birthday',
    '-birthday',
    'seenAt',
    '-seenAt',
    'team.name',
    '-team.name',
    'team.code',
    '-team.code',
    'status,-active,nickname',
    '-team.code,balance,-seenAt',
    'active,status,-big',
  ];

  it.each(sorts)('sort=%s: the same rows in the same order as the list', async (sort) => {
    const query = sort ? `sort=${sort}` : '';
    const list = await fetch(`${base}?perPage=100&${query}`, { headers: { 'x-user': 'u' } });
    expect(list.status).toBe(200);
    const body = (await list.json()) as { data: { id: number }[]; total: number };
    expect(body.total).toBe(47);
    const csv = await get(`${base}/export/csv?${query}`);
    expect(csv.status).toBe(200);
    expect(csvIds(csv.text)).toEqual(body.data.map((row) => row.id));
    expect(events.map((event) => [event.outcome, event.rows])).toEqual([['completed', 47]]);
  });

  it('search and filters narrow the export exactly like the list', async () => {
    for (const query of [
      'search=P-1',
      'search=EXP-B&sort=-balance',
      `filters=${encodeURIComponent(JSON.stringify([{ field: 'name', operator: 'startswith', value: 'P-0' }]))}&sort=status`,
    ]) {
      const list = (await (
        await fetch(`${base}?perPage=100&${query}`, { headers: { 'x-user': 'u' } })
      ).json()) as { data: { id: number }[] };
      expect(list.data.length).toBeGreaterThan(0);
      expect(csvIds((await get(`${base}/export/csv?${query}`)).text), query).toEqual(
        list.data.map((row) => row.id),
      );
    }
  });

  it('formats relation, enum and decimal cells from one query per batch (no N+1)', async () => {
    queries.length = 0;
    const csv = await get(`${base}/export/csv?sort=id`);
    const lines = csv.text.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe('Id,Name,Status,Balance (EUR),Team name,Team code');
    expect(lines).toHaveLength(49);
    const batches = Math.ceil(47 / 4);
    // One count, then one findMany per batch (Prisma may add one query for the relation of each
    // batch): bounded by batches, never by rows.
    const reads = personQueries().length;
    expect(reads).toBeGreaterThanOrEqual(batches);
    expect(queries.length).toBeLessThanOrEqual(1 + 2 * batches);
    expect(csv.text).toContain(',12345678901234567890.00,');
    expect(csv.text).toContain(',-3.50,');
  });
});

describe('streaming 20 000 rows (batch size 500)', () => {
  let app: INestApplication;
  let base: string;
  beforeAll(async () => {
    ({ app, base } = await createApp(500));
  });
  afterAll(async () => {
    await app?.close();
  });

  it('streams every row, chunked, in a bounded number of queries', async () => {
    queries.length = 0;
    const csv = await get(`${base}/export/csv?sort=name`, 'big');
    expect(csv.status).toBe(200);
    expect(csv.headers.get('transfer-encoding')).toBe('chunked');
    expect(csv.headers.get('content-length')).toBeNull();
    const lines = csv.text.split('\r\n');
    expect(lines).toHaveLength(BIG_ROWS + 2);
    expect(lines.at(-1)).toBe('');
    expect(lines[1]).toMatch(/^\d+,B-00000-x+,,,EXP-BIG,big$/);
    expect(lines.at(-2)).toMatch(/^\d+,B-19999-x+,,,EXP-BIG,big$/);
    expect(personQueries().length).toBeLessThanOrEqual(2 * (BIG_ROWS / 500 + 1));
    expect(events.map((event) => [event.outcome, event.rows])).toEqual([['completed', BIG_ROWS]]);
  });

  it('a client that stops reading stops the batches (backpressure); resuming finishes the file', async () => {
    queries.length = 0;
    const url = new URL(`${base}/export/csv?sort=name`);
    let received = 0;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      httpRequest(url, { headers: { 'x-user': 'big' } }, resolve)
        .on('error', reject)
        .end();
    });
    expect(response.statusCode).toBe(200);
    // Not reading: the server may only fill the socket and stream buffers, then it must wait.
    let stalled = -1;
    await until(
      () => {
        const now = personQueries().length;
        const stable = now === stalled;
        stalled = now;
        return stable;
      },
      10_000,
      500,
    );
    // ~10 MB in 40 batches of ~200 KB: buffers hold a handful, never the whole export.
    expect(stalled).toBeLessThan(20);
    await new Promise<void>((resolve, reject) => {
      response.on('data', (chunk: Buffer) => {
        received += chunk.length;
      });
      response.on('end', resolve);
      response.on('error', reject);
    });
    expect(received).toBeGreaterThan(BIG_ROWS * 400);
    expect(personQueries().length).toBeGreaterThan(stalled);
    expect(events.map((event) => [event.outcome, event.rows])).toEqual([['completed', BIG_ROWS]]);
  });

  it('a client that leaves during the completed audit gets one outcome, not two (N3)', async () => {
    const url = new URL(`${base}/export/csv?sort=name`);
    let req: ReturnType<typeof httpRequest> | undefined;
    onCompleted = async () => {
      req?.destroy();
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    try {
      await new Promise<void>((resolve) => {
        req = httpRequest(url, { headers: { 'x-user': 'big' } }, (response) => {
          response.on('error', () => undefined);
          response.resume();
        });
        req.on('error', () => undefined);
        req.on('close', resolve);
        req.end();
      });
      await settle();
      expect(events.map((event) => [event.outcome, event.rows])).toEqual([['completed', BIG_ROWS]]);
    } finally {
      onCompleted = undefined;
    }
  });

  it('a client that disconnects stops the loop: outcome aborted, no more queries', async () => {
    queries.length = 0;
    const url = new URL(`${base}/export/csv?sort=name`);
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(url, { headers: { 'x-user': 'big' } }, (response) => {
        response.once('data', () => {
          req.destroy();
          resolve();
        });
      });
      req.on('error', () => undefined);
      req.on('close', resolve);
      req.end();
      setTimeout(() => reject(new Error('no data')), 5000);
    });
    await until(() => events.length > 0);
    expect(events[0]?.outcome).toBe('aborted');
    expect(events[0]?.rows).toBeLessThan(BIG_ROWS);
    const reads = personQueries().length;
    await settle();
    expect(personQueries().length).toBe(reads);
    expect(reads).toBeLessThan(BIG_ROWS / 500);
  });

  it('an error after the headers aborts the response (no final chunk) and is audited as failed', async () => {
    explodeAt = 'B-01234';
    const url = new URL(`${base}/export/csv?sort=name`);
    const result = await new Promise<{ status?: number; error?: Error; bytes: number }>(
      (resolve) => {
        let bytes = 0;
        httpRequest(url, { headers: { 'x-user': 'big' } }, (response) => {
          response.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
          });
          response.on('end', () => resolve({ status: response.statusCode, bytes }));
          response.on('error', (error) => resolve({ status: response.statusCode, error, bytes }));
        })
          .on('error', (error) => resolve({ error, bytes }))
          .end();
      },
    );
    expect(result.status).toBe(200);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.bytes).toBeGreaterThan(0);
    await until(() => events.length > 0);
    expect(events[0]?.outcome).toBe('failed');
    expect(events[0]?.error).toMatchObject({ message: 'boom' });
    expect(events[0]?.rows).toBe(1000);
  });
});

describe('keyset safety and consistency guards (review WP2.10 S1, S2, N2)', () => {
  /** Reads an export to the end; an aborted response (no final chunk) is `aborted: true`. */
  async function read(base: string, query = 'sort=id') {
    const res = await fetch(`${base}/export/csv?${query}`, { headers: { 'x-user': 'u' } });
    try {
      return { status: res.status, ids: csvIds(await res.text()), aborted: false };
    } catch {
      return { status: res.status, ids: [], aborted: true };
    }
  }

  it('reads the database catalog: enums in Postgres order, timestamps of ms precision, doubles', async () => {
    const safety = new KeysetSafety(prisma, metadata);
    expect(await safety.check('Person', 'status')).toEqual({
      safe: true,
      enumOrder: ['active', 'blocked'],
    });
    expect(await safety.check('Person', 'seenAt')).toEqual({ safe: true });
    expect(await safety.check('Person', 'birthday')).toEqual({ safe: true });
    expect(await safety.check('Person', 'score')).toEqual({ safe: true });
    // No catalog needed: the cursor is exact for strings, integers, decimals, booleans.
    expect(await safety.check('Person', 'balance')).toEqual({ safe: true });
    expect(await safety.check('Person', 'nope')).toMatchObject({ safe: false });
    // A client without raw queries cannot vouch for enums or timestamps: OFFSET batches.
    expect(await new KeysetSafety({}, metadata).check('Person', 'seenAt')).toMatchObject({
      safe: false,
      reason: 'the client cannot read the database catalog',
    });
  });

  it('OFFSET batches (keys the catalog cannot check) give the list’s rows too', async () => {
    const client = new Proxy(prisma as object, {
      get(target, prop) {
        if (prop === '$queryRawUnsafe') return undefined;
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const { app, base } = await createApp(4, { client });
    try {
      for (const query of ['sort=status', 'sort=-seenAt', 'sort=-active,seenAt,status']) {
        const list = (await (
          await fetch(`${base}?perPage=100&${query}`, { headers: { 'x-user': 'u' } })
        ).json()) as { data: { id: number }[] };
        const csv = await read(base, query);
        expect(csv.status, query).toBe(200);
        expect(csv.ids, query).toEqual(list.data.map((row) => row.id));
      }
    } finally {
      await app.close();
    }
  });

  it('rows added between the count and the batches: still every row, once', async () => {
    const { app, base } = await createApp(4, { client: hookedClient() });
    try {
      countHook = async (count, call) => {
        if (call === 0) {
          await prisma.person.createMany({
            data: [
              { name: 'P-late-1', teamId: teamIds.get('EXP-A') },
              { name: 'P-late-2', teamId: teamIds.get('EXP-A') },
            ],
          });
        }
        return count;
      };
      const csv = await read(base);
      expect(csv.status).toBe(200);
      expect(csv.aborted).toBe(false);
      expect(csv.ids).toHaveLength(49);
      expect(new Set(csv.ids).size).toBe(49);
      expect(events.map((event) => [event.outcome, event.rows])).toEqual([['completed', 49]]);
    } finally {
      countHook = undefined;
      await (
        prisma as unknown as { person: { deleteMany(a: unknown): Promise<unknown> } }
      ).person.deleteMany({ where: { name: { startsWith: 'P-late-' } } });
      await app.close();
    }
  });

  it('more rows than the cap appearing mid-export abort the response (failed)', async () => {
    const { app, base } = await createApp(4, { client: hookedClient(), maxRows: 47 });
    try {
      countHook = async (count, call) => {
        if (call === 0) {
          await prisma.person.createMany({
            data: [{ name: 'P-late-3', teamId: teamIds.get('EXP-A') }],
          });
        }
        return count;
      };
      const csv = await read(base);
      expect(csv.status).toBe(200);
      expect(csv.aborted).toBe(true);
      await until(() => events.length > 0);
      expect(events[0]?.outcome).toBe('failed');
      expect(events[0]?.error).toMatchObject({ name: 'ExportLimitError' });
    } finally {
      countHook = undefined;
      await (
        prisma as unknown as { person: { deleteMany(a: unknown): Promise<unknown> } }
      ).person.deleteMany({ where: { name: { startsWith: 'P-late-' } } });
      await app.close();
    }
  });

  it('a batch that repeats a row aborts the response instead of looping or duplicating', async () => {
    const { app, base } = await createApp(4, { client: hookedClient() });
    let previous: Row[] = [];
    findManyHook = (rows, call) => {
      // The third batch comes back as the second one (a cursor that did not move).
      const result = call === 2 ? previous : rows;
      previous = rows;
      return result;
    };
    try {
      const csv = await read(base);
      expect(csv.aborted).toBe(true);
      await until(() => events.length > 0);
      expect(events[0]).toMatchObject({ outcome: 'failed', rows: 8 });
      expect(events[0]?.error).toMatchObject({ name: 'ExportConsistencyError' });
    } finally {
      await app.close();
    }
  });

  it('a file with fewer rows than the database (a skipped row) aborts at the end', async () => {
    const { app, base } = await createApp(4, { client: hookedClient() });
    // The second batch loses a row (as an inexact cursor would): a short batch also ends the loop.
    findManyHook = (rows, call) => (call === 1 ? [rows[0] as Row, ...rows.slice(2)] : rows);
    try {
      const csv = await read(base);
      expect(csv.aborted).toBe(true);
      await until(() => events.length > 0);
      expect(events[0]?.outcome).toBe('failed');
      expect(events[0]?.error).toMatchObject({
        name: 'ExportConsistencyError',
        message: 'Exported 7 rows of export-people but 47 match; the export was stopped',
      });
    } finally {
      await app.close();
    }
  });
});
