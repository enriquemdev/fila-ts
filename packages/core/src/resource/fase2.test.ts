/** WP2.0: resource keys of Fase 2 (form schema, infolist, actions, relation managers, global search, soft deletes). */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type { ResourcePolicy } from '../policy/abilities.ts';
import { people } from '../test/fixtures.ts';
import { cyclicManager, issues, peopleWithIssues } from '../test/fixtures-f2.ts';
import {
  type ActionData,
  type ActionFormData,
  type ActionNamesOfKind,
  type EmptyActions,
  findAction,
  isActionVisible,
  resolveActions,
} from './actions.ts';
import { belongsTo, defineResource, ResourceDefinitionError } from './define-resource.ts';
import { hasMany } from './relation-managers.ts';
import type { ActionName, AnyResource } from './types.ts';

const minimal = {
  model: 'Thing',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), count: z.number().int() }),
  input: z.object({ name: z.string(), count: z.number().int().default(0) }),
  table: { columns: [] },
} as const;

function definitionIssues(definition: Record<string, unknown>, name = 'things'): string {
  try {
    defineResource(name, { ...minimal, ...definition } as never);
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error.issues.join('\n');
    throw error;
  }
  return '';
}

describe('defineResource · Fase 2 resolution', () => {
  it('flattens a form schema into form.fields and keeps the layout', () => {
    expect(issues.form.fields.map((field) => field.name)).toEqual([
      'title',
      'status',
      'priority',
      'reason',
      'assigneeId',
    ]);
    expect(issues.form.schema.map((node) => node.type)).toEqual(['section', 'tabs']);
  });

  it('keeps a flat v0 form as both fields and schema', () => {
    expect(people.form.schema).toEqual(people.form.fields);
  });

  it('resolves the infolist, or derives it from the table columns', () => {
    expect(issues.infolist.entries.map((entry) => entry.field)).toEqual([
      'title',
      'status',
      'assignee.email',
      'createdAt',
    ]);
    const derived = defineResource('things', {
      ...minimal,
      table: { columns: [{ type: 'text', field: 'name', sortable: true, alignment: 'end' }] },
    });
    expect(derived.infolist.entries).toEqual([{ type: 'text', field: 'name' }]);
    expect(derived.infolist.schema).toEqual(derived.infolist.entries);
  });

  it('calls the actions builder once and keeps the definitions', () => {
    expect(Object.keys(issues.actions)).toEqual(['close', 'reopen', 'importCsv', 'assignToMe']);
    expect(issues.actions.close.kind).toBe('row');
    expect(Object.isFrozen(issues.actions)).toBe(true);
  });

  it('applies the table action defaults, with the soft-delete built-ins', () => {
    expect(issues.table.headerActions).toEqual(['create']);
    expect(issues.table.actions).toEqual(['edit', 'delete', 'restore', 'forceDelete']);
    expect(issues.table.bulkActions).toEqual(['delete', 'restore', 'forceDelete']);
    expect(peopleWithIssues.table.actions).toEqual(['edit', 'delete']);
  });

  it('resolves global search and soft deletes', () => {
    expect(issues.globalSearch).toEqual({
      fields: ['title', 'assignee.name'],
      details: ['assignee.name'],
      limit: 3,
    });
    expect(issues.softDeletes).toEqual({ field: 'deletedAt' });
    const byTable = defineResource('things', {
      ...minimal,
      table: { columns: [], search: ['name'] },
      globalSearch: true,
    });
    expect(byTable.globalSearch).toEqual({ fields: ['name'], details: [], limit: 5 });
    const byTitle = defineResource('things', { ...minimal, globalSearch: true });
    expect(byTitle.globalSearch?.fields).toEqual(['name']);
  });

  it('resolves relation managers with their defaults', () => {
    const manager = peopleWithIssues.relationManagers.issues;
    expect(manager?.type).toBe('hasMany');
    expect(manager?.resource()).toBe(issues);
    expect(manager?.pages).toEqual(['view', 'edit']);
    expect(manager?.readOnlyOnView).toBe(true);
    expect(cyclicManager.inverse).toBe('assignee');
  });

  it('accepts a resolved resource spread into a new definition', () => {
    const copy = defineResource('issues-copy', { ...issues } as never) as AnyResource;
    expect(copy.form.fields).toEqual(issues.form.fields);
    expect(Object.keys(copy.actions)).toEqual(Object.keys(issues.actions));
  });
});

describe('defineResource · Fase 2 checks', () => {
  it('rejects bad form schemas', () => {
    const wizard = {
      type: 'wizard',
      steps: [{ label: 'One', schema: [{ type: 'text', name: 'name' }] }],
    };
    expect(definitionIssues({ form: { schema: [{ type: 'section', schema: [wizard] }] } })).toMatch(
      /a wizard must be the only root node/,
    );
    expect(
      definitionIssues({
        form: {
          schema: [
            { type: 'text', name: 'name' },
            { type: 'tabs', tabs: [{ label: 'T', schema: [{ type: 'text', name: 'name' }] }] },
          ],
        },
      }),
    ).toMatch(/"name" appears twice/);
    expect(
      definitionIssues({
        form: { schema: [{ type: 'grid', columns: 2, schema: [{ type: 'text', name: 'nope' }] }] },
      }),
    ).toMatch(/"nope" is not a key of input/);
    expect(
      definitionIssues({
        form: {
          fields: [{ type: 'text', name: 'name' }],
          schema: [{ type: 'text', name: 'count' }],
        },
      }),
    ).toMatch(/either fields .* or schema/);
    expect(definitionIssues({ form: { fields: [{ type: 'section', schema: [] }] } })).toMatch(
      /layout nodes need form.schema/,
    );
    // N3: malformed nodes in form.schema / infolist / actions throw ResourceDefinitionError, not TypeError.
    expect(
      definitionIssues({
        form: { schema: [null, { type: 'section', columns: null, schema: null }] },
      }),
    ).toMatch(/not a schema node[\s\S]*columns must be integers[\s\S]*must be an array of nodes/);
    expect(
      definitionIssues({ infolist: { schema: [null, { type: 'tabs', tabs: [null] }] } }),
    ).toMatch(/not a schema node[\s\S]*not a tab/);
    expect(
      definitionIssues({
        actions: () => ({
          go: { kind: 'row', form: z.object({ x: z.string() }), fields: [null] },
        }),
      }),
    ).toMatch(/not a schema node/);
  });

  it('rejects bad actions', () => {
    const issuesOf = (actions: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      definitionIssues({ actions: () => actions, ...extra });
    expect(issuesOf({ delete: { kind: 'row' } })).toMatch(/"delete" is a built-in action name/);
    expect(issuesOf({ 'bad-name': { kind: 'row' } })).toMatch(/must be an identifier/);
    expect(issuesOf({ go: { kind: 'sideways' } })).toMatch(/kind must be one of/);
    expect(issuesOf({ go: { kind: 'bulk', placement: { table: false } } })).toMatch(
      /placement only applies to row actions/,
    );
    expect(issuesOf({ go: { kind: 'row', fields: [{ type: 'text', name: 'x' }] } })).toMatch(
      /fields need a form schema/,
    );
    expect(issuesOf({ go: { kind: 'row', form: z.object({ x: z.string() }) } })).toMatch(
      /a form needs fields/,
    );
    expect(
      issuesOf({
        go: {
          kind: 'row',
          form: z.object({ x: z.number() }),
          fields: [
            { type: 'text', name: 'y' },
            { type: 'belongsTo', name: 'x', relation: 'r' },
          ],
        },
      }),
    ).toMatch(/"y" is not a key of the action form[\s\S]*belongsTo fields are not supported/);
    // I2: action.form must not allow passthrough/catchall or reserved `_form` / non-identifier keys.
    expect(
      issuesOf({
        go: {
          kind: 'row',
          form: z.looseObject({ _form: z.string(), 'bad-key': z.string() }),
          fields: [{ type: 'text', name: '_form' }],
        },
      }),
    ).toMatch(
      /must not pass unknown keys through[\s\S]*"_form" is not a valid field name[\s\S]*"bad-key" is not a valid field name/,
    );
    expect(issuesOf({}, { table: { columns: [], actions: ['restore'] } })).toMatch(
      /"restore" needs softDeletes/,
    );
    expect(issuesOf({}, { table: { columns: [], bulkActions: ['edit'] } })).toMatch(
      /"edit" is not a built-in action here/,
    );
    expect(definitionIssues({ actions: () => [] })).toMatch(/must return an object/);
  });

  it('rejects bad query builder paths and infolists', () => {
    expect(
      definitionIssues({ table: { columns: [], queryBuilder: ['nope', 'name', 'name'] } }),
    ).toMatch(/queryBuilder\[0\]: "nope" is not a schema key[\s\S]*"name" appears twice/);
    expect(
      definitionIssues({
        infolist: {
          schema: [
            { type: 'text', field: 'nope' },
            { type: 'text', field: 'name', link: true },
            { type: 'money', field: 'count' },
          ],
        },
      }),
    ).toMatch(/not a schema key[\s\S]*link only applies to relation paths[\s\S]*needs a currency/);
    expect(
      definitionIssues({
        infolist: { schema: [{ type: 'wizard', steps: [{ label: 'A', schema: [] }] }] },
      }),
    ).toMatch(/a wizard is only allowed in forms/);
  });

  it('rejects bad global search and soft deletes', () => {
    expect(definitionIssues({ recordTitle: undefined, globalSearch: true })).toMatch(
      /globalSearch: needs a recordTitle/,
    );
    expect(definitionIssues({ globalSearch: { fields: [], limit: 50 } })).toMatch(
      /must not be empty[\s\S]*limit: must be an integer between 1 and 20/,
    );
    expect(definitionIssues({ softDeletes: true })).toMatch(/"deletedAt" is not a key of schema/);
    expect(
      definitionIssues({
        schema: z.object({ id: z.number().int(), name: z.string(), deletedAt: z.iso.datetime() }),
        softDeletes: true,
      }),
    ).toMatch(/must be a nullable date-time/);
    expect(
      definitionIssues({
        schema: z.object({
          id: z.number().int(),
          name: z.string(),
          removedAt: z.iso.datetime().nullable(),
        }),
        input: z.object({ name: z.string(), removedAt: z.iso.datetime().nullable() }),
        softDeletes: { field: 'removedAt' },
      }),
    ).toMatch(/input: "removedAt" is the soft-delete column/);
  });

  it('rejects bad relation managers', () => {
    expect(
      definitionIssues({
        relationManagers: { name: hasMany(() => issues, { inverse: 'assignee' }) },
      }),
    ).toMatch(/already a relation or a schema key/);
    expect(definitionIssues({ relationManagers: { things: { type: 'belongsTo' } } })).toMatch(
      /must be created with hasMany/,
    );
  });
});

describe('resolveActions / findAction / isActionVisible', () => {
  const names = (place: Parameters<typeof resolveActions>[1]) =>
    resolveActions(issues, place).map((action) => action.name);

  it('lists the buttons of each place: built-ins first, then custom actions', () => {
    expect(names('list')).toEqual(['create', 'importCsv']);
    expect(names('table')).toEqual(['edit', 'delete', 'restore', 'forceDelete', 'close']);
    expect(names('bulk')).toEqual(['delete', 'restore', 'forceDelete', 'assignToMe']);
    expect(names('view')).toEqual(['edit', 'delete', 'restore', 'forceDelete', 'close', 'reopen']);
    expect(names('edit')).toEqual(['view', 'delete', 'restore', 'forceDelete', 'close', 'reopen']);
    expect(resolveActions(peopleWithIssues, 'view').map((a) => a.name)).toEqual(['edit', 'delete']);
  });

  it('describes abilities and transports', () => {
    const byName = Object.fromEntries(resolveActions(issues, 'bulk').map((a) => [a.name, a]));
    expect(byName.delete).toMatchObject({
      ability: 'deleteAny',
      transport: { type: 'bulkDelete' },
    });
    expect(byName.restore).toMatchObject({ ability: 'restoreAny', appliesTo: 'trashed' });
    expect(byName.assignToMe).toMatchObject({
      ability: 'action.assignToMe',
      transport: { type: 'action' },
      confirmation: {},
      label: 'Assign to me',
      appliesTo: 'active',
    });
    const close = findAction(issues, 'close', 'row');
    expect(close).toMatchObject({
      hasForm: true,
      color: 'warning',
      confirmation: { title: 'Close the issue?' },
    });
    expect(findAction(issues, 'edit', 'row')).toMatchObject({
      transport: { type: 'navigate', view: 'edit' },
    });
  });

  it('finds an action only with its kind', () => {
    expect(findAction(issues, 'close', 'bulk')).toBeUndefined();
    expect(findAction(issues, 'nope', 'row')).toBeUndefined();
    expect(findAction(issues, 'toString', 'row')).toBeUndefined();
    expect(findAction(issues, 'restore', 'bulk')?.builtin).toBe('restore');
    expect(findAction(peopleWithIssues, 'restore', 'row')).toBeUndefined();
    expect(findAction(issues, 'create', 'row')).toBeUndefined();
  });

  it('evaluates visible on both ends, failing closed', () => {
    const can = () => true;
    const close = issues.actions.close;
    expect(isActionVisible(close, { record: { status: 'open' }, can })).toBe(true);
    expect(isActionVisible(close, { record: { status: 'closed' }, can })).toBe(false);
    expect(isActionVisible(undefined, { record: undefined, can })).toBe(true);
    const throwing = {
      kind: 'row' as const,
      visible: () => {
        throw new Error('boom');
      },
    };
    expect(isActionVisible(throwing, { record: undefined, can })).toBe(false);
    expect(
      isActionVisible({ kind: 'row', visible: 'yes' as never }, { record: undefined, can }),
    ).toBe(false);
  });
});

describe('Fase 2 types', () => {
  it('infers the custom actions, their kinds and form data', () => {
    expectTypeOf<ActionName<typeof issues>>().toEqualTypeOf<
      'close' | 'reopen' | 'importCsv' | 'assignToMe'
    >();
    expectTypeOf<ActionNamesOfKind<typeof issues, 'row'>>().toEqualTypeOf<'close' | 'reopen'>();
    expectTypeOf(issues.actions.close.kind).toEqualTypeOf<'row'>();
    expectTypeOf<ActionData<typeof issues.actions.close>>().toEqualTypeOf<{
      reason: string;
      notify: boolean;
    }>();
    expectTypeOf<ActionData<typeof issues.actions.reopen>>().toEqualTypeOf<undefined>();
    expectTypeOf<ActionFormData<undefined>>().toEqualTypeOf<undefined>();
    expectTypeOf(peopleWithIssues.actions).toEqualTypeOf<EmptyActions>();
  });

  it('keeps every resource assignable to AnyResource', () => {
    expectTypeOf(issues).toExtend<AnyResource>();
    expectTypeOf(peopleWithIssues).toExtend<AnyResource>();
  });

  it('types policies by the resource: action and field names', () => {
    type Policy = ResourcePolicy<typeof issues, { role: string }>;
    expectTypeOf<keyof NonNullable<Policy['actions']>>().toEqualTypeOf<
      'close' | 'reopen' | 'importCsv' | 'assignToMe'
    >();
    expectTypeOf<keyof NonNullable<Policy['fields']>>().toEqualTypeOf<
      'title' | 'status' | 'priority' | 'reason' | 'assigneeId'
    >();
    const policy: Policy = {
      update: (user, issue) => user.role === 'admin' || issue.status !== 'closed',
      actions: { close: (_user, issue) => issue.assignee?.name !== undefined },
      fields: { priority: (user) => user.role === 'admin' },
    };
    expect(policy.update).toBeTypeOf('function');
  });

  it('preserves literal inference in action fillForm and default (I4) and rejects mismatched form/fields (N8)', () => {
    const withEnumAction = defineResource('payments', {
      ...minimal,
      actions: ({ action }) => ({
        pay: action({
          kind: 'row',
          form: z.object({ method: z.enum(['card', 'wire']), reference: z.string().nullish() }),
          fields: [{ type: 'select', name: 'method', default: 'card' }],
          fillForm: ({ record }) => ({ method: 'card', reference: record?.name ?? null }),
        }),
        payDynamic: action({
          kind: 'header',
          form: z.object({ method: z.enum(['card', 'wire']) }),
          fields: [
            {
              type: 'select',
              name: 'method',
              default: ({ operation }) => (operation === 'action' ? 'wire' : 'card'),
            },
          ],
          fillForm: (_ctx) => ({ method: 'wire' }),
        }),
        ping: action({ kind: 'header' }),
      }),
    });
    expectTypeOf<ActionData<typeof withEnumAction.actions.pay>>().toEqualTypeOf<{
      method: 'card' | 'wire';
      reference?: string | null | undefined;
    }>();
    expectTypeOf<ActionData<typeof withEnumAction.actions.ping>>().toEqualTypeOf<undefined>();

    // N8 + I4 negative checks (never called at runtime).
    const _typeChecks = () =>
      defineResource('payments-bad', {
        ...minimal,
        actions: ({ action }) => ({
          // @ts-expect-error form requires non-empty fields
          emptyFields: action({ kind: 'row', form: z.object({ x: z.string() }), fields: [] }),
          // @ts-expect-error fillForm is not allowed without form
          noFormFill: action({ kind: 'row', fillForm: () => ({}) }),
          badEnum: action({
            kind: 'row',
            form: z.object({ method: z.enum(['card', 'wire']) }),
            fields: [{ type: 'select', name: 'method' }],
            // @ts-expect-error 'cash' is not in the enum
            fillForm: () => ({ method: 'cash' }),
          }),
        }),
      });
    expect(_typeChecks).toBeTypeOf('function');
  });

  it('types closures with the form values and the record', () => {
    defineResource('typed', {
      ...minimal,
      relations: { owner: belongsTo(() => people, { foreignKey: 'count' }) },
      form: {
        schema: [
          {
            type: 'section',
            visible: ({ record }) => {
              expectTypeOf(record?.count).toEqualTypeOf<number | undefined>();
              expectTypeOf(record?.owner?.name).toEqualTypeOf<string | undefined>();
              return true;
            },
            schema: [
              {
                type: 'text',
                name: 'name',
                visible: ({ get, record, operation }) => {
                  expectTypeOf(get('count')).toEqualTypeOf<number | null | undefined>();
                  expectTypeOf(operation).toEqualTypeOf<'create' | 'edit' | 'action'>();
                  return record?.owner?.name !== 'x';
                },
                afterStateUpdated: ({ state, set }) => {
                  expectTypeOf(state).toEqualTypeOf<string | null | undefined>();
                  set('count', 1);
                },
              },
            ],
          },
        ],
      },
    });
  });

  it('rejects mistakes at compile time', () => {
    const base = {
      model: 'Thing',
      schema: z.object({ id: z.number().int(), name: z.string(), status: z.enum(['a', 'b']) }),
      input: z.object({ name: z.string(), status: z.enum(['a', 'b']) }),
      table: { columns: [] },
    } as const;
    expect(() =>
      defineResource('typed', {
        ...base,
        form: {
          schema: [
            // @ts-expect-error get() only takes keys of the input
            { type: 'text', name: 'name', visible: ({ get }) => get('nope') === 1 },
            // @ts-expect-error default must fit the field
            { type: 'select', name: 'status', default: 'c' },
          ],
        },
        // @ts-expect-error custom actions are not listed in the table (built-ins only)
        table: { columns: [], actions: ['close'] },
        actions: ({ action }) => ({
          a: action({
            kind: 'row',
            form: z.object({ x: z.string() }),
            // @ts-expect-error not a key of the action form
            fields: [{ type: 'text', name: 'y' }],
          }),
        }),
      }),
    ).toThrow(ResourceDefinitionError);
    // @ts-expect-error not a relation of issues
    hasMany(() => issues, { inverse: 'nope' });
  });
});
