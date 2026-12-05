/**
 * WP1.1 review I6, against real Postgres: mapped names (`@map`, `@@map`, `@@unique(map:)`,
 * `@unique(map:)`), uuid and natural string ids, a relational scope combined with an `or` group,
 * `uniqueWhere` outside the scope (P2025 → 404), the data errors (P2000/P2007/P2020 → 422) and the
 * startup rejection of text operators on `@db.Uuid` (I3). Models: Workshop, Gadget, Country in
 * extra.prisma.
 */
import {
  type AnyResource,
  belongsTo,
  decimalString,
  defineResource,
  deriveWhitelist,
  type FilaErrorBody,
  type ModelMetadata,
  parseListQuery,
  parseOptionsQuery,
  type QueryParams,
  ResourceDefinitionError,
  stringId,
  uuidId,
} from '@fila-ts/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { prismaErrorToFilaError } from '../../prisma/errors.ts';
import { createRecordSerializer } from '../../prisma/serialize.ts';
import { compileOptionsQuery, createListQueryCompiler, toOption, uniqueWhere } from '../compile.ts';
import type { WhereInput } from '../types.ts';
import { connect, type Delegate, type FixtureClient, generatedMetadata } from './db.ts';

const workshops = defineResource('workshops', {
  model: 'Workshop',
  id: uuidId(),
  recordTitle: 'name',
  schema: z.object({ id: z.string(), name: z.string(), city: z.string().nullable() }),
  input: z.object({ name: z.string(), city: z.string().nullable() }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'city' },
    ],
    search: ['name', 'city'],
    filters: [{ type: 'text', field: 'city' }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

const gadgets = defineResource('gadgets', {
  model: 'Gadget',
  id: uuidId(),
  recordTitle: 'label',
  schema: z.object({
    id: z.string(),
    label: z.string(),
    code: z.string(),
    serial: z.string().nullable(),
    price: decimalString(),
    madeOn: z.iso.date().nullable(),
    workshopId: z.string().nullable(),
  }),
  input: z.object({
    label: z.string(),
    code: z.string(),
    price: decimalString(),
    workshopId: uuidId().schema.nullable(),
  }),
  relations: {
    workshop: belongsTo(() => workshops, {
      foreignKey: 'workshopId',
      titleAttribute: 'name',
      searchable: ['name'],
    }),
  },
  table: {
    columns: [
      { type: 'text', field: 'label', sortable: true },
      { type: 'text', field: 'code', sortable: true },
      { type: 'text', field: 'workshop.name', sortable: true },
      { type: 'date', field: 'madeOn', sortable: true },
    ],
    search: ['label', 'workshop.name'],
    filters: [
      { type: 'select', field: 'workshopId', relation: 'workshop', multiple: true },
      { type: 'text', field: 'code' },
      { type: 'text', field: 'workshop.city', label: 'City' },
      { type: 'dateRange', field: 'madeOn' },
    ],
  },
  form: { fields: [{ type: 'text', name: 'label' }] },
});

const countries = defineResource('countries', {
  model: 'Country',
  id: stringId({ maxLength: 2, pattern: /^[A-Z]{2}$/ }),
  recordTitle: 'name',
  schema: z.object({ id: z.string(), name: z.string() }),
  input: z.object({ id: z.string(), name: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    search: ['name'],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

let prisma: FixtureClient;
let metadata: ModelMetadata;
const ids = new Map<string, string>();
const idOf = (key: string): string => {
  const value = ids.get(key);
  if (!value) throw new Error(`no id for ${key}`);
  return value;
};

function runtime(resource: AnyResource) {
  const whitelist = deriveWhitelist(resource, metadata);
  return {
    whitelist,
    compiler: createListQueryCompiler(whitelist, metadata),
    serialize: createRecordSerializer(whitelist, metadata),
  };
}

const delegates = (): Record<string, Delegate> => ({
  workshops: prisma.workshop,
  gadgets: prisma.gadget,
  countries: prisma.country,
});

async function list(resource: AnyResource, params: QueryParams, scope?: WhereInput) {
  const { compiler, serialize } = runtime(resource);
  const parsed = parseListQuery({ perPage: '100', ...params }, compiler.whitelist);
  if (!parsed.ok) throw new Error(`parse failed: ${JSON.stringify(parsed.error)}`);
  const query = compiler.list(parsed.value, { scope });
  const delegate = delegates()[resource.name] as Delegate;
  const [rows, total] = (await prisma.$transaction([
    delegate.findMany(query.findMany),
    delegate.count(query.count),
  ])) as [Record<string, unknown>[], number];
  expect(total).toBe(rows.length);
  return rows.map(serialize);
}

/** The protocol error a Prisma call fails with. */
async function failure(run: () => Promise<unknown>): Promise<FilaErrorBody | undefined> {
  try {
    await run();
  } catch (error) {
    return prismaErrorToFilaError(error, metadata);
  }
  throw new Error('expected the call to fail');
}

beforeAll(async () => {
  ({ prisma } = await connect());
  metadata = await generatedMetadata();
  for (const [name, city] of [
    ['North Works', 'Madrid'],
    ['South Works', 'Sevilla'],
    ['Nowhere', null],
  ] as const) {
    ids.set(name, (await prisma.workshop.create({ data: { name, city } })).id as string);
  }
  const gadgetRows: [string, string, string, string | null, string | null][] = [
    ['Sprocket', 'SPR', '1.50', 'North Works', '2026-03-01'],
    ['Widget', 'WID', '999.99', 'North Works', null],
    ['Gizmo', 'GIZ', '0.01', 'South Works', '2026-03-02'],
    ['Doohickey', 'DOO', '10.00', null, null],
    ['Widget', 'W2', '5.00', 'Nowhere', '2026-03-03'],
  ];
  for (const [label, code, price, workshop, madeOn] of gadgetRows) {
    const gadget = await prisma.gadget.create({
      data: {
        label,
        code,
        price,
        workshopId: workshop ? idOf(workshop) : null,
        madeOn: madeOn ? new Date(madeOn) : null,
      },
    });
    ids.set(`${label}/${code}`, gadget.id as string);
  }
  await prisma.country.createMany({
    data: [
      { id: 'ES', name: 'Spain' },
      { id: 'FR', name: 'France' },
      { id: 'PT', name: 'Portugal' },
    ],
  });
});

afterAll(async () => {
  await prisma?.$disconnect();
});

describe('mapped names in the generated metadata', () => {
  it('keeps Prisma names and records the database names', () => {
    expect(metadata.models.Workshop?.dbName).toBe('workshops');
    expect(metadata.models.Workshop?.fields.name?.dbName).toBe('workshop_name');
    expect(metadata.models.Gadget?.fields.label?.dbName).toBe('gadget_label');
    expect(metadata.models.Gadget?.fields.serial?.nativeType?.[0]).toBe('Uuid');
    expect(metadata.models.Gadget?.uniqueFields).toEqual([['label', 'code']]);
    expect(metadata.constraints).toMatchObject({
      workshops_pkey: { model: 'Workshop', kind: 'primaryKey', fields: ['id'] },
      gadget_label_code_uq: { model: 'Gadget', kind: 'unique', fields: ['label', 'code'] },
      country_name_uq: { model: 'Country', kind: 'unique', fields: ['name'] },
      gadgets_workshop_id_fkey: { model: 'Gadget', kind: 'foreignKey', fields: ['workshopId'] },
    });
  });
});

describe('lists over mapped columns, uuid and string ids', () => {
  it('sorts, searches and filters by mapped columns and through the relation', async () => {
    const bySort = await list(gadgets, { sort: '-workshop.name,label' });
    // NULLs first in `desc`, as Postgres orders them (protocol §4).
    expect(bySort.map((g) => `${g.label}/${g.code}`)).toEqual([
      'Doohickey/DOO',
      'Gizmo/GIZ',
      'Widget/W2',
      'Sprocket/SPR',
      'Widget/WID',
    ]);
    const search = await list(gadgets, { search: 'works widg', sort: 'code' });
    expect(search.map((g) => g.code)).toEqual(['WID']);
    const city = await list(gadgets, {
      filters: JSON.stringify([{ field: 'workshop.city', operator: 'eq', value: 'MADRID' }]),
      sort: 'code',
    });
    expect(city.map((g) => g.code)).toEqual(['SPR', 'WID']);
  });

  it('filters uuid ids and uuid foreign keys (getMany, select with relation)', async () => {
    const widget = idOf('Widget/WID');
    const getMany = await list(gadgets, {
      filters: JSON.stringify([
        { field: 'id', operator: 'in', value: [widget.toUpperCase(), idOf('Gizmo/GIZ')] },
      ]),
      sort: 'code',
    });
    expect(getMany.map((g) => g.id)).toEqual([idOf('Gizmo/GIZ'), widget]);
    const byWorkshop = await list(gadgets, {
      filters: JSON.stringify([
        { field: 'workshopId', operator: 'in', value: [idOf('South Works'), idOf('Nowhere')] },
      ]),
      sort: 'code',
    });
    expect(byWorkshop.map((g) => g.code)).toEqual(['GIZ', 'W2']);
    expect(byWorkshop[0]).toMatchObject({
      madeOn: '2026-03-02',
      price: '0.01',
      workshop: { id: idOf('South Works'), name: 'South Works' },
    });
  });

  it('a malformed uuid in a filter is a 400 from the parser, never a P2007', () => {
    const { whitelist } = runtime(gadgets);
    const parsed = parseListQuery(
      { filters: JSON.stringify([{ field: 'id', operator: 'eq', value: 'nope' }]) },
      whitelist,
    );
    expect(parsed.ok).toBe(false);
  });

  it('natural string ids', async () => {
    const rows = await list(countries, {
      filters: JSON.stringify([{ field: 'id', operator: 'in', value: ['PT', 'ES', 'XX'] }]),
      sort: 'name',
    });
    expect(rows).toEqual([
      { id: 'PT', name: 'Portugal' },
      { id: 'ES', name: 'Spain' },
    ]);
  });
});

describe('relational scope with an or group', () => {
  it('ANDs the scope with the whole filter tree', async () => {
    const scope = { workshop: { city: { not: null } } };
    const filters = JSON.stringify([
      {
        operator: 'or',
        value: [
          { field: 'code', operator: 'startswith', value: 'w' },
          { field: 'workshop.city', operator: 'eq', value: 'sevilla' },
        ],
      },
    ]);
    const scoped = await list(gadgets, { filters, sort: 'code' }, scope);
    expect(scoped.map((g) => g.code)).toEqual(['GIZ', 'WID']);
    const unscoped = await list(gadgets, { filters, sort: 'code' });
    expect(unscoped.map((g) => g.code)).toEqual(['GIZ', 'W2', 'WID']);
  });
});

describe('scope value objects (WP1.2 review I2)', () => {
  it('a real Prisma Decimal and a Date are valid scope values', async () => {
    const sprocket = await prisma.gadget.findUniqueOrThrow({ where: { id: idOf('Sprocket/SPR') } });
    const scope = { price: { gte: sprocket.price }, madeOn: { lte: new Date('2026-03-02') } };
    const scoped = await list(gadgets, { sort: 'code' }, scope);
    expect(scoped.map((g) => g.code)).toEqual(['SPR']);
  });

  it('a Map or a class instance in AND is rejected: Postgres would have returned every row', async () => {
    expect((await list(gadgets, {})).length).toBe(5);
    class Active {
      readonly code = 'SPR';
    }
    for (const scope of [{ AND: [new Map([['code', 'SPR']])] }, { AND: [new Active()] }]) {
      await expect(list(gadgets, {}, scope as never)).rejects.toThrow(/plain object/);
    }
  });
});

describe('uniqueWhere (WP1.1 review I1)', () => {
  const scope = { workshop: { city: 'Madrid' } };

  it('updates and deletes inside the scope', async () => {
    const sprocket = idOf('Sprocket/SPR');
    const updated = await prisma.gadget.update({
      where: uniqueWhere(scope, sprocket),
      data: { price: '2.50' },
    });
    expect(String(updated.price)).toBe('2.5');
  });

  it('outside the scope: P2025 → 404, and nothing changes', async () => {
    const gizmo = idOf('Gizmo/GIZ');
    expect(
      await failure(() =>
        prisma.gadget.update({ where: uniqueWhere(scope, gizmo), data: { price: '7.00' } }),
      ),
    ).toMatchObject({ statusCode: 404, code: 'not_found' });
    expect(
      await failure(() => prisma.gadget.delete({ where: uniqueWhere(scope, gizmo) })),
    ).toMatchObject({ statusCode: 404, code: 'not_found' });
    const row = await prisma.gadget.findUniqueOrThrow({ where: { id: gizmo } });
    expect(String(row.price)).toBe('0.01');
  });

  it('a string id without scope', async () => {
    const row = await prisma.country.update({
      where: uniqueWhere(undefined, 'FR'),
      data: { name: 'France' },
    });
    expect(row.id).toBe('FR');
  });
});

describe('Prisma errors on mapped constraints and native types', () => {
  it('P2002 on @@unique(map:) → 422 on every field of the constraint', async () => {
    expect(
      await failure(() =>
        prisma.gadget.create({ data: { label: 'Gizmo', code: 'GIZ', price: '1.00' } }),
      ),
    ).toEqual({
      statusCode: 422,
      message: 'Validation failed',
      code: 'unique',
      errors: { label: ['Has already been taken'], code: ['Has already been taken'] },
    });
  });

  it('P2002 on @unique(map:) of a string-id model → 422 on the field', async () => {
    expect(
      await failure(() => prisma.country.create({ data: { id: 'XX', name: 'Spain' } })),
    ).toMatchObject({ code: 'unique', errors: { name: ['Has already been taken'] } });
    expect(
      await failure(() => prisma.country.create({ data: { id: 'ES', name: 'Elsewhere' } })),
    ).toMatchObject({ code: 'unique', errors: { id: ['Has already been taken'] } });
  });

  it.each([
    ['P2000 too long for VarChar(3)', { label: 'L', code: 'ABCD', price: '1' }, /too long/],
    ['P2020 out of Decimal(5, 2)', { label: 'L', code: 'AB', price: '12345.67' }, /out of range/],
    ['P2007 not a uuid', { label: 'L', code: 'AB', price: '1', serial: 'nope' }, /invalid format/],
  ])('%s → 422 _form', async (_label, data, message) => {
    const body = await failure(() => prisma.gadget.create({ data }));
    expect(body).toMatchObject({ statusCode: 422, code: 'validation' });
    expect(body?.errors?._form?.[0]).toMatch(message);
    expect(JSON.stringify(body)).not.toMatch(/character varying|numeric field|syntax/);
  });

  it('P2003 on a mapped foreign key (onDelete: Restrict) → 409', async () => {
    expect(
      await failure(() => prisma.workshop.delete({ where: { id: idOf('Nowhere') } })),
    ).toMatchObject({ statusCode: 409, code: 'conflict' });
  });
});

describe('options over uuid ids (compileOptionsQuery, WP1.1 review I7)', () => {
  const options = async (params: QueryParams, scope?: WhereInput) => {
    const { whitelist } = runtime(gadgets);
    const relation = whitelist.relations.get('workshop');
    if (!relation) throw new Error('no relation');
    const parsed = parseOptionsQuery(params, relation.idCodec);
    if (!parsed.ok) return parsed.error;
    const rows = (await prisma.workshop.findMany(
      compileOptionsQuery(relation, parsed.value, scope),
    )) as Record<string, unknown>[];
    return rows.map((row) => toOption(relation, row));
  };

  it('search on a mapped column, ordered by title then id', async () => {
    expect(await options({ search: 'works' })).toEqual([
      { value: idOf('North Works'), label: 'North Works' },
      { value: idOf('South Works'), label: 'South Works' },
    ]);
  });

  it('ids in any case, inside the target scope', async () => {
    const north = idOf('North Works');
    expect(
      await options({ ids: [north.toUpperCase(), idOf('Nowhere')] }, { city: { not: null } }),
    ).toEqual([{ value: north, label: 'North Works' }]);
    expect(await options({ ids: ['nope'] })).toMatchObject({
      statusCode: 400,
      errors: { 'ids.0': [expect.any(String)] },
    });
  });
});

describe('startup rejects text operators on @db.Uuid (WP1.1 review I3)', () => {
  it('searching or filtering a String @db.Uuid column is a ResourceDefinitionError', () => {
    const serials = defineResource('serials', {
      model: 'Gadget',
      id: uuidId(),
      schema: z.object({ id: z.string(), label: z.string(), serial: z.string().nullable() }),
      input: z.object({ label: z.string() }),
      table: {
        columns: [{ type: 'text', field: 'label' }],
        search: ['label', 'serial'],
        filters: [{ type: 'text', field: 'serial' }],
      },
      form: { fields: [{ type: 'text', name: 'label' }] },
    });
    const whitelist = deriveWhitelist(serials, metadata);
    let error: unknown;
    try {
      createListQueryCompiler(whitelist, metadata);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ResourceDefinitionError);
    expect((error as ResourceDefinitionError).issues).toEqual([
      expect.stringMatching(/^"serial" is String @db\.Uuid: /),
    ]);
  });

  it('…because Postgres has no ILIKE on uuid: at runtime it would be a 500', async () => {
    expect(
      await failure(() =>
        prisma.gadget.findMany({ where: { serial: { contains: 'x', mode: 'insensitive' } } }),
      ),
    ).toMatchObject({ statusCode: 500, code: 'internal' });
  });
});
