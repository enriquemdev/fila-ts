import { type AnyResource, belongsTo, defineResource } from '@fila-ts/core';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { checkRelationServers, relationScopes } from './relation-scope.ts';

const teams: AnyResource = defineResource('teams', {
  model: 'Team',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
});

const members = defineResource('members', {
  model: 'Person',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), teamId: z.number().int() }),
  input: z.object({ name: z.string(), teamId: z.number().int() }),
  relations: { team: belongsTo(() => teams, { foreignKey: 'teamId' }) },
  table: { columns: [{ type: 'text', field: 'name' }] },
});

const execution = {} as ExecutionContext;
const base = {
  user: { id: 1 },
  resource: 'members',
  relation: 'team',
  operation: 'options' as const,
  execution,
};
const TARGET = { tenantId: 1 };
const OWN = { active: true };

describe('checkRelationServers', () => {
  it('accepts nothing or valid options', () => {
    expect(checkRelationServers(members, undefined)).toEqual([]);
    expect(checkRelationServers(members, { team: { scope: () => undefined } })).toEqual([]);
    expect(
      checkRelationServers(members, { team: { scope: () => undefined, targetScope: 'replace' } }),
    ).toEqual([]);
  });

  it('rejects unknown relations, keys and bad values', () => {
    expect(checkRelationServers(members, [])).toEqual([
      'relations must be an object of relation options by relation name',
    ]);
    expect(
      checkRelationServers(members, {
        owner: { scope: () => undefined },
        team: { scope: 'x', targetScope: 'or', extra: 1 },
      }),
    ).toEqual([
      'relations.owner: "owner" is not a relation of the resource',
      'relations.team.extra is not an option (scope, targetScope)',
      'relations.team.scope must be a function',
      'relations.team.targetScope must be "and" or "replace"',
    ]);
    expect(checkRelationServers(members, { team: 3 })).toEqual([
      'relations.team must be { scope, targetScope? }',
    ]);
    // Never resolves own `__proto__`/`toString` as relations.
    expect(checkRelationServers(members, { toString: { scope: () => undefined } })).toEqual([
      'relations.toString: "toString" is not a relation of the resource',
    ]);
  });
});

describe('relationScopes', () => {
  it('without options: both are the target scope', async () => {
    const scopes = await relationScopes({
      ...base,
      options: undefined,
      targetScope: async () => TARGET,
    });
    expect(scopes).toEqual({ pickable: TARGET, labels: TARGET });
  });

  it('and (default): pickable = target AND own; labels = target', async () => {
    const scope = vi.fn(() => OWN);
    const scopes = await relationScopes({
      ...base,
      operation: 'update',
      record: { id: 9 },
      options: { scope },
      targetScope: async () => TARGET,
    });
    expect(scopes).toEqual({ pickable: { AND: [TARGET, OWN] }, labels: TARGET });
    expect(scope).toHaveBeenCalledWith({ ...base, operation: 'update', record: { id: 9 } });
  });

  it('and with an unrestricted target or own scope', async () => {
    expect(
      await relationScopes({
        ...base,
        options: { scope: () => OWN },
        targetScope: async () => undefined,
      }),
    ).toEqual({ pickable: OWN, labels: undefined });
    expect(
      await relationScopes({
        ...base,
        options: { scope: () => undefined },
        targetScope: async () => TARGET,
      }),
    ).toEqual({ pickable: TARGET, labels: TARGET });
  });

  it('replace: pickable = own; labels = target OR own', async () => {
    expect(
      await relationScopes({
        ...base,
        options: { scope: () => OWN, targetScope: 'replace' },
        targetScope: async () => TARGET,
      }),
    ).toEqual({ pickable: OWN, labels: { OR: [TARGET, OWN] } });
    expect(
      await relationScopes({
        ...base,
        options: { scope: () => undefined, targetScope: 'replace' },
        targetScope: async () => TARGET,
      }),
    ).toEqual({ pickable: undefined, labels: undefined });
  });

  it('fails closed on a scope Prisma would widen', async () => {
    await expect(
      relationScopes({
        ...base,
        options: { scope: () => ({ tenantId: undefined }) as never },
        targetScope: async () => undefined,
      }),
    ).rejects.toThrow(/undefined/);
    await expect(
      relationScopes({
        ...base,
        options: { scope: () => Promise.resolve(new Map()) as never },
        targetScope: async () => undefined,
      }),
    ).rejects.toThrow(/plain object/);
  });
});
