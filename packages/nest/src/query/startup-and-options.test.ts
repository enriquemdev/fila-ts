/**
 * WP1.2 additions to the compiler: one startup error format (WP1.1 review I7), `select` checked
 * against the metadata (I4), non-text native types (I3), `uniqueWhere` (I1) and
 * `compileOptionsQuery`/`toOption` for `options/:relation` (I7).
 */
import {
  deriveWhitelist,
  type FieldMeta,
  MAX_OPTIONS,
  type ModelMetadata,
  parseOptionsQuery,
  ResourceDefinitionError,
  type ResourceWhitelist,
} from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { createRecordSerializer } from '../prisma/serialize.ts';
import {
  compileOptionsQuery,
  compileSelect,
  createListQueryCompiler,
  QueryCompileError,
  toOption,
  uniqueWhere,
} from './compile.ts';
import { fixtureMetadata, people, teams, tickets } from './test/fixtures.ts';

const whitelists = {
  teams: deriveWhitelist(teams, fixtureMetadata),
  people: deriveWhitelist(people, fixtureMetadata),
  tickets: deriveWhitelist(tickets, fixtureMetadata),
};

/** `fixtureMetadata` with some fields of one model patched. */
function patched(
  model: keyof typeof fixtureMetadata.models,
  fields: Record<string, Partial<FieldMeta>>,
): ModelMetadata {
  const base = fixtureMetadata.models[model];
  const next: Record<string, FieldMeta> = { ...base.fields };
  for (const [name, patch] of Object.entries(fields)) {
    next[name] = { ...(next[name] ?? base.fields.id), name, ...patch } as FieldMeta;
  }
  return {
    ...fixtureMetadata,
    models: { ...fixtureMetadata.models, [model]: { ...base, fields: next } },
  };
}

function issuesOf(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error.issues;
    throw error;
  }
  throw new Error('expected a ResourceDefinitionError');
}

describe('startup errors: one ResourceDefinitionError listing every problem (I7)', () => {
  it('collects all the mismatches of a whitelist at once', () => {
    const metadata = patched('Person', {
      nickname: { isRequired: true },
      score: { kind: 'object', type: 'Team' },
      name: { nativeType: ['Uuid', []] },
    });
    const issues = issuesOf(() => createListQueryCompiler(whitelists.people, metadata));
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^"nickname": the whitelist says nullable/),
        'Person.score is not a scalar field',
        expect.stringMatching(/^"name" is String @db\.Uuid/),
        expect.stringMatching(/^select: "score" is a relation field of Person/),
      ]),
    );
    expect(issues.length).toBeGreaterThanOrEqual(4);
  });

  it('a missing model, from the compiler and the serializer alike', () => {
    const empty: ModelMetadata = { ...fixtureMetadata, models: {} };
    expect(issuesOf(() => createListQueryCompiler(whitelists.people, empty))).toContain(
      'model Person is not in the metadata',
    );
    expect(issuesOf(() => createRecordSerializer(whitelists.tickets, empty))).toEqual([
      'model Ticket is not in the Prisma metadata',
      'model Person is not in the Prisma metadata',
    ]);
    const error = (() => {
      try {
        createListQueryCompiler(whitelists.people, empty);
      } catch (caught) {
        return caught as ResourceDefinitionError;
      }
    })();
    expect(error?.resource).toBe('people');
    expect(error?.message).toMatch(/^Invalid resource "people":\n {2}- /);
  });
});

describe('select is checked against the metadata (I4)', () => {
  it('rejects a to-many relation, _count or an unknown key derived without metadata', () => {
    // The whitelist was derived without metadata, so nothing stopped a relation in the schema.
    const leaky: ResourceWhitelist = {
      ...whitelists.teams,
      select: [...whitelists.teams.select, 'members', '_count'],
    };
    expect(issuesOf(() => compileSelect(leaky, fixtureMetadata))).toEqual([
      'select: "members" is a relation field of Team, not a column',
      'select: "_count" is not a field of model Team',
    ]);
    expect(() => createListQueryCompiler(leaky, fixtureMetadata)).toThrow(ResourceDefinitionError);
  });

  it('rejects relation selects that are not columns of the target', () => {
    const relation = whitelists.tickets.relations.get('assignee');
    if (!relation) throw new Error('assignee');
    const leaky: ResourceWhitelist = {
      ...whitelists.tickets,
      relations: new Map([['assignee', { ...relation, select: [...relation.select, 'tickets'] }]]),
    };
    expect(issuesOf(() => compileSelect(leaky, fixtureMetadata))).toEqual([
      'relation "assignee" select: "tickets" is a relation field of Person, not a column',
    ]);
  });
});

describe('non-text native types (I3)', () => {
  it('a filtered or searched String @db.Uuid/@db.Inet fails at startup', () => {
    for (const native of ['Uuid', 'Inet', 'Xml']) {
      const issues = issuesOf(() =>
        createListQueryCompiler(
          whitelists.teams,
          patched('Team', { name: { nativeType: [native, []] } }),
        ),
      );
      expect(issues).toEqual([expect.stringContaining(`"name" is String @db.${native}`)]);
    }
  });

  it('text native types are fine, and so is an unfiltered uuid column', () => {
    for (const native of ['Text', 'VarChar', 'Char', 'Citext']) {
      expect(() =>
        createListQueryCompiler(
          whitelists.teams,
          patched('Team', { name: { nativeType: [native, ['3']] } }),
        ),
      ).not.toThrow();
    }
    // `tickets.title` is filtered; `teams.code` (not filtered, not searched there) is only shown.
    const metadata = patched('Person', { nickname: { nativeType: ['Uuid', []] } });
    expect(issuesOf(() => createListQueryCompiler(whitelists.tickets, metadata))).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"assignee.nickname" is String @db.Uuid'),
        expect.stringContaining('relation "assignee": "Person.nickname" is String @db.Uuid'),
      ]),
    );
  });

  it('a filtered DateTime @db.Time fails at startup', () => {
    const issues = issuesOf(() =>
      createListQueryCompiler(
        whitelists.people,
        patched('Person', { seenAt: { nativeType: ['Time', ['6']] } }),
      ),
    );
    expect(issues).toEqual([expect.stringContaining('"seenAt" is DateTime @db.Time')]);
  });
});

describe('uniqueWhere (I1)', () => {
  it('is { id } without a scope and { id, AND: [scope] } with one', () => {
    expect(uniqueWhere(undefined, 7)).toEqual({ id: 7 });
    expect(uniqueWhere({}, 7)).toEqual({ id: 7 });
    expect(uniqueWhere({ teamId: 3 }, 7)).toEqual({ id: 7, AND: [{ teamId: 3 }] });
    expect(uniqueWhere({ team: { is: { name: 'A' } } }, 'x', 'code')).toEqual({
      code: 'x',
      AND: [{ team: { is: { name: 'A' } } }],
    });
  });

  it('fails closed on a scope Prisma would widen, and on a bad id', () => {
    expect(() => uniqueWhere({ teamId: undefined }, 7)).toThrow(QueryCompileError);
    expect(() => uniqueWhere(Promise.resolve({ teamId: 1 }) as never, 7)).toThrow(
      QueryCompileError,
    );
    expect(() => uniqueWhere(undefined, { in: [1] } as never)).toThrow(QueryCompileError);
  });
});

describe('compileOptionsQuery / toOption (I7)', () => {
  const assignee = whitelists.tickets.relations.get('assignee');
  const team = whitelists.people.relations.get('team');
  if (!assignee || !team) throw new Error('relations');
  const parse = (query: string) => {
    const result = parseOptionsQuery(new URLSearchParams(query), assignee.idCodec);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.value;
  };

  it('without parameters: the first MAX_OPTIONS by title, then id', () => {
    expect(compileOptionsQuery(assignee, parse(''))).toEqual({
      where: {},
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: MAX_OPTIONS,
      select: { id: true, name: true },
    });
  });

  it('search: every term in some searchField, literal, ANDed with the target scope', () => {
    expect(
      compileOptionsQuery(assignee, parse('search=ada%20100%25'), { teamId: 1 }).where,
    ).toEqual({
      AND: [
        { teamId: 1 },
        {
          OR: [
            { name: { contains: 'ada', mode: 'insensitive' } },
            { nickname: { contains: 'ada', mode: 'insensitive' } },
          ],
        },
        {
          OR: [
            { name: { contains: '100\\%', mode: 'insensitive' } },
            { nickname: { contains: '100\\%', mode: 'insensitive' } },
          ],
        },
      ],
    });
  });

  it('ids: exactly those records (inside the scope), all of them', () => {
    const compiled = compileOptionsQuery(team, parse('ids=3&ids=9'), { code: 'x' });
    expect(compiled.where).toEqual({ AND: [{ code: 'x' }, { id: { in: [3, 9] } }] });
    expect(compiled.take).toBe(2);
  });

  it('throws on what parseOptionsQuery never produces, and on a bad scope', () => {
    expect(() => compileOptionsQuery(assignee, { searchTerms: ['a'], ids: [1] })).toThrow(
      QueryCompileError,
    );
    expect(() => compileOptionsQuery(assignee, { searchTerms: [], ids: ['1'] })).toThrow(
      QueryCompileError,
    );
    expect(() => compileOptionsQuery(assignee, parse(''), { id: undefined })).toThrow(
      QueryCompileError,
    );
  });

  it('toOption labels with the title, or #id when it is null or empty', () => {
    expect(toOption(assignee, { id: 3, name: 'Ada' })).toEqual({ value: 3, label: 'Ada' });
    expect(toOption(assignee, { id: 4, name: null })).toEqual({ value: 4, label: '#4' });
    expect(toOption(assignee, { id: 5, name: '' })).toEqual({ value: 5, label: '#5' });
    expect(toOption(assignee, { id: 6n, name: 7 })).toEqual({ value: '6', label: '7' });
    expect(() => toOption(assignee, { name: 'x' })).toThrow(QueryCompileError);
  });
});
