/**
 * The example resources against the metadata fila-prisma-generator writes for the example schema
 * (apps/example-api/src/generated/fila/metadata.ts; turbo runs `example-api#generate` first).
 */
import {
  type AnyResource,
  deriveWhitelist,
  getFieldMeta,
  getModelMeta,
  type InferCreateData,
  type InferId,
  type InferRecord,
  type InferUpdateData,
  type ModelMetadata,
  parseListQuery,
  type ResourceWhitelist,
} from '@fila-ts/core';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  customers,
  exampleResources,
  ORDER_STATUSES,
  orders,
  products,
  USER_ROLES,
  users,
} from './index.ts';

const generatedUrl = new URL('../../example-api/src/generated/fila/metadata.ts', import.meta.url);
const metadata = await import(generatedUrl.href).then(
  (module: { filaMetadata: ModelMetadata }) => module.filaMetadata,
  (error: unknown) => {
    throw new Error(
      `Generated metadata not found (${generatedUrl.pathname}): run \`pnpm db:generate\` first`,
      { cause: error },
    );
  },
);

const summary = (whitelist: ResourceWhitelist) =>
  Object.fromEntries(
    [...whitelist.fields].map(([path, field]) => [
      path,
      [
        field.type,
        field.nullable ? 'nullable' : '',
        field.filterable ? 'filter' : '',
        field.sortable ? 'sort' : '',
        field.searchable ? 'search' : '',
      ]
        .filter(Boolean)
        .join(' '),
    ]),
  );

describe('generated metadata of the example schema', () => {
  it('has the models, enums, relations and constraints the resources rely on', () => {
    expect(Object.keys(metadata.models)).toEqual([
      'User',
      'Customer',
      'Product',
      'Order',
      'OrderItem',
    ]);
    expect(metadata.enums.OrderStatus).toEqual(ORDER_STATUSES);
    expect(metadata.enums.Role).toEqual(USER_ROLES);
    expect(metadata.models.Order?.fields.customer).toMatchObject({
      kind: 'object',
      type: 'Customer',
      relationFromFields: ['customerId'],
      relationToFields: ['id'],
    });
    expect(metadata.models.Order?.fields.customerId?.isReadOnly).toBe(true);
    expect(metadata.models.Product?.fields.price?.nativeType).toEqual(['Decimal', ['10', '2']]);
    // P2002 → 422 under the field, for every unique constraint.
    expect(metadata.constraints).toMatchObject({
      User_email_key: { model: 'User', kind: 'unique', fields: ['email'] },
      Customer_email_key: { model: 'Customer', kind: 'unique', fields: ['email'] },
      Product_sku_key: { model: 'Product', kind: 'unique', fields: ['sku'] },
      Order_reference_key: { model: 'Order', kind: 'unique', fields: ['reference'] },
      Order_customerId_fkey: { model: 'Order', kind: 'foreignKey', fields: ['customerId'] },
    });
  });
});

describe('example resources against the real schema', () => {
  it.each(exampleResources.map((resource) => [resource.name, resource] as const))(
    '%s derives a whitelist with the Prisma metadata',
    (_name, resource: AnyResource) => {
      expect(() => deriveWhitelist(resource, metadata)).not.toThrow();
    },
  );

  // Gate F1 I3: the client derives its whitelist from the zod schema, the server from the database;
  // a resource whose nullability disagrees with the column does not start.
  it.each(exampleResources.map((resource) => [resource.name, resource] as const))(
    '%s: every schema field matches the nullability of its column',
    (_name, resource: AnyResource) => {
      const model = getModelMeta(metadata, resource.model);
      if (!model) throw new Error(`model ${resource.model} is missing from the metadata`);
      const columns = Object.keys(resource.schema.shape).flatMap((key) => {
        const column = getFieldMeta(model, key);
        return column ? [column] : [];
      });
      expect(columns.length).toBeGreaterThan(0);
      for (const column of columns) {
        const flipped: ModelMetadata = {
          ...metadata,
          models: {
            ...metadata.models,
            [resource.model]: {
              ...model,
              fields: {
                ...model.fields,
                [column.name]: { ...column, isRequired: !column.isRequired },
              },
            },
          },
        };
        expect(() => deriveWhitelist(resource, flipped), `${resource.name}.${column.name}`).toThrow(
          new RegExp(`schema: "${column.name}" is (nullable|optional)`),
        );
      }
    },
  );

  it('customers', () => {
    const whitelist = deriveWhitelist(customers, metadata);
    expect(summary(whitelist)).toEqual({
      id: 'id filter',
      name: 'string sort search',
      email: 'string filter sort search',
      phone: 'string nullable filter search',
      createdAt: 'datetime filter sort',
    });
    expect(whitelist.perPage).toEqual({ default: 25, options: [10, 25, 50, 100], max: 100 });
    expect(whitelist.select).toEqual([
      'id',
      'name',
      'email',
      'phone',
      'deletedAt',
      'createdAt',
      'updatedAt',
    ]);
    expect(whitelist.softDeletes).toEqual({ field: 'deletedAt' });
    expect(whitelist.globalSearch).toEqual({
      fields: ['name', 'email', 'phone'],
      details: ['email', 'phone'],
      limit: 5,
      titleAttribute: 'name',
    });
    expect(whitelist.relationManagers?.get('orders')).toEqual({
      name: 'orders',
      resource: 'orders',
      inverse: 'customer',
      foreignKey: 'customerId',
    });
  });

  it('products', () => {
    const whitelist = deriveWhitelist(products, metadata);
    expect(summary(whitelist)).toEqual({
      id: 'id filter',
      name: 'string sort search',
      sku: 'string filter sort search',
      // `table.queryBuilder` (WP2.8) makes price and createdAt filterable.
      price: 'number filter sort',
      stock: 'number filter sort',
      active: 'boolean filter',
      createdAt: 'datetime filter sort',
    });
    expect(whitelist.fields.get('price')?.operators).toEqual([
      'eq',
      'ne',
      'lt',
      'lte',
      'gt',
      'gte',
      'between',
      'in',
      'nin',
    ]);
    expect(whitelist.fields.get('price')?.numberKind).toBe('decimal');
    expect(whitelist.fields.get('stock')?.numberKind).toBe('int');
  });

  it('orders', () => {
    const whitelist = deriveWhitelist(orders, metadata);
    expect(summary(whitelist)).toEqual({
      id: 'id filter',
      reference: 'string sort search',
      'customer.name': 'string sort search',
      status: 'enum filter',
      customerId: 'id filter',
      total: 'number sort',
      createdAt: 'datetime filter sort',
      'customer.email': 'string search',
    });
    expect(whitelist.fields.get('status')?.values).toEqual(ORDER_STATUSES);
    expect(whitelist.relations.get('customer')).toMatchObject({
      model: 'Customer',
      foreignKey: 'customerId',
      titleAttribute: 'name',
      searchFields: ['name', 'email'],
      select: ['id', 'name'],
    });
  });

  it('users', () => {
    const whitelist = deriveWhitelist(users, metadata);
    expect(summary(whitelist)).toEqual({
      id: 'id filter',
      name: 'string sort search',
      email: 'string sort search',
      role: 'enum filter',
      createdAt: 'datetime sort',
    });
    expect(whitelist.fields.get('role')?.values).toEqual(USER_ROLES);
  });

  it('accept a real list query (orders)', () => {
    const whitelist = deriveWhitelist(orders, metadata);
    const filters = JSON.stringify([
      { field: 'status', operator: 'in', value: ['pending', 'shipped'] },
      { field: 'customerId', operator: 'in', value: [1, '2'] },
      { field: 'createdAt', operator: 'between', value: ['2026-01-01', '2026-01-31'] },
    ]);
    const result = parseListQuery(
      { sort: '-createdAt,customer.name', search: 'ord ada', filters },
      whitelist,
    );
    expect(result.ok ? result.value.filters.length : result.error).toBe(3);
  });
});

describe('input schemas', () => {
  it.each([
    [
      'trims and normalises',
      { reference: ' ord-1 ', customerId: 3, total: '12.5', notes: ' ' },
      { reference: 'ORD-1', status: 'pending', customerId: 3, total: '12.5', notes: null },
    ],
    ['numeric string ids are not coerced (N2)', { ...base(), customerId: '3' }, undefined],
    ['ids out of int32', { ...base(), customerId: 2 ** 31 }, undefined],
    ['three decimals', { ...base(), total: '1.999' }, undefined],
    ['negative totals', { ...base(), total: '-1' }, undefined],
    ['numbers for decimals', { ...base(), total: 12.5 }, undefined],
    ['unknown statuses', { ...base(), status: 'lost' }, undefined],
  ])('orders: %s', (_label, input, expected) => {
    const result = orders.input.safeParse(input);
    expect(result.success ? result.data : undefined).toEqual(expected);
  });

  it.each([
    [
      'defaults',
      { name: 'Mug', sku: 'mug-01', price: '9.90' },
      { name: 'Mug', sku: 'MUG-01', price: '9.90', stock: 0, active: true },
    ],
    ['short SKUs', { name: 'Mug', sku: 'm', price: '9.90' }, undefined],
    ['fractional stock', { name: 'Mug', sku: 'MUG-01', price: '9', stock: 1.5 }, undefined],
  ])('products: %s', (_label, input, expected) => {
    const result = products.input.safeParse(input);
    expect(result.success ? result.data : undefined).toEqual(expected);
  });

  it.each([
    [
      'trims, lowercases and defaults the role',
      { name: ' Grace ', email: ' Grace@Example.ORG ' },
      { name: 'Grace', email: 'grace@example.org', role: 'editor' },
    ],
    ['invalid emails', { name: 'Grace', email: 'grace' }, undefined],
    ['unknown roles', { name: 'Grace', email: 'g@example.org', role: 'root' }, undefined],
  ])('users: %s', (_label, input, expected) => {
    const result = users.input.safeParse(input);
    expect(result.success ? result.data : undefined).toEqual(expected);
  });

  it('updates never reset defaults', () => {
    expect(products.update.parse({})).toEqual({});
    expect(users.update.parse({})).toEqual({});
    expect(orders.update.parse({ notes: '' })).toEqual({ notes: null });
    expect(customers.update.parse({ name: ' Bob ' })).toEqual({ name: 'Bob' });
  });
});

describe('types', () => {
  it('infers records, payloads and ids', () => {
    type Order = InferRecord<typeof orders>;
    expectTypeOf<Order['status']>().toEqualTypeOf<(typeof ORDER_STATUSES)[number]>();
    expectTypeOf<Order['total']>().toEqualTypeOf<string>();
    expectTypeOf<Order['notes']>().toEqualTypeOf<string | null>();
    expectTypeOf<NonNullable<Order['customer']>['name']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<InferCreateData<typeof orders>['customerId']>().toEqualTypeOf<number>();
    expectTypeOf<InferUpdateData<typeof products>['stock']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<InferId<typeof customers>>().toEqualTypeOf<number>();
  });
});

function base() {
  return { reference: 'ORD-1', customerId: 1, total: '10' };
}
