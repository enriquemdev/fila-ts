import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { stringId } from '../protocol/ids.ts';
import { decimalString } from '../protocol/values.ts';
import { metadata, people, tickets } from '../test/fixtures.ts';
import { belongsTo, defineResource, ResourceDefinitionError } from './define-resource.ts';
import type { ModelMetadata } from './metadata.ts';
import type { AnyResource } from './types.ts';
import { deriveWhitelist } from './whitelist.ts';

function issues(resource: () => AnyResource, meta?: ModelMetadata): readonly string[] {
  try {
    deriveWhitelist(resource(), meta);
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error.issues;
    throw error;
  }
  return [];
}

/** `metadata` with a few fields of `Person` replaced (`undefined` removes the field). */
function withPersonFields(fields: Record<string, unknown>): ModelMetadata {
  const merged = Object.entries({ ...metadata.models.Person.fields, ...fields }).filter(
    ([, value]) => value !== undefined,
  );
  return {
    ...metadata,
    models: {
      ...metadata.models,
      Person: { ...metadata.models.Person, fields: Object.fromEntries(merged) },
    },
  } as ModelMetadata;
}

describe('deriveWhitelist · without metadata', () => {
  const whitelist = deriveWhitelist(people);
  const field = (path: string) => whitelist.fields.get(path);

  it('always lets clients filter by id (getMany)', () => {
    expect(field('id')).toMatchObject({
      type: 'id',
      filterable: true,
      sortable: false,
      operators: ['eq', 'ne', 'in', 'nin'],
    });
    expect(field('id')?.idCodec?.kind).toBe('int');
  });

  it('derives types, flags and operators from the schema and the table', () => {
    expect(field('name')).toEqual({
      path: 'name',
      type: 'string',
      nullable: false,
      filterable: true,
      sortable: true,
      searchable: true,
      operators: ['eq', 'ne', 'in', 'nin', 'contains', 'ncontains', 'startswith', 'endswith'],
    });
    expect(field('phone')).toMatchObject({
      type: 'string',
      nullable: true,
      filterable: true,
      sortable: false,
      searchable: true,
      operators: expect.arrayContaining(['null', 'nnull']),
    });
    expect(field('status')).toMatchObject({
      type: 'enum',
      values: ['active', 'blocked'],
      operators: ['eq', 'ne', 'in', 'nin'],
    });
    expect(field('active')).toMatchObject({ type: 'boolean', operators: ['eq', 'ne'] });
    expect(field('stock')).toMatchObject({
      type: 'number',
      numberKind: 'int',
      sortable: false,
      filterable: true,
    });
    expect(field('balance')).toMatchObject({
      type: 'number',
      numberKind: 'decimal',
      sortable: true,
    });
    expect(field('birthday')).toMatchObject({ type: 'date', nullable: true });
    expect(field('createdAt')).toMatchObject({
      type: 'datetime',
      sortable: true,
      filterable: true,
    });
  });

  it('only lists fields the resource uses', () => {
    expect([...whitelist.fields.keys()].sort()).toEqual(
      [
        'active',
        'balance',
        'birthday',
        'createdAt',
        'email',
        'id',
        'name',
        'phone',
        'score',
        'status',
        'stock',
      ].sort(),
    );
    expect(whitelist.fields.get('__proto__')).toBeUndefined();
    expect(whitelist.fields.get('constructor')).toBeUndefined();
  });

  it('makes defaultSort fields sortable even when no column marks them (protocol.md §3)', () => {
    const resource = defineResource('things', {
      model: 'Thing',
      schema: z.object({ id: z.number().int(), name: z.string(), createdAt: z.iso.datetime() }),
      input: z.object({ name: z.string() }),
      table: {
        columns: [{ type: 'text', field: 'name' }],
        defaultSort: [
          { field: 'createdAt', order: 'desc' },
          { field: 'id', order: 'asc' },
        ],
      },
    });
    const derived = deriveWhitelist(resource);
    expect(derived.fields.get('createdAt')?.sortable).toBe(true);
    expect(derived.fields.get('id')?.sortable).toBe(true);
    expect(derived.fields.get('name')?.sortable ?? false).toBe(false);
  });

  it('carries search, sort and pagination settings, and the selected columns', () => {
    expect(whitelist.search).toEqual({ fields: ['name', 'email', 'phone'], splitTerms: true });
    expect(whitelist.defaultSort).toEqual([{ field: 'createdAt', order: 'desc' }]);
    expect(whitelist.perPage).toEqual({ default: 10, options: [10, 25, 50, 100], max: 100 });
    expect(whitelist.select).toEqual(Object.keys(people.schema.shape));
    expect(whitelist.relations.size).toBe(0);
    expect(Object.isFrozen(whitelist)).toBe(true);
  });

  it('allows relation paths only through belongsTo, with the target types', () => {
    const ticketList = deriveWhitelist(tickets);
    expect(ticketList.fields.get('assignee.name')).toMatchObject({
      type: 'string',
      // assigneeId is nullable: without an assignee the attribute reads as NULL.
      nullable: true,
      relation: 'assignee',
      sortable: true,
      filterable: false,
    });
    expect(ticketList.fields.get('assignee.email')).toMatchObject({
      searchable: true,
      relation: 'assignee',
    });
    expect(ticketList.fields.get('assigneeId')).toMatchObject({
      type: 'id',
      nullable: true,
      filterable: true,
      operators: ['eq', 'ne', 'in', 'nin', 'null', 'nnull'],
    });
    expect(ticketList.relations.get('assignee')).toEqual({
      name: 'assignee',
      kind: 'belongsTo',
      resource: 'people',
      model: 'Person',
      foreignKey: 'assigneeId',
      idCodec: people.id,
      titleAttribute: 'name',
      searchFields: ['name', 'email'],
      select: ['id', 'name', 'status'],
    });
  });
});

describe('deriveWhitelist · checks without metadata', () => {
  const base = {
    model: 'Person',
    schema: people.schema,
    input: z.object({ name: z.string() }),
  } as const;

  it.each([
    ['search on a number', { columns: [], search: ['score'] }, /only string fields are searchable/],
    ['search on an enum', { columns: [], search: ['status'] }, /only string fields are searchable/],
    [
      'search on a decimal string',
      { columns: [], search: ['balance'] },
      /only string fields are searchable/,
    ],
    [
      'a ternary on a string',
      { columns: [], filters: [{ type: 'ternary', field: 'name' }] },
      /needs a boolean field/,
    ],
    [
      'a nullable ternary on a required field',
      { columns: [], filters: [{ type: 'ternary', field: 'name', nullable: true }] },
      /needs a nullable field/,
    ],
    [
      'a date range on a string',
      { columns: [], filters: [{ type: 'dateRange', field: 'name' }] },
      /needs a date or datetime/,
    ],
    [
      'a text filter on a number',
      { columns: [], filters: [{ type: 'text', field: 'score' }] },
      /needs a string field/,
    ],
    [
      'a select on a string without options',
      { columns: [], filters: [{ type: 'select', field: 'name' }] },
      /needs options/,
    ],
    [
      'a select on a date',
      { columns: [], filters: [{ type: 'select', field: 'createdAt', options: [] }] },
      /use a dateRange/,
    ],
    [
      'select options of the wrong type',
      {
        columns: [],
        filters: [{ type: 'select', field: 'score', options: [{ value: 'x', label: 'x' }] }],
      },
      /not a valid number/,
    ],
    [
      'select options outside the enum',
      {
        columns: [],
        filters: [{ type: 'select', field: 'status', options: [{ value: 'gone', label: 'x' }] }],
      },
      /not a valid enum/,
    ],
    [
      'a boolean column on a string',
      { columns: [{ type: 'boolean', field: 'name' }] },
      /boolean column needs a boolean/,
    ],
    [
      'a money column on a string',
      { columns: [{ type: 'money', field: 'name', currency: 'EUR' }] },
      /money column needs a number/,
    ],
    [
      'a badge color for an unknown value',
      { columns: [{ type: 'badge', field: 'status', colors: { deleted: 'danger' } }] },
      /"deleted" is not a value of "status"/,
    ],
    [
      'sorting by a non-scalar',
      {
        columns: [{ type: 'text', field: 'name' }],
        defaultSort: [{ field: 'name', order: 'asc' }],
      },
      null,
    ],
  ])('reports %s', (_label, table, message) => {
    const found = issues(() => defineResource('people', { ...base, table } as never));
    if (message === null) expect(found).toEqual([]);
    else expect(found.join('\n')).toMatch(message);
  });

  it('checks form fields against their input types', () => {
    const found = issues(() =>
      defineResource('people', {
        ...base,
        input: z.object({
          name: z.string(),
          score: z.number(),
          active: z.boolean(),
          status: z.string(),
        }),
        table: { columns: [] },
        form: {
          fields: [
            { type: 'toggle', name: 'name' },
            { type: 'text', name: 'score' },
            { type: 'number', name: 'active' },
            { type: 'select', name: 'status' },
          ],
        },
      }),
    );
    expect(found).toEqual([
      'form.fields[0]: a toggle field needs a boolean input; "name" is string',
      'form.fields[1]: a text field needs a string input; "score" is number',
      'form.fields[2]: a number field needs a number input; "active" is boolean',
      'form.fields[3]: a select field needs options unless its input is an enum',
    ]);
  });

  it('checks recordTitle, relation titles and the id codec', () => {
    expect(
      issues(() =>
        defineResource('people', {
          ...base,
          recordTitle: 'phone',
          schema: people.schema.extend({ id: z.string() }),
          table: { columns: [] },
        }),
      ),
    ).toEqual(['primary key: "id" is a string in the schema, but its id codec is int']);
    const untitled = defineResource('untitled', {
      model: 'Untitled',
      schema: z.object({ id: z.number(), score: z.number() }),
      input: z.object({ score: z.number() }),
      table: { columns: [] },
    });
    const pointing = (options: Record<string, unknown>) => () =>
      defineResource('pointers', {
        model: 'Pointer',
        schema: z.object({ id: z.number(), targetId: z.number() }),
        input: z.object({ targetId: z.number() }),
        relations: { target: belongsTo(() => untitled, { foreignKey: 'targetId', ...options }) },
        table: { columns: [] },
      });
    expect(issues(pointing({}))).toEqual([
      'relation "target": set titleAttribute, or recordTitle on resource "untitled"',
    ]);
    expect(issues(pointing({ titleAttribute: 'score' }))).toEqual([
      'relation "target": "untitled.score" must be a string field (title / search)',
    ]);
    // WP1.2 review I5: `searchable: []` would make `options?search=` a QueryCompileError (500).
    const titled = defineResource('titled', {
      model: 'Titled',
      recordTitle: 'name',
      schema: z.object({ id: z.number(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: { columns: [] },
    });
    const pointingAtTitled = (options: Record<string, unknown>) => () =>
      defineResource('pointers', {
        model: 'Pointer',
        schema: z.object({ id: z.number(), targetId: z.number() }),
        input: z.object({ targetId: z.number() }),
        relations: { target: belongsTo(() => titled, { foreignKey: 'targetId', ...options }) },
        table: { columns: [] },
      });
    expect(issues(pointingAtTitled({ searchable: [] }))).toEqual([
      'relation "target": searchable must list at least one field (omit it to search by the title)',
    ]);
    expect(issues(pointingAtTitled({ searchable: ['name'] }))).toEqual([]);
    expect(issues(pointing({ titleAttribute: 'nope' }))).toEqual([
      'relation "target": "nope" is not a key of resource "untitled"',
    ]);
  });

  it('reports a relation whose target is not initialized yet', () => {
    const found = issues(() =>
      defineResource('pointers', {
        model: 'Pointer',
        schema: z.object({ id: z.number(), targetId: z.number() }),
        input: z.object({ targetId: z.number() }),
        relations: {
          target: belongsTo(() => undefined as unknown as AnyResource, { foreignKey: 'targetId' }),
        },
        table: { columns: [] },
      }),
    );
    expect(found).toEqual([
      'relation "target": resource() returned no resource (circular import evaluated too early?)',
    ]);
  });
});

describe('deriveWhitelist · with metadata', () => {
  it('accepts resources that match the database', () => {
    expect(issues(() => people, metadata)).toEqual([]);
    expect(issues(() => tickets, metadata)).toEqual([]);
  });

  it('lets the database decide number kinds (I4); nullability must agree (Gate F1 I3)', () => {
    const meta = withPersonFields({
      score: { ...metadata.models.Person.fields.score, type: 'Decimal' },
    });
    const whitelist = deriveWhitelist(people, meta);
    expect(whitelist.fields.get('score')).toMatchObject({ numberKind: 'decimal' });
    expect(whitelist.fields.get('phone')).toMatchObject({
      nullable: true,
      operators: expect.arrayContaining(['null', 'nnull']),
    });
    expect(whitelist.fields.get('name')?.nullable).toBe(false);
  });

  it.each([
    [
      'a missing model',
      () => defineResource('people', { ...people, model: 'Human' } as never),
      /model "Human" does not exist/,
    ],
    [
      'a field missing in the model',
      () => people,
      /"phone" does not exist in model Person/,
      { phone: undefined },
    ],
    [
      'an enum missing from the metadata',
      () => people,
      /enum Other is missing/,
      { status: { ...metadata.models.Person.fields.status, type: 'Other' } },
    ],
    [
      'a type that differs',
      () => people,
      /"score" is a number in the schema but String in the database/,
      { score: { ...metadata.models.Person.fields.score, type: 'String' } },
    ],
    [
      'a JSON field used as a filter',
      () => people,
      /"active" has no filterable or sortable type/,
      { active: { ...metadata.models.Person.fields.active, type: 'Json' } },
    ],
    [
      'an id that is not the primary key',
      () => people,
      /"id" is not the primary key/,
      { id: { ...metadata.models.Person.fields.id, isId: false } },
    ],
  ] as const)('reports %s', (_label, resource, message, fields?: Record<string, unknown>) => {
    expect(issues(resource, fields ? withPersonFields(fields) : metadata).join('\n')).toMatch(
      message,
    );
  });

  it('reports enum values that differ from the database', () => {
    const meta: ModelMetadata = { ...metadata, enums: { PersonStatus: ['active', 'archived'] } };
    expect(issues(() => people, meta).join('\n')).toMatch(
      /enum values of "status" \(active, blocked\) differ from enum PersonStatus in the database \(active, archived\)/,
    );
  });

  it('reports schema keys that are relations and writable keys the database owns', () => {
    const found = issues(
      () =>
        defineResource('people', {
          model: 'Person',
          schema: z.object({ id: z.number(), name: z.string(), tickets: z.array(z.unknown()) }),
          input: z.object({
            id: z.number(),
            name: z.string(),
            updatedAt: z.iso.datetime(),
            tickets: z.array(z.unknown()),
            secret: z.string(),
          }),
          table: { columns: [] },
        }),
      metadata,
    );
    expect(found).toEqual([
      'input: "id" is a generated primary key and cannot be written',
      'input: "updatedAt" is @updatedAt and cannot be written',
      'input: "tickets" is a relation; write its foreign key instead',
      'input: "secret" does not exist in model Person',
      'update: "updatedAt" is @updatedAt and cannot be written',
      'update: "tickets" is a relation; write its foreign key instead',
      'update: "secret" does not exist in model Person',
      'schema: "tickets" is a relation; declare it in `relations` instead',
    ]);
  });

  it('checks relations against the database', () => {
    const relation =
      (foreignKey: string, model = 'Ticket') =>
      () =>
        defineResource('tickets', {
          model,
          schema: z.object({
            id: z.number().int(),
            title: z.string(),
            assigneeId: z.number().int().nullable(),
          }),
          input: z.object({ title: z.string() }),
          relations: {
            assignee: belongsTo(() => people, { foreignKey: foreignKey as 'assigneeId' }),
          },
          table: { columns: [] },
        });
    expect(issues(relation('assigneeId'), metadata)).toEqual([]);
    expect(issues(relation('title'), metadata).join('\n')).toMatch(
      /foreign key "title" is not a key|database foreign key is \[assigneeId\], not "title"/,
    );
    const wrongTarget: ModelMetadata = {
      ...metadata,
      models: {
        ...metadata.models,
        Ticket: {
          ...metadata.models.Ticket,
          fields: {
            ...metadata.models.Ticket.fields,
            assignee: { ...metadata.models.Ticket.fields.assignee, type: 'Ticket' },
          },
        },
      },
    };
    expect(issues(relation('assigneeId'), wrongTarget).join('\n')).toMatch(
      /points to Ticket in the database/,
    );
  });

  describe('foreign keys written without a belongsTo (Gate F1 I1)', () => {
    const ticketsWith = (relations: boolean, input: z.ZodObject) =>
      defineResource('tickets', {
        model: 'Ticket',
        recordTitle: 'title',
        schema: z.object({
          id: z.number().int(),
          title: z.string(),
          assigneeId: z.number().int().nullable(),
        }),
        input,
        ...(relations
          ? { relations: { assignee: belongsTo(() => people, { foreignKey: 'assigneeId' }) } }
          : {}),
        table: { columns: [] },
      });
    const withKey = z.object({ title: z.string(), assigneeId: z.number().int().nullable() });

    it('rejects an input key that is the foreign key of an undeclared relation', () => {
      expect(issues(() => ticketsWith(false, withKey), metadata)).toEqual([
        expect.stringMatching(
          /^input: "assigneeId" is the foreign key of relation "assignee" in the database; declare it with `belongsTo`/,
        ),
        // `update` defaults to the partial `input`.
        expect.stringMatching(/^update: "assigneeId" is the foreign key of relation "assignee"/),
      ]);
    });

    it('rejects it in update too', () => {
      const resource = defineResource('tickets', {
        model: 'Ticket',
        schema: z.object({ id: z.number().int(), title: z.string() }),
        input: z.object({ title: z.string() }),
        update: z.object({ assigneeId: z.number().int() }),
        table: { columns: [] },
      });
      expect(issues(() => resource, metadata)).toEqual([
        expect.stringMatching(/^update: "assigneeId" is the foreign key of relation "assignee"/),
      ]);
    });

    it('accepts it with the belongsTo declared, and without the key in input', () => {
      expect(issues(() => ticketsWith(true, withKey), metadata)).toEqual([]);
      expect(issues(() => ticketsWith(false, z.object({ title: z.string() })), metadata)).toEqual(
        [],
      );
    });

    it('does not check without metadata (the server always passes it)', () => {
      expect(issues(() => ticketsWith(false, withKey))).toEqual([]);
    });
  });

  describe('nullability must match the database (Gate F1 I3)', () => {
    it('rejects a nullable schema field over a required column', () => {
      const meta = withPersonFields({
        phone: { ...metadata.models.Person.fields.phone, isRequired: true },
      });
      expect(issues(() => people, meta)).toContain(
        'schema: "phone" is nullable in the schema but required in the database; remove `.nullable()`/`.optional()` or make the column optional',
      );
    });

    it('rejects a non-nullable schema field over an optional column', () => {
      const meta = withPersonFields({
        name: { ...metadata.models.Person.fields.name, isRequired: false },
      });
      expect(issues(() => people, meta)).toEqual([
        'schema: "name" is optional in the database but not nullable in the schema; add `.nullable()` (the record can carry null)',
      ]);
    });

    it('is not an error without metadata, where the schema decides', () => {
      expect(issues(() => people)).toEqual([]);
    });
  });

  it('checks the id codec against the key type', () => {
    const things = defineResource('people', {
      model: 'Person',
      id: stringId(),
      schema: z.object({ id: z.string(), name: z.string(), balance: decimalString() }),
      input: z.object({ name: z.string() }),
      table: { columns: [] },
    });
    expect(issues(() => things, metadata)).toEqual([
      'primary key: "id" is Int in the database; the string id codec does not fit',
    ]);
  });
});
