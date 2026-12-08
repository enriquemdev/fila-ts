import { ABILITIES_KEY, type AnyResource, belongsTo, defineResource, hasMany } from '@fila-ts/core';
import type { ExecutionContext, HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AnyResourceServer, FilaModuleOptions, PrismaClientLike } from '../contracts.ts';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { buildRegistry } from '../module/registry.ts';
import { setRequestUser } from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import { FilaRelationsService } from './relations.service.ts';

interface User {
  readonly id: number;
  readonly role: 'admin' | 'viewer' | 'blockedParent' | 'blockedTarget';
}

const teams: AnyResource = defineResource('teams', {
  model: 'Team',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), code: z.string().nullable() }),
  input: z.object({ name: z.string(), code: z.string().nullable() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  relationManagers: {
    members: hasMany((): AnyResource => members, { inverse: 'team' }),
  },
});

const members = defineResource('members', {
  model: 'Person',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    nickname: z.string().nullable(),
    teamId: z.number().int(),
  }),
  input: z.object({
    name: z.string(),
    nickname: z.string().nullable(),
    teamId: z.number().int(),
  }),
  relations: {
    team: belongsTo(() => teams, { foreignKey: 'teamId', titleAttribute: 'name' }),
  },
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'nickname' },
    ],
    filters: [{ type: 'text', field: 'nickname' }],
    search: ['name', 'nickname'],
  },
  actions: ({ action }) => ({
    promote: action({ kind: 'row' }),
  }),
});

function makeCall(user: User, url = '/api/admin/teams/1/relations/members'): FilaCall {
  const request = { url, method: 'GET' };
  setRequestUser(request, user);
  return { request, execution: {} as ExecutionContext };
}

async function catchHttp(fn: () => Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await fn();
  } catch (error) {
    const http = error as HttpException;
    return { status: http.getStatus(), body: http.getResponse() };
  }
  throw new Error('Expected HttpException');
}

function setup(
  resources: readonly (AnyResource | AnyResourceServer)[],
  overrides: {
    teamRow?: Record<string, unknown> | null;
    memberRows?: Record<string, unknown>[];
    memberTotal?: number;
    strictPolicies?: boolean;
  } = {},
) {
  const calls = {
    teamFindFirst: vi.fn(async (_args?: unknown) =>
      overrides.teamRow === undefined ? { id: 1, name: 'Core', code: 'CORE' } : overrides.teamRow,
    ),
    personFindMany: vi.fn(async (_args?: unknown) => overrides.memberRows ?? []),
    personCount: vi.fn(async (_args?: unknown) => overrides.memberTotal ?? 0),
    transactionOptions: [] as unknown[],
  };
  const tx = {
    team: { findFirst: calls.teamFindFirst, findMany: vi.fn() },
    person: { findMany: calls.personFindMany, count: calls.personCount },
  };
  const prisma: PrismaClientLike = {
    $transaction: async <R>(fn: (client: unknown) => PromiseLike<R>, options?: unknown) => {
      calls.transactionOptions.push(options);
      return fn(tx);
    },
    ...(tx as Record<string, unknown>),
  } as unknown as PrismaClientLike;

  const registry = buildRegistry({ resources, metadata: fixtureMetadata });
  const options: FilaModuleOptions<User> = {
    prisma,
    getUser: () => ({ id: 1, role: 'admin' }),
    strictPolicies: overrides.strictPolicies,
  };
  const service = new FilaRelationsService(registry, options as FilaModuleOptions);
  return { service, calls };
}

describe('FilaRelationsService (WP2.5, §16)', () => {
  const admin: User = { id: 1, role: 'admin' };

  it('answers 404 for unknown relation managers, prototype keys, and malformed parent ids', async () => {
    const memberServer = defineResourceServer(members, { actions: { promote: () => {} } });
    const { service, calls } = setup([teams, memberServer]);

    for (const bad of ['nope', 'toString', 'constructor', '__proto__']) {
      const error = await catchHttp(() => service.list('teams', '1', bad, makeCall(admin)));
      expect(error.status).toBe(404);
    }
    for (const badId of ['abc', '007', '-1']) {
      const error = await catchHttp(() => service.list('teams', badId, 'members', makeCall(admin)));
      expect(error.status).toBe(404);
    }
    expect(calls.teamFindFirst).not.toHaveBeenCalled();
  });

  it('checks parent scope (404) before parent view policy (403) and target viewAny (403)', async () => {
    const parentView = vi.fn((user: User) => user.role !== 'blockedParent');
    const targetViewAny = vi.fn((user: User) => user.role !== 'blockedTarget');
    const parentScope = vi.fn(() => ({ code: 'ALLOWED' }));
    const teamServer = defineResourceServer<typeof teams, User>(teams, {
      scope: parentScope,
      policy: { view: parentView },
    });
    const memberServer = defineResourceServer<typeof members, User>(members, {
      policy: { viewAny: targetViewAny, view: () => true, update: () => true, delete: () => false },
      actions: { promote: () => {} },
    });

    // Out-of-scope parent → 404, policy never called.
    const missing = setup([teamServer, memberServer], { teamRow: null });
    const res404 = await catchHttp(() =>
      missing.service.list('teams', '1', 'members', makeCall({ id: 2, role: 'blockedParent' })),
    );
    expect(res404.status).toBe(404);
    expect(parentScope).toHaveBeenCalledWith(expect.objectContaining({ operation: 'get' }));
    expect(parentView).not.toHaveBeenCalled();
    // The scope's `where` reaches the parent query, with the id (review WP2.5 N1: reading the
    // parent by id alone survived every unit test).
    const parentWhere = JSON.stringify(
      (missing.calls.teamFindFirst.mock.calls[0]?.[0] as { where?: unknown } | undefined)?.where,
    );
    expect(parentWhere).toContain('{"code":"ALLOWED"}');
    expect(parentWhere).toContain('"id":1');

    // Parent view denied → 403, target viewAny never called.
    const deniedParent = setup([teamServer, memberServer]);
    const resParent403 = await catchHttp(() =>
      deniedParent.service.list(
        'teams',
        '1',
        'members',
        makeCall({ id: 2, role: 'blockedParent' }),
      ),
    );
    expect(resParent403.status).toBe(403);
    expect(targetViewAny).not.toHaveBeenCalled();

    // Target viewAny denied → 403 even with an invalid query string.
    const deniedTarget = setup([teamServer, memberServer]);
    const resTarget403 = await catchHttp(() =>
      deniedTarget.service.list(
        'teams',
        '1',
        'members',
        makeCall({ id: 2, role: 'blockedTarget' }, '/api/admin/teams/1/relations/members?bogus=1'),
      ),
    );
    expect(resTarget403.status).toBe(403);
  });

  it('combines target scope (operation: relation), non-removable FK condition and query filters', async () => {
    const targetScope = vi.fn(() => ({ nickname: { endsWith: '-core' } }));
    const memberServer = defineResourceServer<typeof members, User>(members, {
      scope: targetScope,
      actions: { promote: () => {} },
    });
    const { service, calls } = setup([teams, memberServer], {
      memberRows: [
        { id: 10, name: 'Ada', nickname: 'ada-core', teamId: 1, team: { id: 1, name: 'Core' } },
      ],
      memberTotal: 1,
    });

    const filters = encodeURIComponent(
      JSON.stringify([{ field: 'nickname', operator: 'contains', value: 'ada' }]),
    );
    const result = await service.list(
      'teams',
      '1',
      'members',
      makeCall(admin, `/api/admin/teams/1/relations/members?page=1&perPage=10&filters=${filters}`),
    );

    expect(targetScope).toHaveBeenCalledWith(expect.objectContaining({ operation: 'relation' }));
    expect(calls.transactionOptions[0]).toMatchObject({ isolationLevel: 'RepeatableRead' });
    const findManyArg = calls.personFindMany.mock.calls[0]?.[0] as { where: unknown };
    expect(findManyArg.where).toEqual({
      AND: [
        { nickname: { endsWith: '-core' } },
        { teamId: 1 },
        { nickname: { contains: 'ada', mode: 'insensitive' } },
      ],
    });
    expect(result.total).toBe(1);
    expect(result.data[0]?.[ABILITIES_KEY]).toMatchObject({
      view: true,
      update: true,
      delete: true,
      actions: { promote: true },
    });
  });

  it('omits $abilities when target sets listRecordAbilities: false', async () => {
    const memberServer = defineResourceServer(members, {
      listRecordAbilities: false,
      actions: { promote: () => {} },
    });
    const { service } = setup([teams, memberServer], {
      memberRows: [
        { id: 10, name: 'Ada', nickname: 'ada-core', teamId: 1, team: { id: 1, name: 'Core' } },
      ],
      memberTotal: 1,
    });

    const result = await service.list('teams', '1', 'members', makeCall(admin));
    expect(result.data[0]?.[ABILITIES_KEY]).toBeUndefined();
  });

  it('returns read-only $abilities when target has controller: false', async () => {
    const memberServer = defineResourceServer(members, {
      controller: false,
      actions: { promote: () => {} },
    });
    const { service } = setup([teams, memberServer], {
      memberRows: [
        { id: 10, name: 'Ada', nickname: 'ada-core', teamId: 1, team: { id: 1, name: 'Core' } },
      ],
      memberTotal: 1,
    });

    const result = await service.list('teams', '1', 'members', makeCall(admin));
    expect(result.data[0]?.[ABILITIES_KEY]).toEqual({
      view: false,
      update: false,
      delete: false,
      actions: { promote: false },
    });
  });
});
