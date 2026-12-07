import { type AnyResource, defineResource, ResourceDefinitionError } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AnyResourceServer } from '../contracts.ts';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { buildRegistry } from '../module/registry.ts';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import { checkActionHandlers, customAction } from './actions.service.ts';

const teams = defineResource('teams', {
  model: 'Team',
  schema: z.object({ id: z.number().int(), name: z.string(), code: z.string().nullable() }),
  input: z.object({ name: z.string(), code: z.string().nullable() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  actions: ({ action }) => ({
    archive: action({ kind: 'row' }),
    exportAll: action({ kind: 'header' }),
  }),
});

const build = (entry: AnyResource | AnyResourceServer) => () =>
  buildRegistry({ resources: [entry], metadata: fixtureMetadata });

describe('action handlers at startup (WP2.2, §13.4)', () => {
  it('requires one function per custom action, and none for an action that does not exist', () => {
    expect(build(teams)).toThrow(ResourceDefinitionError);
    expect(build(teams)).toThrow(/actions\.archive: missing handler/);
    expect(
      build(
        defineResourceServer(teams, {
          actions: { archive: () => {}, exportAll: 'nope', purge: () => {} } as never,
        }),
      ),
    ).toThrow(
      /actions\.exportAll: the handler must be a function[\s\S]*actions\.purge: the resource has no custom action/,
    );
    expect(
      build(defineResourceServer(teams, { actions: { archive: () => {}, exportAll: () => {} } })),
    ).not.toThrow();
  });

  it('a resource without custom actions needs no handlers', () => {
    const plain = defineResource('teams', {
      model: 'Team',
      schema: teams.schema,
      input: teams.input,
      table: { columns: [{ type: 'text', field: 'name' }] },
    });
    expect(checkActionHandlers(plain, undefined)).toEqual([]);
    expect(checkActionHandlers(plain, [])).toEqual(['actions must be an object of handlers']);
  });

  it('resolves only own custom actions, never built-ins or prototype keys', () => {
    const registry = buildRegistry({
      resources: [
        defineResourceServer(teams, { actions: { archive: () => {}, exportAll: () => {} } }),
      ],
      metadata: fixtureMetadata,
    });
    const runtime = registry.runtimes.get('teams');
    if (!runtime) throw new Error('no runtime');
    expect(customAction(runtime, 'archive')?.kind).toBe('row');
    for (const name of ['delete', 'create', 'toString', 'constructor', '__proto__', 'nope']) {
      expect(customAction(runtime, name)).toBeUndefined();
    }
  });
});
