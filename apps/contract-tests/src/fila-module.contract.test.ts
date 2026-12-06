/**
 * Live HTTP contract test between `@fila-ts/react` (`createFilaDataProvider`,
 * `relationOptionsParams`, `fetchRelationOptions`) and a real `@fila-ts/nest` `FilaModule`
 * instance served over Express (in-memory Prisma delegate, no database required).
 */
import 'reflect-metadata';
import {
  belongsTo,
  defineResource,
  getRecordAbilities,
  MAX_IN_VALUES,
  MAX_OPTIONS,
  type MeResponse,
  type ModelMetadata,
  meResponseSchema,
  serializeOptionsQuery,
  stringId,
} from '@fila-ts/core';
import {
  defineResourceServer,
  FilaExceptionFilter,
  FilaModule,
  type PrismaClientLike,
} from '@fila-ts/nest';
import {
  createFilaDataProvider,
  type FilaDataProvider,
  fetchRelationOptions,
  getFormErrors,
  isFilaHttpError,
} from '@fila-ts/react';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
  input: z.object({ name: z.string().min(2), email: z.email() }),
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    search: ['name', 'email'],
  },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
    ],
  },
});

const countries = defineResource('countries', {
  model: 'Country',
  id: stringId(),
  recordTitle: 'name',
  schema: z.object({ id: z.string(), name: z.string() }),
  input: z.object({ id: stringId().schema, name: z.string().min(1) }),
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    search: ['name'],
    splitSearchTerms: false,
  },
  form: {
    fields: [
      { type: 'text', name: 'id' },
      { type: 'text', name: 'name' },
    ],
  },
});

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    customerId: z.number().int(),
    countryId: z.string().nullable(),
    notes: z.string().nullable(),
  }),
  input: z.object({
    reference: z.string().trim().min(3).max(50),
    customerId: customers.id.schema,
    countryId: countries.id.schema.nullable().default(null),
    notes: z
      .string()
      .trim()
      .nullish()
      .transform((v) => v || null),
  }),
  relations: {
    customer: belongsTo(() => customers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
      searchable: ['name', 'email'],
    }),
    country: belongsTo(() => countries, {
      foreignKey: 'countryId',
      titleAttribute: 'name',
      searchable: ['name'],
    }),
  },
  table: {
    columns: [{ type: 'text', field: 'reference', sortable: true }],
    search: ['reference'],
  },
  form: {
    fields: [
      { type: 'text', name: 'reference' },
      { type: 'belongsTo', name: 'customerId', relation: 'customer', searchable: true },
      { type: 'belongsTo', name: 'countryId', relation: 'country', searchable: true },
      { type: 'textarea', name: 'notes' },
    ],
  },
});

const scalar = (
  name: string,
  type: string,
  extra: Partial<{
    isRequired: boolean;
    isId: boolean;
    isUnique: boolean;
    hasDefaultValue: boolean;
  }> = {},
) => ({
  name,
  kind: 'scalar' as const,
  type,
  isList: false,
  isRequired: extra.isRequired ?? true,
  isId: extra.isId ?? false,
  isUnique: extra.isUnique ?? false,
  isReadOnly: false,
  hasDefaultValue: extra.hasDefaultValue ?? false,
  isUpdatedAt: false,
});

const relation = (name: string, type: string, foreignKey: string, isRequired: boolean) => ({
  name,
  kind: 'object' as const,
  type,
  isList: false,
  isRequired,
  isId: false,
  isUnique: false,
  isReadOnly: false,
  hasDefaultValue: false,
  isUpdatedAt: false,
  relationFromFields: [foreignKey],
  relationToFields: ['id'],
});

const contractMetadata: ModelMetadata = {
  models: {
    Customer: {
      name: 'Customer',
      dbName: null,
      primaryKey: ['id'],
      fields: {
        id: scalar('id', 'Int', { isId: true, hasDefaultValue: true }),
        name: scalar('name', 'String'),
        email: scalar('email', 'String', { isUnique: true }),
      },
      uniqueFields: [['email']],
    },
    Country: {
      name: 'Country',
      dbName: null,
      primaryKey: ['id'],
      fields: {
        id: scalar('id', 'String', { isId: true }),
        name: scalar('name', 'String'),
      },
      uniqueFields: [],
    },
    Order: {
      name: 'Order',
      dbName: null,
      primaryKey: ['id'],
      fields: {
        id: scalar('id', 'Int', { isId: true, hasDefaultValue: true }),
        reference: scalar('reference', 'String', { isUnique: true }),
        customerId: scalar('customerId', 'Int'),
        countryId: scalar('countryId', 'String', { isRequired: false }),
        notes: scalar('notes', 'String', { isRequired: false }),
        customer: relation('customer', 'Customer', 'customerId', true),
        country: relation('country', 'Country', 'countryId', false),
      },
      uniqueFields: [['reference']],
    },
  },
  enums: {},
  constraints: {
    Order_reference_key: { model: 'Order', kind: 'unique', fields: ['reference'] },
    Customer_email_key: { model: 'Customer', kind: 'unique', fields: ['email'] },
  },
};

type Row = Record<string, unknown>;

function prismaKnownError(code: string, meta: Record<string, unknown>) {
  const err = new Error(`Prisma ${code}`);
  err.name = 'PrismaClientKnownRequestError';
  return Object.assign(err, { code, meta });
}

function matchesWhere(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'AND') {
      const parts = Array.isArray(cond) ? cond : [cond];
      if (!parts.every((part) => matchesWhere(row, part as Record<string, unknown>))) return false;
      continue;
    }
    if (key === 'OR') {
      const parts = Array.isArray(cond) ? cond : [cond];
      if (!parts.some((part) => matchesWhere(row, part as Record<string, unknown>))) return false;
      continue;
    }
    const val = row[key];
    if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
      const obj = cond as Record<string, unknown>;
      if ('in' in obj && Array.isArray(obj.in)) {
        if (!obj.in.includes(val)) return false;
        continue;
      }
      if ('contains' in obj && typeof obj.contains === 'string') {
        const hay = typeof val === 'string' ? val.toLowerCase() : '';
        const needle = obj.contains.replaceAll(/\\([%_\\])/g, '$1').toLowerCase();
        if (!hay.includes(needle)) return false;
        continue;
      }
      if ('not' in obj) {
        if (val === obj.not) return false;
        continue;
      }
    }
    if (val !== cond) return false;
  }
  return true;
}

function createInMemoryPrisma() {
  const store: {
    customer: Row[];
    country: Row[];
    order: Row[];
    nextOrderId: number;
  } = {
    customer: [],
    country: [],
    order: [],
    nextOrderId: 1,
  };

  const reset = () => {
    store.customer = Array.from({ length: MAX_IN_VALUES + 10 }, (_, i) => ({
      id: i + 1,
      name: i === 0 ? 'Ada Lovelace' : i === 1 ? 'Alan Turing' : `Customer ${i + 1}`,
      email: i === 0 ? 'ada@example.org' : i === 1 ? 'alan@example.com' : `c${i + 1}@example.com`,
    }));
    store.country = [
      { id: 'us,ca', name: 'North America' },
      { id: 'es', name: 'Spain' },
      { id: 'w0 w1 w2 w3 w4 w5 w6 w7 w8 w9', name: 'w0 w1 w2 w3 w4 w5 w6 w7 w8 w9' },
    ];
    store.order = [
      { id: 1, reference: 'ORD-001', customerId: 1, countryId: 'es', notes: 'Initial' },
    ];
    store.nextOrderId = 2;
  };
  reset();

  const attachRelations = (row: Row, select?: Record<string, unknown>): Row => {
    const out: Row = { ...row };
    if (select?.customer) {
      out.customer = store.customer.find((c) => c.id === row.customerId) ?? null;
    }
    if (select?.country) {
      out.country = store.country.find((c) => c.id === row.countryId) ?? null;
    }
    return out;
  };

  const makeDelegate = (table: 'customer' | 'country' | 'order') => ({
    findMany: async (args?: {
      where?: Record<string, unknown>;
      take?: number;
      skip?: number;
      select?: Record<string, unknown>;
    }) => {
      let rows = store[table].filter((r) => matchesWhere(r, args?.where));
      if (args?.skip) rows = rows.slice(args.skip);
      if (args?.take !== undefined) rows = rows.slice(0, args.take);
      return table === 'order' ? rows.map((r) => attachRelations(r, args?.select)) : rows;
    },
    findFirst: async (args?: {
      where?: Record<string, unknown>;
      select?: Record<string, unknown>;
    }) => {
      const found = store[table].find((r) => matchesWhere(r, args?.where)) ?? null;
      if (!found) return null;
      return table === 'order' ? attachRelations(found, args?.select) : found;
    },
    count: async (args?: { where?: Record<string, unknown> }) =>
      store[table].filter((r) => matchesWhere(r, args?.where)).length,
    create: async (args: { data: Row }) => {
      if (table === 'order') {
        if (store.order.some((o) => o.reference === args.data.reference)) {
          throw prismaKnownError('P2002', {
            driverAdapterError: { cause: { constraint: { index: 'Order_reference_key' } } },
          });
        }
        const created: Row = {
          id: store.nextOrderId++,
          countryId: null,
          notes: null,
          ...args.data,
        };
        store.order.push(created);
        return created;
      }
      store[table].push(args.data);
      return args.data;
    },
    update: async (args: { where: Record<string, unknown>; data: Row }) => {
      const idx = store[table].findIndex((r) => matchesWhere(r, args.where));
      if (idx === -1) throw prismaKnownError('P2025', {});
      const next = { ...store[table][idx], ...args.data };
      store[table][idx] = next;
      return next;
    },
    delete: async (args: { where: Record<string, unknown> }) => {
      const idx = store[table].findIndex((r) => matchesWhere(r, args.where));
      if (idx === -1) throw prismaKnownError('P2025', {});
      const [removed] = store[table].splice(idx, 1);
      return removed;
    },
    deleteMany: async (args?: { where?: Record<string, unknown> }) => {
      const before = store[table].length;
      store[table] = store[table].filter((r) => !matchesWhere(r, args?.where));
      return { count: before - store[table].length };
    },
  });

  const client: Record<string, unknown> = {
    customer: makeDelegate('customer'),
    country: makeDelegate('country'),
    order: makeDelegate('order'),
    $transaction: async (arg: unknown) => {
      if (typeof arg === 'function') {
        const snapshot = {
          customer: store.customer.map((r) => ({ ...r })),
          country: store.country.map((r) => ({ ...r })),
          order: store.order.map((r) => ({ ...r })),
          nextOrderId: store.nextOrderId,
        };
        try {
          return await (arg as (tx: unknown) => Promise<unknown>)(client);
        } catch (error) {
          store.customer = snapshot.customer;
          store.country = snapshot.country;
          store.order = snapshot.order;
          store.nextOrderId = snapshot.nextOrderId;
          throw error;
        }
      }
      if (Array.isArray(arg)) return Promise.all(arg);
      return [];
    },
  };

  return { prisma: client as unknown as PrismaClientLike, reset };
}

describe('client ↔ real FilaModule HTTP contract', () => {
  const { prisma, reset } = createInMemoryPrisma();
  let app: INestApplication;
  let dp: FilaDataProvider;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [
        FilaModule.forRoot({
          prisma,
          getUser: () => ({ id: 'contract-user' }),
          describeUser: () => ({ id: 'contract-user', name: 'Contract user' }),
          resources: [
            customers,
            // Countries can be listed and picked, never written (WP2.1 policies).
            defineResourceServer(countries, {
              policy: {
                viewAny: () => true,
                view: () => true,
                create: () => false,
                update: () => false,
                delete: () => false,
                deleteAny: () => false,
              },
            }),
            defineResourceServer(orders, {
              scope: () => ({ reference: { not: 'ORD-FORBIDDEN' } }),
            }),
          ],
          metadata: contractMetadata,
          path: 'admin',
        }),
      ],
      providers: [{ provide: APP_FILTER, useExisting: FilaExceptionFilter }],
    }).compile();

    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    const port = typeof address === 'object' && address ? address.port : 0;
    dp = createFilaDataProvider({
      apiUrl: `http://127.0.0.1:${port}/api/admin`,
      resources: [customers, countries, orders],
    });
  });

  beforeEach(() => {
    reset();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('options/:relation works end-to-end with repeated ids, commas in string ids, and > MAX_IN_VALUES chunking', async () => {
    const multiple = await fetchRelationOptions(dp, {
      resource: 'orders',
      relation: 'customer',
      ids: [2, 1],
    });
    expect(multiple).toEqual([
      { value: 2, label: 'Alan Turing' },
      { value: 1, label: 'Ada Lovelace' },
    ]);

    // String ids with commas survive ?ids=us%2Cca&ids=es intact.
    const withComma = await fetchRelationOptions(dp, {
      resource: 'orders',
      relation: 'country',
      ids: ['us,ca', 'es'],
    });
    expect(withComma).toEqual([
      { value: 'us,ca', label: 'North America' },
      { value: 'es', label: 'Spain' },
    ]);

    // > MAX_OPTIONS and > MAX_IN_VALUES ids chunked by MAX_IN_VALUES succeed against real FilaModule.
    const manyIds = Array.from({ length: MAX_IN_VALUES + 5 }, (_, i) => i + 1);
    expect(manyIds.length).toBeGreaterThan(MAX_OPTIONS);
    const resolvedMany = await fetchRelationOptions(dp, {
      resource: 'orders',
      relation: 'customer',
      ids: manyIds,
    });
    expect(resolvedMany).toHaveLength(MAX_IN_VALUES + 5);
    expect(resolvedMany[0]).toEqual({ value: 1, label: 'Ada Lovelace' });
    expect(resolvedMany[MAX_IN_VALUES + 4]).toEqual({
      value: MAX_IN_VALUES + 5,
      label: `Customer ${MAX_IN_VALUES + 5}`,
    });

    // custom() with URLSearchParams from serializeOptionsQuery works directly.
    const raw = await dp.custom<{ data: { value: number; label: string }[] }>({
      url: 'orders/options/customer',
      method: 'get',
      query: serializeOptionsQuery({ ids: [1, 2] }),
    });
    expect(raw.data.data).toEqual([
      { value: 1, label: 'Ada Lovelace' },
      { value: 2, label: 'Alan Turing' },
    ]);
  });

  it('options/:relation search respects target splitSearchTerms (bounds > 8 words so server never returns 400)', async () => {
    const tenWords = 'w0 w1 w2 w3 w4 w5 w6 w7 w8 w9';

    // Target `customers` splits terms (default true): client caps to 8 words → server responds 200.
    const customerMatches = await fetchRelationOptions(dp, {
      resource: 'orders',
      relation: 'customer',
      search: tenWords,
      splitTerms: customers.table.splitSearchTerms,
    });
    expect(customerMatches).toEqual([]);

    // Target `countries` disables splitting: client sends all 10 words → server matches and responds 200.
    const countryMatches = await fetchRelationOptions(dp, {
      resource: 'orders',
      relation: 'country',
      search: tenWords,
      splitTerms: countries.table.splitSearchTerms,
    });
    expect(countryMatches).toEqual([{ value: tenWords, label: tenWords }]);
  });

  it('CRUD and error contract: create, partial PATCH, 404, 422 FK/unique, and 403 forbidden', async () => {
    // Create + getOne + partial PATCH
    const created = await dp.create({
      resource: 'orders',
      variables: { reference: 'ORD-200', customerId: 1, countryId: 'es', notes: 'Hello' },
    });
    expect(created.data).toMatchObject({
      reference: 'ORD-200',
      customerId: 1,
      countryId: 'es',
      notes: 'Hello',
    });

    const patched = await dp.update({
      resource: 'orders',
      id: created.data.id as number,
      variables: { notes: 'Patched only' },
    });
    expect(patched.data).toMatchObject({
      reference: 'ORD-200',
      customerId: 1,
      notes: 'Patched only',
    });

    // 404 not found
    await expect(dp.getOne({ resource: 'orders', id: 99999 })).rejects.toMatchObject({
      statusCode: 404,
      code: 'not_found',
    });

    // 422 FK error mapped under foreign key `customerId`
    const fkErr = await dp
      .create({
        resource: 'orders',
        variables: { reference: 'ORD-BADFK', customerId: 99999 },
      })
      .catch((e: unknown) => e);
    expect(fkErr).toMatchObject({ statusCode: 422, code: 'validation' });
    expect(getFormErrors(fkErr, ['reference', 'customerId'])).toEqual({
      fieldErrors: { customerId: ['The selected customer does not exist'] },
      formErrors: [],
    });

    // 422 unique error mapped under `reference`
    const dupErr = await dp
      .create({
        resource: 'orders',
        variables: { reference: 'ORD-001', customerId: 1 },
      })
      .catch((e: unknown) => e);
    expect(dupErr).toMatchObject({ statusCode: 422, code: 'unique' });
    expect(getFormErrors(dupErr, ['reference', 'customerId'])).toEqual({
      fieldErrors: { reference: ['Has already been taken'] },
      formErrors: [],
    });

    // 403 forbidden when write leaves scope → form-level error
    const forbiddenErr = await dp
      .create({
        resource: 'orders',
        variables: { reference: 'ORD-FORBIDDEN', customerId: 1 },
      })
      .catch((e: unknown) => e);
    expect(forbiddenErr).toMatchObject({ statusCode: 403, code: 'forbidden' });
    expect(getFormErrors(forbiddenErr, ['reference', 'customerId']).formErrors).toHaveLength(1);
  });

  it('GET /_me and $abilities: the client reads what the server sends (WP2.1)', async () => {
    const me = await dp.custom<MeResponse>({ url: '_me', method: 'get' });
    const parsed = meResponseSchema.parse(me.data);
    expect(parsed.user).toEqual({ id: 'contract-user', name: 'Contract user' });
    expect(parsed.resources.countries).toEqual({
      viewAny: true,
      create: false,
      deleteAny: false,
      actions: {},
      fields: {},
    });
    expect(parsed.resources.orders).toMatchObject({ viewAny: true, create: true });

    const order = await dp.getOne({ resource: 'orders', id: 1 });
    expect(getRecordAbilities(order.data)).toEqual({
      view: true,
      update: true,
      delete: true,
      actions: {},
      fields: {},
    });
    const list = await dp.getList({ resource: 'countries' });
    expect(list.data.map((row) => getRecordAbilities(row)?.update)).toEqual([false, false, false]);

    // The policy answers 403 before the body is validated, as a FilaHttpError.
    const denied = await dp
      .create({ resource: 'countries', variables: { id: '', name: '' } })
      .catch((error: unknown) => error);
    expect(isFilaHttpError(denied) && denied.statusCode).toBe(403);
    expect(isFilaHttpError(denied) && denied.code).toBe('forbidden');
  });
});
