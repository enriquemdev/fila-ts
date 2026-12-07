import {
  type AnyResource,
  belongsTo,
  defineResource,
  FILA_VERSION,
  hasMany,
  ResourceDefinitionError,
} from '@fila-ts/core';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { PrismaClientLike } from './contracts.ts';
import { FilaModule } from './fila.module.ts';
import { FILA_MODULE_OPTIONS } from './fila.module-definition.ts';
import { FilaService } from './fila.service.ts';
import { FILA_RESOURCE } from './module/constants.ts';
import { defineResourceServer } from './module/define-resource-server.ts';
import { fixtureMetadata, people, teams, tickets } from './query/test/fixtures.ts';

const delegate = () => ({
  findMany: async () => [],
  findFirst: async () => null,
  count: async () => 0,
  create: async () => ({}),
  update: async () => ({}),
  updateMany: async () => ({ count: 0 }),
  delete: async () => ({}),
  deleteMany: async () => ({ count: 0 }),
});

/** A client with the fixture's delegates; enough for the module to start. */
function fakePrisma(models: readonly string[] = ['team', 'person', 'ticket']): PrismaClientLike {
  const client: Record<string, unknown> = {
    $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
  };
  for (const model of models) client[model] = delegate();
  return client as unknown as PrismaClientLike;
}

const getUser = () => ({ id: 1 });

function definitionError(run: () => unknown): ResourceDefinitionError {
  try {
    run();
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error;
    throw error;
  }
  throw new Error('expected a ResourceDefinitionError');
}

describe('FilaModule.forRoot', () => {
  it('generates one controller per resource under the path', async () => {
    const dynamic = FilaModule.forRoot({
      prisma: fakePrisma(),
      getUser,
      resources: [teams, people, tickets],
      metadata: fixtureMetadata,
      path: '/backoffice/',
    });
    expect(dynamic.module).toBe(FilaModule);
    expect(dynamic.global).toBe(false);
    const controllers = dynamic.controllers ?? [];
    expect(controllers.map((c) => c.name)).toEqual([
      'TeamsFilaController',
      'PeopleFilaController',
      'TicketsFilaController',
      'FilaMeController',
      'FilaSearchController',
      // Last: unmatched routes under the path answer 401, then 404 (Gate F1 Gemini I1).
      'BackofficeFilaFallbackController',
    ]);
    expect(Reflect.getMetadata(PATH_METADATA, controllers[3] as object)).toBe('backoffice/_me');
    expect(Reflect.getMetadata(PATH_METADATA, controllers[4] as object)).toBe('backoffice/_search');
    expect(Reflect.getMetadata(PATH_METADATA, controllers[5] as object)).toBe('backoffice');
    const teamsController = controllers[0] as NonNullable<(typeof controllers)[0]>;
    expect(Reflect.getMetadata(PATH_METADATA, teamsController)).toBe('backoffice/teams');
    expect(Reflect.getMetadata(FILA_RESOURCE, teamsController)).toBe('teams');
    const routes = Object.getOwnPropertyNames(teamsController.prototype)
      .filter((key) => key !== 'constructor')
      .map((key) => {
        const handler = (teamsController.prototype as Record<string, unknown>)[key];
        return [
          Reflect.getMetadata(METHOD_METADATA, handler as object),
          Reflect.getMetadata(PATH_METADATA, handler as object),
        ];
      });
    // RequestMethod: 0 GET, 1 POST, 3 DELETE, 4 PATCH, 7 HEAD.
    expect(routes).toEqual([
      [0, '/'],
      [0, 'options/:relation'],
      [0, 'uploads/:field'],
      [7, 'export/csv'],
      [0, 'export/csv'],
      [0, ':id/relations/:relation'],
      [0, ':id'],
      [1, '/'],
      [1, 'uploads/:field'],
      [4, ':id'],
      [3, ':id'],
      [1, 'bulk/delete'],
      [1, 'actions/:action'],
    ]);

    const ref = await Test.createTestingModule({ imports: [dynamic] }).compile();
    const service = ref.get(FilaService);
    expect(service.version).toBe(FILA_VERSION);
    expect(service.path).toBe('backoffice');
    expect(service.resources).toEqual([
      { name: 'teams', controller: true },
      { name: 'people', controller: true },
      { name: 'tickets', controller: true },
    ]);
    // Extras are stripped from the runtime options.
    expect(Object.keys(ref.get(FILA_MODULE_OPTIONS)).sort()).toEqual(['getUser', 'prisma']);
    await ref.close();
  });

  it('controller: false registers a resource without routes; path "" mounts at the root', () => {
    const dynamic = FilaModule.forRoot({
      prisma: fakePrisma(),
      getUser,
      resources: [defineResourceServer(teams, { controller: false }), people],
      metadata: fixtureMetadata,
      path: '',
    });
    const controllers = dynamic.controllers ?? [];
    // The fallback is per resource with a generated controller, never the whole app.
    expect(controllers.map((c) => c.name)).toEqual([
      'PeopleFilaController',
      'FilaMeController',
      'FilaSearchController',
      'PeopleFilaFallbackController',
    ]);
    expect(Reflect.getMetadata(PATH_METADATA, controllers[0] as object)).toBe('people');
    expect(Reflect.getMetadata(PATH_METADATA, controllers[1] as object)).toBe('_me');
    expect(Reflect.getMetadata(PATH_METADATA, controllers[2] as object)).toBe('_search');
    expect(Reflect.getMetadata(PATH_METADATA, controllers[3] as object)).toBe('people');
  });

  it('forRootAsync resolves the runtime options from a factory and honours isGlobal', async () => {
    const dynamic = FilaModule.forRootAsync({
      isGlobal: true,
      resources: [teams],
      metadata: fixtureMetadata,
      useFactory: async () => ({ prisma: fakePrisma(), getUser }),
    });
    expect(dynamic.global).toBe(true);
    expect(dynamic.controllers?.map((c) => c.name)).toEqual([
      'TeamsFilaController',
      'FilaMeController',
      'FilaSearchController',
      'AdminFilaFallbackController',
    ]);
    const ref = await Test.createTestingModule({ imports: [dynamic] }).compile();
    expect(ref.get(FilaService).path).toBe('admin');
    expect(Object.keys(ref.get(FILA_MODULE_OPTIONS)).sort()).toEqual(['getUser', 'prisma']);
    await ref.close();
  });
});

describe('FilaModule startup validation (one ResourceDefinitionError)', () => {
  it('lists every module-level problem at once', () => {
    const error = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(),
        getUser,
        resources: [],
        metadata: undefined as never,
        path: 'a b',
      }),
    );
    expect(error.resource).toBe('FilaModule');
    expect(error.issues).toEqual([
      'path "a b" must be URL segments separated by "/"',
      'metadata is required: the output of fila-prisma-generator (filaMetadata)',
      'resources must list at least one resource',
    ]);
    expect(error.message).toContain('FilaModule');
  });

  it('aggregates problems of several resources, prefixed by owner', () => {
    const ghosts = defineResource('ghosts', {
      model: 'Ghost',
      schema: z.object({ id: z.number().int(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: { fields: [{ type: 'text', name: 'name' }] },
    });
    const error = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(),
        getUser,
        resources: [people, tickets, teams, teams, ghosts, { nope: true } as never],
        metadata: fixtureMetadata,
      }),
    );
    expect(error.resource).toBe('FilaModule, ghosts');
    expect(error.issues).toEqual(
      expect.arrayContaining([
        'FilaModule: resource "teams" is registered twice',
        'FilaModule: resources[5] is neither a resource nor a defineResourceServer() result',
        expect.stringMatching(/^ghosts: .*Ghost/),
      ]),
    );
  });

  it('requires every belongsTo target to be registered', () => {
    const error = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(),
        getUser,
        resources: [tickets],
        metadata: fixtureMetadata,
      }),
    );
    expect(error.resource).toBe('tickets');
    expect(error.issues).toEqual([
      'relation "assignee": resource "people" is not registered in FilaModule (register it, with controller: false if it has no endpoints)',
    ]);
  });

  it('rejects a registered resource that is not the object the relation points to', () => {
    const otherPeople = { ...people };
    const error = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(),
        getUser,
        resources: [teams, otherPeople, tickets],
        metadata: fixtureMetadata,
      }),
    );
    expect(error.issues).toEqual([
      'relation "assignee": the registered "people" is not the resource the relation points to',
    ]);
  });

  it('checks scope, hooks and controller types', () => {
    const error = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(),
        getUser,
        resources: [
          {
            kind: 'resourceServer',
            resource: teams,
            scope: 'mine',
            hooks: { afterSave: 1 },
            controller: 'yes',
          } as never,
        ],
        metadata: fixtureMetadata,
      }),
    );
    expect(error.resource).toBe('teams');
    expect(error.issues).toEqual([
      'scope must be a function',
      'hooks.afterSave must be a function',
      'controller must be a boolean',
    ]);
  });

  it('accepts a hook set to undefined (a hook that is off) (WP1.2 review I7)', () => {
    const enabled = false as boolean;
    const server = defineResourceServer(teams, {
      hooks: { beforeCreate: enabled ? (data) => data : undefined, afterSave: () => {} },
    });
    expect(Object.keys(server.hooks ?? {})).toEqual(['afterSave']);
    expect(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(),
        getUser,
        // Not through defineResourceServer: the registry itself must tolerate the undefined.
        resources: [{ ...server, hooks: { beforeCreate: undefined, afterSave: () => {} } }],
        metadata: fixtureMetadata,
      }),
    ).not.toThrow();
  });

  it('rejects unknown hook names (WP1.2 review N5)', () => {
    const error = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(),
        getUser,
        resources: [
          { kind: 'resourceServer', resource: teams, hooks: { beforeSave: () => {} } } as never,
        ],
        metadata: fixtureMetadata,
      }),
    );
    expect(error.issues).toEqual([
      'hooks.beforeSave is not a hook (expected beforeCreate, beforeUpdate, afterSave, beforeDelete, afterDelete, beforeRestore, afterRestore)',
    ]);
  });

  it('checks the Prisma client delegates when the module starts', async () => {
    const dynamic = FilaModule.forRoot({
      prisma: fakePrisma(['team']),
      getUser,
      resources: [teams, people],
      metadata: fixtureMetadata,
    });
    const ref = await Test.createTestingModule({ imports: [dynamic] }).compile();
    await expect(ref.init()).rejects.toThrow(ResourceDefinitionError);
    await expect(ref.init()).rejects.toThrow(
      /people: the Prisma client has no delegate "person" for model Person/,
    );
  });

  it('accepts strictPolicies: true (WP2.1) and rejects non-boolean strictPolicies or describeUser', async () => {
    const strict = FilaModule.forRoot({
      prisma: fakePrisma(['team']),
      getUser,
      strictPolicies: true,
      resources: [teams],
      metadata: fixtureMetadata,
    });
    const ok = await Test.createTestingModule({ imports: [strict] }).compile();
    await expect(ok.init()).resolves.toBeDefined();
    await ok.close();

    const dynamic = FilaModule.forRoot({
      prisma: fakePrisma(['team']),
      getUser,
      strictPolicies: 'yes' as never,
      describeUser: {} as never,
      resources: [teams],
      metadata: fixtureMetadata,
    });
    const ref = await Test.createTestingModule({ imports: [dynamic] }).compile();
    await expect(ref.init()).rejects.toThrow(ResourceDefinitionError);
    await expect(ref.init()).rejects.toThrow(/strictPolicies must be a boolean/);
    await expect(ref.init()).rejects.toThrow(/describeUser must be a function/);
  });

  it('accepts softDeletes resources when metadata has a nullable DateTime column (WP2.6)', () => {
    const teamModel = fixtureMetadata.models.Team;
    if (!teamModel) throw new Error('missing Team model in fixtureMetadata');
    const softMetadata = {
      ...fixtureMetadata,
      models: {
        ...fixtureMetadata.models,
        Team: {
          ...teamModel,
          fields: {
            ...teamModel.fields,
            deletedAt: {
              name: 'deletedAt',
              kind: 'scalar' as const,
              type: 'DateTime',
              isList: false,
              isRequired: false,
              isId: false,
              isUnique: false,
              isReadOnly: false,
              hasDefaultValue: false,
              isUpdatedAt: false,
            },
          },
        },
      },
    };
    const softTeam = defineResource('teams', {
      model: 'Team',
      schema: z.object({
        id: z.number().int(),
        name: z.string(),
        deletedAt: z.iso.datetime().nullable(),
      }),
      input: z.object({ name: z.string() }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      softDeletes: true,
    });
    expect(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(['team']),
        getUser,
        resources: [
          defineResourceServer(softTeam, {
            hooks: { beforeRestore: () => {}, afterRestore: () => {} },
          }),
        ],
        metadata: softMetadata,
      }),
    ).not.toThrow();
  });

  it('validates listRecordAbilities as boolean and requires relationManagers targets to be registered by identity (WP2.0 review I7, I8)', () => {
    const badOption = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(['team']),
        getUser,
        resources: [
          { kind: 'resourceServer', resource: teams, listRecordAbilities: 'yes' } as never,
        ],
        metadata: fixtureMetadata,
      }),
    );
    expect(badOption.issues).toContain('listRecordAbilities must be a boolean');

    const teamSchema = z.object({ id: z.number().int(), name: z.string() });
    const personSchema = z.object({
      id: z.number().int(),
      name: z.string(),
      teamId: z.number().int(),
    });
    const teamWithMembers: AnyResource = defineResource('teams', {
      model: 'Team',
      recordTitle: 'name',
      schema: teamSchema,
      input: z.object({ name: z.string() }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      relationManagers: {
        members: hasMany((): AnyResource => memberPeople, { inverse: 'team' }),
      },
    });
    const memberPeople = defineResource('people', {
      model: 'Person',
      recordTitle: 'name',
      schema: personSchema,
      input: z.object({ name: z.string(), teamId: z.number().int() }),
      relations: {
        team: belongsTo<typeof teamSchema>(() => teamWithMembers, { foreignKey: 'teamId' }),
      },
      table: { columns: [{ type: 'text', field: 'name' }] },
    });

    // Missing target registration -> rejected.
    const missing = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(['team', 'person']),
        getUser,
        resources: [teamWithMembers],
        metadata: fixtureMetadata,
      }),
    );
    expect(missing.issues.join('\n')).toMatch(
      /relationManagers\.members: resource "people" is not registered in FilaModule/,
    );

    // Different instance with same name `'people'` -> rejected.
    const wrongInstance = definitionError(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(['team', 'person']),
        getUser,
        resources: [teamWithMembers, people],
        metadata: fixtureMetadata,
      }),
    );
    expect(wrongInstance.issues.join('\n')).toMatch(
      /relationManagers\.members: the registered "people" is not the resource the relation manager points to/,
    );

    // Same instance registered -> accepted!
    expect(() =>
      FilaModule.forRoot({
        prisma: fakePrisma(['team', 'person']),
        getUser,
        resources: [teamWithMembers, memberPeople],
        metadata: fixtureMetadata,
      }),
    ).not.toThrow();
  });
});
