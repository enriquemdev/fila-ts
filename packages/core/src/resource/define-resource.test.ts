import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { type IdCodec, intId, uuidId } from '../protocol/ids.ts';
import { DEFAULT_PER_PAGE, DEFAULT_PER_PAGE_OPTIONS } from '../protocol/limits.ts';
import { people, tickets } from '../test/fixtures.ts';
import {
  belongsTo,
  defineResource,
  deriveUpdateSchema,
  ResourceDefinitionError,
} from './define-resource.ts';
import type {
  AnyResource,
  InferCreateData,
  InferId,
  InferInput,
  InferRecord,
  InferUpdateData,
  ResourcePath,
} from './types.ts';
import { deriveWhitelist } from './whitelist.ts';

const minimal = {
  model: 'Thing',
  schema: z.object({ id: z.number().int(), name: z.string(), count: z.number().int() }),
  input: z.object({ name: z.string(), count: z.number().int().default(0) }),
  table: { columns: [] },
} as const;

/** Runs `defineResource` with a definition that only fails at runtime (casts away the types). */
function definitionIssues(definition: Record<string, unknown>, name = 'things'): readonly string[] {
  try {
    defineResource(name, { ...minimal, ...definition } as never);
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error.issues;
    throw error;
  }
  return [];
}

describe('defineResource · defaults', () => {
  it('fills labels, id codec, pagination and empty sections', () => {
    const thing = defineResource('order-items', { ...minimal, model: 'OrderItem' });
    expect(thing.label).toBe('Order item');
    expect(thing.pluralLabel).toBe('Order items');
    expect(thing.id.kind).toBe('int');
    expect(thing.recordTitle).toBeUndefined();
    expect(thing.relations).toEqual({});
    expect(thing.table).toEqual({
      columns: [],
      filters: [],
      search: [],
      splitSearchTerms: true,
      defaultSort: [],
      perPageOptions: DEFAULT_PER_PAGE_OPTIONS,
      defaultPerPage: DEFAULT_PER_PAGE,
      headerActions: ['create'],
      actions: ['edit', 'delete'],
      bulkActions: ['delete'],
      queryBuilder: [],
    });
    expect(thing.form).toEqual({ fields: [], schema: [] });
    expect(thing.infolist).toEqual({ schema: [], entries: [] });
    expect(thing.actions).toEqual({});
    expect(thing.relationManagers).toEqual({});
    expect(thing.globalSearch).toBeUndefined();
    expect(thing.softDeletes).toBeUndefined();
    expect(Object.isFrozen(thing)).toBe(true);
    expect(Object.isFrozen(thing.table.columns)).toBe(true);
  });

  it('picks the first option as default page size when 10 is not offered', () => {
    const thing = defineResource('things', {
      ...minimal,
      table: { columns: [], perPageOptions: [25, 50] },
    });
    expect(thing.table.defaultPerPage).toBe(25);
  });

  it('keeps explicit labels and codecs', () => {
    const thing = defineResource('things', {
      ...minimal,
      schema: z.object({ id: z.uuid(), name: z.string() }),
      label: 'Gizmo',
      pluralLabel: 'Gizmos',
      id: uuidId(),
      recordTitle: 'name',
    });
    expect([thing.label, thing.pluralLabel, thing.id.kind, thing.recordTitle]).toEqual([
      'Gizmo',
      'Gizmos',
      'uuid',
      'name',
    ]);
  });
});

describe('deriveUpdateSchema', () => {
  it('makes every key optional and drops defaults, so PATCH {} changes nothing', () => {
    // zod's own .partial() would apply the default: {} → { status: 'pending' }.
    const input = z.object({
      status: z.enum(['pending', 'paid']).default('pending'),
      name: z.string().trim().min(2),
      phone: z
        .string()
        .nullish()
        .transform((value) => value || null),
    });
    expect(input.partial().parse({})).toEqual({ status: 'pending' });
    const update = deriveUpdateSchema(input);
    expect(update.parse({})).toEqual({});
    expect(update.parse({ name: '  Ada ' })).toEqual({ name: 'Ada' });
    expect(update.parse({ phone: '' })).toEqual({ phone: null });
    expect(update.safeParse({ name: 'A' }).success).toBe(false);
    expect(update.safeParse({ status: 'nope' }).success).toBe(false);
    expect(update.parse({ name: 'Ada', id: 99 })).toEqual({ name: 'Ada' });
  });

  it('keeps strict objects strict', () => {
    const update = deriveUpdateSchema(z.strictObject({ name: z.string() }));
    expect(update.safeParse({ name: 'x', id: 1 }).success).toBe(false);
  });

  it('refuses object-level refinements', () => {
    const input = z.object({ a: z.string(), b: z.string() }).refine((v) => v.a !== v.b);
    expect(() => deriveUpdateSchema(input)).toThrow(/define `update` explicitly/);
    expect(definitionIssues({ input })).toEqual([
      expect.stringMatching(/define `update` explicitly/),
    ]);
    expect(definitionIssues({ input, update: z.object({ a: z.string().optional() }) })).toEqual([]);
  });

  it.each([
    ['.nullable()', z.enum(['x', 'y']).default('x').nullable()],
    [
      '.transform()',
      z
        .enum(['x', 'y'])
        .default('x')
        .transform((value) => value),
    ],
    ['.pipe()', z.string().default('dflt').pipe(z.string().min(1))],
    ['.readonly()', z.boolean().default(true).readonly()],
  ])('refuses a default nested inside %s (PATCH {} would reset it)', (_label, schema) => {
    const input = z.object({ name: z.string(), nested: schema });
    expect(() => deriveUpdateSchema(input)).toThrow(/nested[\s\S]*define `update` explicitly/i);
    expect(definitionIssues({ input }).join('\n')).toMatch(/define `update` explicitly/);
  });

  it('never writes the primary key, even when input may set it (natural keys)', () => {
    const update = deriveUpdateSchema(z.object({ id: z.string(), name: z.string() }));
    expect(Object.keys(update.shape)).toEqual(['name']);
    expect(update.parse({ id: 'XX', name: 'Spain' })).toEqual({ name: 'Spain' });
    expectTypeOf<z.output<typeof update>>().toEqualTypeOf<{ name?: string | undefined }>();
  });

  it('checks an explicit update: no id, and {} must change nothing', () => {
    expect(
      definitionIssues({
        update: z.object({ id: z.number().optional(), name: z.string().optional() }),
      }),
    ).toEqual([expect.stringMatching(/update must not include `id`/)]);
    expect(
      definitionIssues({ update: z.object({ status: z.enum(['a', 'b']).default('a') }) }),
    ).toEqual([expect.stringMatching(/update fills in status when the body is \{\}/)]);
    expect(definitionIssues({ update: z.object({ name: z.string().optional() }) })).toEqual([]);
  });

  it('is what defineResource uses by default', () => {
    expect(people.update.parse({})).toEqual({});
    expect(people.input.parse({ name: 'Ada', email: 'ada@example.com' })).toMatchObject({
      status: 'active',
      active: true,
    });
  });
});

describe('defineResource · a field that can stop being writable must be optional in input (§14.2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  /** The closures' context, loosely typed (the definitions are cast: only runtime matters here). */
  type Context = {
    readonly operation: string;
    get(name: string): unknown;
    can(ability: string): boolean;
  };
  const define = (schema: readonly Record<string, unknown>[]) =>
    defineResource('things', { ...minimal, form: { schema } } as never);
  const warnings = () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    return () => warn.mock.calls.map((call) => String(call[0]));
  };

  it('warns about a field required in input that a value can hide or disable on create', () => {
    const calls = warnings();
    define([{ type: 'text', name: 'name', visible: ({ get }: Context) => get('count') === 1 }]);
    define([{ type: 'text', name: 'name', disabled: ({ get }: Context) => get('count') === 1 }]);
    define([{ type: 'text', name: 'name', visible: false }]);
    // A container hides it too (here: one that reads an ability).
    define([
      {
        type: 'section',
        visible: ({ can }: Context) => can('create'),
        schema: [{ type: 'text', name: 'name' }],
      },
    ]);
    expect(calls()).toHaveLength(4);
    expect(calls()[0]).toMatch(
      /resource "things": form field "name" can be hidden on create, but input requires it/,
    );
    expect(calls()[1]).toMatch(/form field "name" can be disabled on create/);
  });

  it('is quiet when the key is optional or defaulted, when only edit hides it, or in production', () => {
    const calls = warnings();
    // `count` has a `.default(0)`: hiding it on create just keeps the default.
    define([
      { type: 'text', name: 'name' },
      { type: 'number', name: 'count', visible: ({ get }: Context) => get('name') === 'x' },
    ]);
    define([
      { type: 'text', name: 'name', visible: ({ operation }: Context) => operation === 'create' },
      { type: 'text', name: 'count', disabled: ({ operation }: Context) => operation === 'edit' },
    ]);
    define([{ type: 'text', name: 'name', visible: true, disabled: false }]);
    vi.stubEnv('NODE_ENV', 'production');
    define([{ type: 'text', name: 'name', visible: false }]);
    expect(calls()).toEqual([]);
  });

  it('no longer warns about disabled fields being visual only (enforced since WP2.4)', () => {
    const calls = warnings();
    define([{ type: 'text', name: 'count', disabled: true }]);
    expect(calls()).toEqual([]);
  });
});

describe('defineResource · runtime checks', () => {
  it.each([
    ['a non-kebab name', { name: 'Things' }, /lower-case kebab-case/],
    ['a reserved name', { name: '_search' }, /lower-case kebab-case/],
    ['a bad model', { model: 'my model' }, /not a valid Prisma model name/],
    ['a schema without id', { schema: z.object({ name: z.string() }) }, /primary key `id`/],
    [
      'a $-prefixed key',
      { schema: z.object({ id: z.number(), $search: z.string() }) },
      /not a valid field name/,
    ],
    ['_form as a key', { input: z.object({ _form: z.string() }) }, /not a valid field name/],
    ['a loose input', { input: z.looseObject({ name: z.string() }) }, /must not pass unknown keys/],
    [
      'a loose update',
      { update: z.looseObject({ name: z.string() }) },
      /must not pass unknown keys/,
    ],
    ['an unknown recordTitle', { recordTitle: 'title' }, /recordTitle "title"/],
    [
      'an unknown column',
      { table: { columns: [{ type: 'text', field: 'nope' }] } },
      /columns\[0\]: "nope"/,
    ],
    [
      'an undeclared relation path',
      { table: { columns: [{ type: 'text', field: 'owner.name' }] } },
      /columns\[0\]/,
    ],
    [
      'a duplicated column',
      {
        table: {
          columns: [
            { type: 'text', field: 'name' },
            { type: 'text', field: 'name' },
          ],
        },
      },
      /appears twice/,
    ],
    [
      'an unknown filter field',
      { table: { columns: [], filters: [{ type: 'text', field: 'nope' }] } },
      /filters\[0\]/,
    ],
    [
      'duplicated filter names',
      {
        table: {
          columns: [],
          filters: [
            { type: 'text', field: 'name' },
            { type: 'select', field: 'name', options: [] },
          ],
        },
      },
      /two filters are named "name"/,
    ],
    ['an unknown search path', { table: { columns: [], search: ['nope'] } }, /search\[0\]/],
    [
      'a bad default sort',
      { table: { columns: [], defaultSort: [{ field: 'name', order: 'up' }] } },
      /"asc" or "desc"/,
    ],
    [
      'perPage options above the hard max',
      { table: { columns: [], perPageOptions: [10, 1500] } },
      /between 1 and 1000/,
    ],
    [
      'perPage options above the resource cap',
      { table: { columns: [], perPageOptions: [10, 500], maxPerPage: 200 } },
      /500 must be an integer between 1 and 200/,
    ],
    [
      'a maxPerPage above the hard max',
      { table: { columns: [], maxPerPage: 5000 } },
      /table.maxPerPage must be an integer between 1 and 1000/,
    ],
    ['empty perPage options', { table: { columns: [], perPageOptions: [] } }, /must not be empty/],
    [
      'a default page size not offered',
      { table: { columns: [], defaultPerPage: 30 } },
      /not one of perPageOptions/,
    ],
    [
      'an unknown form field',
      { form: { fields: [{ type: 'text', name: 'count2' }] } },
      /not a key of input/,
    ],
    [
      'a duplicated form field',
      {
        form: {
          fields: [
            { type: 'text', name: 'name' },
            { type: 'text', name: 'name' },
          ],
        },
      },
      /appears twice/,
    ],
  ])('rejects %s', (_label, definition, message) => {
    const { name, ...rest } = definition as { name?: string };
    expect(definitionIssues(rest, name).join('\n')).toMatch(message);
  });

  it('checks relations and the fields that use them', () => {
    const owner = () => people;
    const issues = definitionIssues({
      relations: {
        owner: belongsTo(owner, { foreignKey: 'ownerId' }),
        name: belongsTo(owner, { foreignKey: 'count' }),
        broken: { type: 'hasMany', resource: owner, foreignKey: 'count' },
      },
      table: {
        columns: [],
        filters: [
          { type: 'select', field: 'count', relation: 'missing' },
          { type: 'select', field: 'name', relation: 'owner' },
        ],
      },
      form: { fields: [{ type: 'belongsTo', name: 'name', relation: 'owner' }] },
    });
    expect(issues).toEqual([
      'relation "owner": foreign key "ownerId" is not a key of schema',
      'relation "name" has the same name as a schema key',
      'relation "broken" must be created with belongsTo()',
      'table.filters[0]: unknown relation "missing"',
      'table.filters[1]: a relation select filter must use the foreign key "ownerId" as field',
      'form.fields[0]: a belongsTo field must be named after the foreign key "ownerId"',
    ]);
  });

  it('lists every problem in one error', () => {
    expect(() =>
      defineResource('Bad', {
        ...minimal,
        recordTitle: 'nope',
        table: { columns: [{ type: 'text', field: 'x' }] },
      } as never),
    ).toThrow(/Invalid resource "Bad":\n {2}- name "Bad"[\s\S]*recordTitle[\s\S]*columns\[0\]/);
  });
});

describe('defineResource · types', () => {
  it('infers records, inputs, ids and paths', () => {
    type Person = InferRecord<typeof people>;
    expectTypeOf<Person>().toEqualTypeOf<{
      id: number;
      name: string;
      email: string;
      phone: string | null;
      status: 'active' | 'blocked';
      active: boolean;
      score: number;
      stock: number;
      balance: string;
      birthday: string | null;
      createdAt: string;
    }>();
    expectTypeOf<InferInput<typeof people>>().toEqualTypeOf<{
      name: string;
      email: string;
      phone?: string | null | undefined;
      status?: 'active' | 'blocked' | undefined;
      active?: boolean | undefined;
    }>();
    expectTypeOf<InferCreateData<typeof people>['status']>().toEqualTypeOf<'active' | 'blocked'>();
    expectTypeOf<InferUpdateData<typeof people>>().toEqualTypeOf<{
      name?: string | undefined;
      email?: string | undefined;
      phone?: string | null | undefined;
      status?: 'active' | 'blocked' | undefined;
      active?: boolean | undefined;
    }>();
    expectTypeOf<InferId<typeof people>>().toEqualTypeOf<number>();
    expectTypeOf(people.name).toEqualTypeOf<'people'>();
    expectTypeOf(people.id).toEqualTypeOf<IdCodec<'int', number>>();
  });

  it('types relation paths and embedded related records', () => {
    expectTypeOf<ResourcePath<typeof tickets>>().toEqualTypeOf<
      | 'id'
      | 'title'
      | 'assigneeId'
      | 'createdAt'
      | `assignee.${keyof InferRecord<typeof people> & string}`
    >();
    type Ticket = InferRecord<typeof tickets>;
    expectTypeOf<Ticket['assignee']>().toEqualTypeOf<
      Partial<InferRecord<typeof people>> | null | undefined
    >();
    expectTypeOf(tickets.relations.assignee.foreignKey).toEqualTypeOf<'assigneeId'>();
  });

  it('uses the codec type for ids', () => {
    const things = defineResource('things', {
      ...minimal,
      schema: z.object({ id: z.uuid(), name: z.string() }),
      id: uuidId(),
    });
    expectTypeOf<InferId<typeof things>>().toEqualTypeOf<string>();
  });

  it('rejects references to fields that do not exist', () => {
    const base = {
      model: 'Order',
      schema: z.object({
        id: z.number().int(),
        reference: z.string(),
        qty: z.number(),
        customerId: z.number().int(),
      }),
      input: z.object({ reference: z.string() }),
      relations: { customer: belongsTo(() => people, { foreignKey: 'customerId' }) },
    } as const;
    // Each attempt also fails at runtime: in defineResource, or in deriveWhitelist (field types).
    const attempt = (run: () => AnyResource) =>
      expect(() => deriveWhitelist(run())).toThrow(ResourceDefinitionError);

    attempt(() =>
      defineResource('a', {
        ...base,
        // @ts-expect-error a column on a field that does not exist
        table: { columns: [{ type: 'text', field: 'refrence' }] },
      }),
    );
    attempt(() =>
      defineResource('b', {
        ...base,
        // @ts-expect-error a relation path to an attribute the target does not have
        table: { columns: [{ type: 'text', field: 'customer.nope' }] },
      }),
    );
    attempt(() =>
      defineResource('c', {
        ...base,
        // @ts-expect-error a path through an undeclared relation
        table: { columns: [], filters: [{ type: 'text', field: 'owner.name' }] },
      }),
    );
    attempt(() =>
      defineResource('d', {
        ...base,
        table: { columns: [] },
        // @ts-expect-error a form field that is not in the input schema
        form: { fields: [{ type: 'text', name: 'qty' }] },
      }),
    );
    attempt(() =>
      defineResource('e', {
        ...base,
        // @ts-expect-error recordTitle must be a string field
        recordTitle: 'qty',
        table: { columns: [] },
      }),
    );
    attempt(() =>
      defineResource('f', {
        ...base,
        table: {
          columns: [],
          // @ts-expect-error a select filter on an unknown relation
          filters: [{ type: 'select', field: 'customerId', relation: 'owner' }],
        },
      }),
    );
    attempt(() =>
      defineResource('g', {
        ...base,
        // @ts-expect-error defaultSort on an unknown field
        table: { columns: [], defaultSort: [{ field: 'nope', order: 'asc' }] },
      }),
    );
    expect(() =>
      // @ts-expect-error belongsTo checks the target's attributes
      belongsTo(() => people, { foreignKey: 'customerId', titleAttribute: 'nope' }),
    ).not.toThrow();
    // Only plain strings are searchable: numbers and enums are rejected by the types.
    attempt(() =>
      defineResource('h', {
        ...base,
        // @ts-expect-error search on a number field and on an unknown field
        table: { columns: [], search: ['qty', 'nope'] },
      }),
    );
    expect(() =>
      deriveWhitelist(
        defineResource('i', {
          ...base,
          table: { columns: [], search: ['reference', 'customer.email'] },
        }),
      ),
    ).not.toThrow();
    expect(intId().kind).toBe('int');
  });
});

// ── cyclic relations (WP1.0 review I1) ──────────────────────────────────────────────────────────
// A self relation and an A↔B pair: with the schema overload of `belongsTo` none of these consts
// is implicitly `any` (TS7022), and the paths through the relations are still checked.

const categorySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  parentId: z.number().int().nullable(),
});
const categories = defineResource('categories', {
  model: 'Category',
  recordTitle: 'name',
  schema: categorySchema,
  input: z.object({ name: z.string(), parentId: z.number().int().nullable() }),
  relations: {
    parent: belongsTo<typeof categorySchema>((): AnyResource => categories, {
      foreignKey: 'parentId',
      titleAttribute: 'name',
    }),
  },
  table: {
    columns: [
      { type: 'text', field: 'name' },
      { type: 'text', field: 'parent.name', sortable: true },
    ],
    search: ['name', 'parent.name'],
  },
});

const memberSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  teamId: z.number().int(),
});
const crewSchema = z.object({ id: z.number().int(), title: z.string(), ownerId: z.number().int() });
const members = defineResource('members', {
  model: 'Member',
  schema: memberSchema,
  input: z.object({ email: z.string(), teamId: z.number().int() }),
  relations: {
    team: belongsTo<typeof crewSchema>((): AnyResource => crews, {
      foreignKey: 'teamId',
      titleAttribute: 'title',
    }),
  },
  table: { columns: [{ type: 'text', field: 'team.title' }] },
});
const crews = defineResource('crews', {
  model: 'Crew',
  schema: crewSchema,
  input: z.object({ title: z.string(), ownerId: z.number().int() }),
  relations: {
    owner: belongsTo<typeof memberSchema>((): AnyResource => members, {
      foreignKey: 'ownerId',
      titleAttribute: 'email',
    }),
  },
  table: { columns: [{ type: 'text', field: 'owner.email' }] },
});

describe('belongsTo · cyclic relations', () => {
  it('types records and paths through the schema', () => {
    type Category = InferRecord<typeof categories>;
    expectTypeOf<Category['parentId']>().toEqualTypeOf<number | null>();
    expectTypeOf<NonNullable<Category['parent']>>().toEqualTypeOf<
      Partial<{ id: number; name: string; parentId: number | null }>
    >();
    expectTypeOf<'parent.name'>().toExtend<ResourcePath<typeof categories>>();
    expectTypeOf<'parent.nope'>().not.toExtend<ResourcePath<typeof categories>>();
    expectTypeOf<'team.title'>().toExtend<ResourcePath<typeof members>>();
    expectTypeOf<'owner.email'>().toExtend<ResourcePath<typeof crews>>();
  });

  it('checks attributes against the schema and resolves the target at runtime', () => {
    expect(() =>
      belongsTo<typeof categorySchema>((): AnyResource => categories, {
        foreignKey: 'parentId',
        // @ts-expect-error not an attribute of the target schema
        titleAttribute: 'nope',
      }),
    ).not.toThrow();
    // The target's attributes are only resolved by deriveWhitelist (the thunk may be unset before).
    expect(() =>
      deriveWhitelist(
        defineResource('categories-bad', {
          model: 'Category',
          schema: categorySchema,
          input: categories.input,
          relations: categories.relations,
          // @ts-expect-error unknown path through the cyclic relation
          table: { columns: [{ type: 'text', field: 'parent.nope' }] },
        }),
      ),
    ).toThrow(/"nope" is not a key of resource "categories"/);
    expect(categories.relations.parent.resource()).toBe(categories);
    expect(members.relations.team.resource()).toBe(crews);
    expect(crews.relations.owner.resource()).toBe(members);
    const whitelist = deriveWhitelist(categories);
    expect(whitelist.relations.get('parent')).toMatchObject({
      resource: 'categories',
      titleAttribute: 'name',
    });
    expect(whitelist.fields.get('parent.name')).toMatchObject({ nullable: true, searchable: true });
  });
});
