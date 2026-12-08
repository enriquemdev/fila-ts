import {
  belongsTo,
  defineResource,
  globalSearchResponseSchema,
  MAX_GLOBAL_SEARCH_DETAIL_LENGTH,
} from '@fila-ts/core';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PrismaClientLike } from '../contracts.ts';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { buildRegistry } from '../module/registry.ts';
import { type FilaRequest, setRequestUser } from '../module/request.ts';
import { fixtureMetadata, people, teams } from '../query/test/fixtures.ts';
import { FilaSearchService, truncateDetail } from './search.service.ts';

function makeCall(query: string, user: unknown = { id: 1 }) {
  const request: FilaRequest & object = { url: `/api/admin/_search${query}` };
  setRequestUser(request, user);
  return { request, execution: {} as ExecutionContext };
}

describe('truncateDetail', () => {
  it('leaves short strings intact and truncates long strings without splitting surrogate pairs', () => {
    expect(truncateDetail('hello', 10)).toBe('hello');
    expect(truncateDetail('abcdef', 4)).toBe('abcd');
    // Each emoji is 2 UTF-16 code units: max 5 must keep 2 emojis (length 4), never a lone surrogate.
    const emojis = '😀😁😂😃';
    const cut = truncateDetail(emojis, 5);
    expect(cut).toBe('😀😁');
    expect(cut.length).toBe(4);
    expect(() => encodeURIComponent(cut)).not.toThrow();
  });
});

describe('FilaSearchService (§17)', () => {
  const searchableTeams = defineResource('teams', {
    model: 'Team',
    recordTitle: 'name',
    schema: teams.schema,
    input: teams.input,
    table: { columns: teams.table.columns, search: ['name', 'code'] },
    globalSearch: { fields: ['name', 'code'], details: ['code'], limit: 2 },
    navigation: { group: 'Org', sort: 2 },
  });

  const searchablePeople = defineResource('people', {
    model: 'Person',
    recordTitle: 'name',
    schema: people.schema,
    input: people.input,
    relations: {
      team: belongsTo(() => searchableTeams, {
        foreignKey: 'teamId',
        searchable: ['name', 'code'],
      }),
    },
    table: { columns: people.table.columns, search: ['name', 'nickname'] },
    globalSearch: {
      fields: ['name', 'nickname', 'team.name'],
      details: ['nickname', 'team.name'],
      limit: 5,
    },
    navigation: { group: 'Org', sort: 1 },
  });

  const hiddenControllerTeams = defineResource('hidden-teams', {
    model: 'Team',
    recordTitle: 'name',
    schema: teams.schema,
    input: teams.input,
    table: { columns: teams.table.columns, search: ['name', 'code'] },
    globalSearch: true,
    navigation: { sort: 0 },
  });

  it('orders groups by navigation, excludes controller: false, respects viewAny/scope and truncates', async () => {
    const longTitle = 'T'.repeat(MAX_GLOBAL_SEARCH_DETAIL_LENGTH + 50);
    const longNickname = 'N'.repeat(MAX_GLOBAL_SEARCH_DETAIL_LENGTH + 50);
    const teamFindMany = vi.fn(async () => [{ id: 10, name: '', code: 'ENG' }]);
    const personFindMany = vi.fn(async () => [
      {
        id: 1,
        name: longTitle,
        nickname: longNickname,
        status: 'active',
        active: true,
        score: null,
        big: null,
        balance: null,
        birthday: null,
        seenAt: null,
        teamId: 10,
        team: { id: 10, name: 'Core', code: 'ENG' },
      },
      {
        id: 2,
        name: 'Grace Hopper',
        nickname: null,
        status: 'active',
        active: true,
        score: null,
        big: null,
        balance: null,
        birthday: null,
        seenAt: null,
        teamId: 10,
        team: { id: 10, name: 'Core', code: 'ENG' },
      },
    ]);
    const prisma = {
      $transaction: async <R>(fn: (tx: unknown) => PromiseLike<R>) => fn(prisma),
      team: { findMany: teamFindMany },
      person: { findMany: personFindMany },
    } as unknown as PrismaClientLike;

    const registry = buildRegistry({
      metadata: fixtureMetadata,
      resources: [
        defineResourceServer(hiddenControllerTeams, { controller: false }),
        searchableTeams,
        defineResourceServer(searchablePeople, {
          scope: ({ operation }) => {
            expect(operation).toBe('search');
            return { teamId: 7 };
          },
          // `view` too: a result whose View the policy denies is left out (fails closed).
          policy: { viewAny: () => true, view: () => true },
        }),
      ],
    });
    const service = new FilaSearchService(registry, { prisma, getUser: () => ({ id: 1 }) });

    const response = await service.search(makeCall('?q=ada'));
    expect(globalSearchResponseSchema.safeParse(response).success).toBe(true);
    // Navigation order: people (sort 1) before teams (sort 2); hidden-teams excluded (controller: false).
    expect(response.data.map((g) => g.resource)).toEqual(['people', 'teams']);
    // Empty title falls back to #<id>.
    expect(response.data[1]?.results[0]).toEqual({
      id: 10,
      title: '#10',
      details: { Code: 'ENG' },
    });
    // Truncated title and details; null nickname omitted on second record.
    expect(response.data[0]?.results[0]?.title.length).toBe(MAX_GLOBAL_SEARCH_DETAIL_LENGTH);
    expect(response.data[0]?.results[0]?.details.Nickname?.length).toBe(
      MAX_GLOBAL_SEARCH_DETAIL_LENGTH,
    );
    expect(response.data[0]?.results[1]?.details).toEqual({ 'Team name': 'Core' });
    // Only 2 queries ran (hidden-teams skipped).
    expect(teamFindMany).toHaveBeenCalledTimes(1);
    expect(personFindMany).toHaveBeenCalledTimes(1);
  });

  it('skips resources denied by viewAny and omits groups with no matches', async () => {
    const teamFindMany = vi.fn(async () => []);
    const personFindMany = vi.fn(async () => []);
    const prisma = {
      $transaction: async <R>(fn: (tx: unknown) => PromiseLike<R>) => fn(prisma),
      team: { findMany: teamFindMany },
      person: { findMany: personFindMany },
    } as unknown as PrismaClientLike;

    const registry = buildRegistry({
      metadata: fixtureMetadata,
      resources: [
        defineResourceServer(searchableTeams, { policy: { viewAny: () => false } }),
        defineResourceServer(searchablePeople, { policy: { viewAny: () => true } }),
      ],
    });
    const service = new FilaSearchService(registry, { prisma, getUser: () => ({ id: 1 }) });
    const response = await service.search(makeCall('?q=missing'));
    expect(response).toEqual({ data: [] });
    expect(teamFindMany).not.toHaveBeenCalled();
    expect(personFindMany).toHaveBeenCalledTimes(1);
  });

  it('leaves out the results whose `view` the policy denies, with the record as the API returns it (review WP2.6 M6)', async () => {
    const teamFindMany = vi.fn(async () => [
      { id: 1, name: 'Ada team', code: 'OPEN' },
      { id: 2, name: 'Ada secret', code: 'SECRET' },
    ]);
    const prisma = {
      $transaction: async <R>(fn: (tx: unknown) => PromiseLike<R>) => fn(prisma),
      team: { findMany: teamFindMany },
    } as unknown as PrismaClientLike;
    const seen: unknown[] = [];
    const registry = buildRegistry({
      metadata: fixtureMetadata,
      resources: [
        defineResourceServer(searchableTeams, {
          policy: {
            viewAny: () => true,
            view: (_user, team) => {
              seen.push(team);
              return (team as { code: string }).code !== 'SECRET';
            },
          },
        }),
      ],
    });
    const service = new FilaSearchService(registry, { prisma, getUser: () => ({ id: 1 }) });
    const response = await service.search(makeCall('?q=ada'));
    expect(response.data).toHaveLength(1);
    expect(response.data[0]?.results.map((result) => result.id)).toEqual([1]);
    expect(seen).toEqual([
      { id: 1, name: 'Ada team', code: 'OPEN' },
      { id: 2, name: 'Ada secret', code: 'SECRET' },
    ]);

    // Every match denied: no group at all.
    teamFindMany.mockResolvedValueOnce([{ id: 2, name: 'Ada secret', code: 'SECRET' }]);
    expect(await service.search(makeCall('?q=ada'))).toEqual({ data: [] });
  });

  it('throws 400 on invalid query', async () => {
    const prisma = {
      $transaction: async <R>(fn: (tx: unknown) => PromiseLike<R>) => fn(prisma),
      team: { findMany: vi.fn(async () => []) },
    } as unknown as PrismaClientLike;
    const registry = buildRegistry({
      metadata: fixtureMetadata,
      resources: [searchableTeams],
    });
    const service = new FilaSearchService(registry, { prisma, getUser: () => ({ id: 1 }) });
    await expect(service.search(makeCall(''))).rejects.toMatchObject({ status: 400 });
    await expect(service.search(makeCall('?q=ada&extra=1'))).rejects.toMatchObject({ status: 400 });
  });

  it('respects splitSearchTerms: false per resource', async () => {
    const exactTeam = defineResource('teams', {
      model: 'Team',
      recordTitle: 'name',
      schema: z.object({ id: z.number().int(), name: z.string(), code: z.string().nullable() }),
      input: z.object({ name: z.string(), code: z.string().nullable() }),
      table: {
        columns: [{ type: 'text', field: 'name' }],
        search: ['name'],
        splitSearchTerms: false,
      },
      globalSearch: true,
    });
    const findMany = vi.fn(async () => []);
    const prisma = {
      $transaction: async <R>(fn: (tx: unknown) => PromiseLike<R>) => fn(prisma),
      team: { findMany },
    } as unknown as PrismaClientLike;
    const registry = buildRegistry({ metadata: fixtureMetadata, resources: [exactTeam] });
    const service = new FilaSearchService(registry, { prisma, getUser: () => ({ id: 1 }) });
    await service.search(makeCall('?q=core%20platform'));
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { name: { contains: 'core platform', mode: 'insensitive' } },
      }),
    );
  });
});
