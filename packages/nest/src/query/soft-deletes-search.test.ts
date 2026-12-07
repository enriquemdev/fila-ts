import {
  defineResource,
  deriveWhitelist,
  type GlobalSearchResponse,
  globalSearchResponseSchema,
  MAX_GLOBAL_SEARCH_DETAIL_LENGTH,
  parseListQuery,
  parseOptionsQuery,
} from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  activeWhere,
  compileOptionsQuery,
  createListQueryCompiler,
  QueryCompileError,
  softDeleteWhere,
  trashedWhere,
} from './compile.ts';
import { fixtureMetadata, people, teams, tickets } from './test/fixtures.ts';

// `Person.seenAt` is already a nullable DateTime column in `fixtureMetadata`.
const softPeople = defineResource('people', {
  model: 'Person',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    nickname: z.string().nullable(),
    seenAt: z.iso.datetime().nullable(),
  }),
  input: z.object({
    name: z.string(),
    nickname: z.string().nullable().optional(),
  }),
  softDeletes: { field: 'seenAt' },
  globalSearch: {
    fields: ['name', 'nickname'],
    details: ['nickname'],
    limit: 3,
  },
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'nickname', sortable: true },
    ],
    search: ['name', 'nickname'],
  },
});

describe('soft delete query compilation (§18.2)', () => {
  const whitelist = deriveWhitelist(softPeople, fixtureMetadata);
  const compiler = createListQueryCompiler(whitelist, fixtureMetadata);

  it('builds activeWhere, trashedWhere and softDeleteWhere fragments', () => {
    expect(activeWhere(whitelist)).toEqual({ seenAt: null });
    expect(trashedWhere(whitelist)).toEqual({ seenAt: { not: null } });
    expect(softDeleteWhere(whitelist, 'without')).toEqual({ seenAt: null });
    expect(softDeleteWhere(whitelist, 'with')).toBeUndefined();
    expect(softDeleteWhere(whitelist, 'only')).toEqual({ seenAt: { not: null } });
    expect(activeWhere(deriveWhitelist(teams, fixtureMetadata))).toBeUndefined();
    expect(trashedWhere(deriveWhitelist(teams, fixtureMetadata))).toBeUndefined();
  });

  it('defaults list queries to without trashed and respects with / only', () => {
    const def = parseListQuery({}, whitelist);
    expect(def.ok).toBe(true);
    if (!def.ok) return;
    expect(compiler.list(def.value).findMany.where).toEqual({ seenAt: null });

    const withTrashed = parseListQuery({ trashed: 'with' }, whitelist);
    expect(withTrashed.ok).toBe(true);
    if (!withTrashed.ok) return;
    expect(compiler.list(withTrashed.value).findMany.where).toEqual({});

    const onlyTrashed = parseListQuery({ trashed: 'only' }, whitelist);
    expect(onlyTrashed.ok).toBe(true);
    if (!onlyTrashed.ok) return;
    expect(compiler.list(onlyTrashed.value).findMany.where).toEqual({ seenAt: { not: null } });
  });

  it('ANDs trashed with scope and filters', () => {
    const parsed = parseListQuery({ trashed: 'only', search: 'ada' }, whitelist);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(compiler.list(parsed.value, { scope: { teamId: 2 } }).findMany.where).toEqual({
      AND: [
        { teamId: 2 },
        { seenAt: { not: null } },
        {
          OR: [
            { name: { contains: 'ada', mode: 'insensitive' } },
            { nickname: { contains: 'ada', mode: 'insensitive' } },
          ],
        },
      ],
    });
  });

  it('rejects trashed on a non-soft-delete resource as defense in depth', () => {
    const hardWhitelist = deriveWhitelist(teams, fixtureMetadata);
    const hardCompiler = createListQueryCompiler(hardWhitelist, fixtureMetadata);
    expect(() =>
      hardCompiler.list({
        page: 1,
        perPage: 10,
        sort: [],
        filters: [],
        searchTerms: [],
        trashed: 'only',
      }),
    ).toThrow(QueryCompileError);
  });

  it('compileOptionsQuery excludes trashed for search/default and includes trashed for ids', () => {
    const ticketsWhitelist = deriveWhitelist(tickets, fixtureMetadata);
    const relation = ticketsWhitelist.relations.get('assignee');
    expect(relation).toBeDefined();
    if (!relation) return;

    const searchQ = parseOptionsQuery({ search: 'ada' }, relation.idCodec);
    expect(searchQ.ok).toBe(true);
    if (!searchQ.ok) return;
    const compiledSearch = compileOptionsQuery(
      relation,
      searchQ.value,
      { teamId: 1 },
      {
        softDeletes: whitelist.softDeletes,
      },
    );
    expect(compiledSearch.where).toEqual({
      AND: [
        { teamId: 1 },
        { seenAt: null },
        {
          OR: [
            { name: { contains: 'ada', mode: 'insensitive' } },
            { nickname: { contains: 'ada', mode: 'insensitive' } },
          ],
        },
      ],
    });

    const idsQ = parseOptionsQuery({ ids: '5' }, relation.idCodec);
    expect(idsQ.ok).toBe(true);
    if (!idsQ.ok) return;
    const compiledIds = compileOptionsQuery(
      relation,
      idsQ.value,
      { teamId: 1 },
      {
        softDeletes: whitelist.softDeletes,
      },
    );
    expect(compiledIds.where).toEqual({
      AND: [{ teamId: 1 }, { id: { in: [5] } }],
    });
  });
});

describe('global search query compilation (§17)', () => {
  const whitelist = deriveWhitelist(softPeople, fixtureMetadata);
  const compiler = createListQueryCompiler(whitelist, fixtureMetadata);

  it('compiles globalSearch with active filter, scope, limit and recordTitle+id order', () => {
    const args = compiler.globalSearch(['ada', 'lovelace'], { scope: { teamId: 1 } });
    expect(args.take).toBe(3);
    expect(args.orderBy).toEqual([{ name: 'asc' }, { id: 'asc' }]);
    expect(args.where).toEqual({
      AND: [
        { teamId: 1 },
        { seenAt: null },
        {
          OR: [
            { name: { contains: 'ada', mode: 'insensitive' } },
            { nickname: { contains: 'ada', mode: 'insensitive' } },
          ],
        },
        {
          OR: [
            { name: { contains: 'lovelace', mode: 'insensitive' } },
            { nickname: { contains: 'lovelace', mode: 'insensitive' } },
          ],
        },
      ],
    });
  });

  it('throws QueryCompileError when the resource has no globalSearch', () => {
    const plainCompiler = createListQueryCompiler(
      deriveWhitelist(people, fixtureMetadata),
      fixtureMetadata,
    );
    expect(() => plainCompiler.globalSearch(['ada'])).toThrow(QueryCompileError);
  });

  it('globalSearchResponseSchema validates responses within MAX_GLOBAL_SEARCH_DETAIL_LENGTH', () => {
    const response: GlobalSearchResponse = {
      data: [
        {
          resource: 'people',
          label: 'People',
          results: [
            {
              id: 1,
              title: 'a'.repeat(MAX_GLOBAL_SEARCH_DETAIL_LENGTH),
              details: { Nickname: 'b'.repeat(MAX_GLOBAL_SEARCH_DETAIL_LENGTH) },
            },
          ],
        },
      ],
    };
    expect(globalSearchResponseSchema.safeParse(response).success).toBe(true);
  });
});
