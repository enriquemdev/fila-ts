import { defineResource, ResourceDefinitionError } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FilaModule } from '../fila.module.ts';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { buildRegistry, type ResourceRuntime } from '../module/registry.ts';
import { fixtureMetadata, teams } from '../query/test/fixtures.ts';
import { checkPolicy, customActionNames, dropDeniedFields } from './policy.ts';

const tasks = defineResource('teams', {
  model: 'Team',
  schema: z.object({ id: z.number().int(), name: z.string(), code: z.string().nullable() }),
  input: z.object({ name: z.string(), code: z.string().nullable() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  actions: ({ action }) => ({
    archive: action({ kind: 'row' }),
    exportAll: action({ kind: 'header' }),
    purge: action({ kind: 'bulk' }),
  }),
});

describe('checkPolicy (startup)', () => {
  it('accepts a complete policy', () => {
    expect(
      checkPolicy(tasks, {
        before: () => undefined,
        viewAny: () => true,
        view: () => true,
        actions: {
          archive: () => true,
          exportAll: () => true,
          purge: { any: () => true, record: () => true },
        },
        fields: { code: () => false },
      }),
    ).toEqual([]);
    expect(checkPolicy(tasks, undefined)).toEqual([]);
  });

  it('reports typos, unknown actions or fields and malformed rules', () => {
    expect(
      checkPolicy(tasks, {
        deleteany: () => true,
        view: true,
        actions: {
          nope: () => true,
          archive: { any: () => true, record: () => true },
          purge: { any: () => true },
        },
        fields: { secret: () => true, name: 'yes' },
      }),
    ).toEqual([
      'policy.deleteany is not a policy rule (expected before, viewAny, view, create, update, delete, deleteAny, restore, restoreAny, forceDelete, forceDeleteAny, export, actions, fields)',
      'policy.view must be a function',
      'policy.actions.nope: the resource has no custom action "nope"',
      'policy.actions.archive must be a function (row action)',
      'policy.actions.purge must be a function or { any(user), record(user, record) }',
      `policy.fields.secret: "secret" is not a field of the resource's input`,
      'policy.fields.name must be a function',
    ]);
    expect(checkPolicy(tasks, 'admin')).toEqual(['policy must be an object']);
  });

  it('is part of the module definition error', () => {
    expect(() =>
      FilaModule.forRoot({
        prisma: { $transaction: async (fn) => fn({}) },
        getUser: () => ({ id: 1 }),
        resources: [defineResourceServer(teams, { policy: { viewALL: () => true } as never })],
        metadata: fixtureMetadata,
      }),
    ).toThrow(ResourceDefinitionError);
  });
});

describe('dropDeniedFields', () => {
  const runtime = (policy: unknown): ResourceRuntime => {
    const registry = buildRegistry({
      resources: [
        defineResourceServer(tasks, {
          policy: policy as never,
          actions: { archive: () => {}, exportAll: () => {}, purge: () => {} },
        }),
      ],
      metadata: fixtureMetadata,
    });
    return registry.runtimes.get('teams') as ResourceRuntime;
  };
  const subject = { user: { id: 1 }, strict: false };

  it('drops only the keys a field rule denies, without touching the body', async () => {
    const body = { name: 'A', code: 'X' };
    const result = await dropDeniedFields(
      runtime({ fields: { code: () => false, name: () => true } }),
      subject,
      body,
    );
    expect(result).toEqual({ name: 'A' });
    expect(body).toEqual({ name: 'A', code: 'X' });
  });

  it('keeps fields without a rule (opt-in), and bodies that are not objects', async () => {
    const rt = runtime({ viewAny: () => true });
    expect(await dropDeniedFields(rt, subject, { code: 'X' })).toEqual({ code: 'X' });
    expect(await dropDeniedFields(rt, subject, [1])).toEqual([1]);
  });

  it('passes the stored record to the rule on update, and before: true overrides', async () => {
    const seen: unknown[] = [];
    const rt = runtime({
      fields: {
        code: (_user: unknown, record: unknown) => {
          seen.push(record);
          return false;
        },
      },
    });
    await dropDeniedFields(rt, subject, { code: 'Y' }, { id: 1, name: 'A', code: 'X' });
    expect(seen).toEqual([{ id: 1, name: 'A', code: 'X' }]);
    const bypass = runtime({ before: () => true, fields: { code: () => false } });
    expect(await dropDeniedFields(bypass, subject, { code: 'Y' })).toEqual({ code: 'Y' });
  });
});

describe('customActionNames', () => {
  it('lists the custom actions of one kind', () => {
    expect(customActionNames(tasks, 'row')).toEqual(['archive']);
    expect(customActionNames(tasks, 'header')).toEqual(['exportAll']);
    expect(customActionNames(tasks, 'bulk')).toEqual(['purge']);
  });
});
