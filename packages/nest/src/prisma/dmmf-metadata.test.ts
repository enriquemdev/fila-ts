import { describe, expect, it } from 'vitest';
import {
  buildModelMetadata,
  constraintName,
  type DmmfDatamodelLike,
  type DmmfFieldLike,
  primaryKeyName,
} from './dmmf-metadata.ts';
import { renderMetadataModule } from './render-metadata.ts';

const scalar = (name: string, type: string, extra: Partial<DmmfFieldLike> = {}): DmmfFieldLike => ({
  name,
  kind: 'scalar',
  type,
  isList: false,
  isRequired: true,
  isId: false,
  isUnique: false,
  isReadOnly: false,
  isUpdatedAt: false,
  hasDefaultValue: false,
  ...extra,
});

/**
 * The DMMF Prisma 7.10 produces for (verified in WP1.1 with a dump generator):
 *
 * model Customer { id Int @id @default(autoincrement()); email String @unique;
 *   code String @unique(map: "cust_code_custom"); firstName String @map("first_name");
 *   lastName String; orders Order[]; @@unique([firstName, lastName]); @@map("customers") }
 * model Order { id Int @id; customerId Int @map("customer_id"); customer Customer @relation(…);
 *   status Status @default(a) }
 * model Item { orderId Int; n Int; @@id([orderId, n]) }
 * enum Status { a b @@map("status_enum") }
 */
const datamodel: DmmfDatamodelLike = {
  models: [
    {
      name: 'Customer',
      dbName: 'customers',
      primaryKey: null,
      uniqueFields: [['firstName', 'lastName']],
      fields: [
        scalar('id', 'Int', {
          isId: true,
          hasDefaultValue: true,
          default: { name: 'autoincrement', args: [] },
        }),
        scalar('email', 'String', { isUnique: true }),
        scalar('code', 'String', { isUnique: true }),
        scalar('firstName', 'String', { dbName: 'first_name' }),
        scalar('lastName', 'String', { dbName: null }),
        {
          ...scalar('orders', 'Order', { kind: 'object', isList: true }),
          relationName: 'CustomerToOrder',
          relationFromFields: [],
          relationToFields: [],
        },
      ],
    },
    {
      name: 'Order',
      dbName: null,
      primaryKey: null,
      uniqueFields: [],
      fields: [
        scalar('id', 'Int', { isId: true }),
        scalar('customerId', 'Int', { dbName: 'customer_id', isReadOnly: true }),
        {
          ...scalar('customer', 'Customer', { kind: 'object' }),
          relationName: 'CustomerToOrder',
          relationFromFields: ['customerId'],
          relationToFields: ['id'],
          relationOnDelete: 'Cascade',
        },
        scalar('status', 'Status', { kind: 'enum', hasDefaultValue: true, default: 'a' }),
        scalar('tags', 'String', { isList: true, hasDefaultValue: true, default: [] }),
        scalar('price', 'Decimal', {
          nativeType: ['Decimal', ['10', '2']],
          documentation: 'Gross',
        }),
      ],
    },
    {
      name: 'Item',
      dbName: null,
      primaryKey: { fields: ['orderId', 'n'] },
      uniqueFields: [],
      fields: [scalar('orderId', 'Int'), scalar('n', 'Int')],
    },
  ],
  enums: [{ name: 'Status', values: [{ name: 'a' }, { name: 'b' }] }],
  indexes: [
    { model: 'Customer', type: 'id', fields: [{ name: 'id' }] },
    { model: 'Customer', type: 'unique', fields: [{ name: 'email' }] },
    { model: 'Customer', type: 'unique', dbName: 'cust_code_custom', fields: [{ name: 'code' }] },
    { model: 'Customer', type: 'unique', fields: [{ name: 'firstName' }, { name: 'lastName' }] },
    { model: 'Order', type: 'id', fields: [{ name: 'id' }] },
    { model: 'Order', type: 'normal', fields: [{ name: 'customerId' }] },
    { model: 'Item', type: 'id', fields: [{ name: 'orderId' }, { name: 'n' }] },
  ],
};

describe('buildModelMetadata', () => {
  const metadata = buildModelMetadata(datamodel);

  it('keeps models and fields in schema order', () => {
    expect(Object.keys(metadata.models)).toEqual(['Customer', 'Order', 'Item']);
    expect(Object.keys(metadata.models.Customer?.fields ?? {})).toEqual([
      'id',
      'email',
      'code',
      'firstName',
      'lastName',
      'orders',
    ]);
  });

  it('describes fields', () => {
    const order = metadata.models.Order;
    expect(order?.fields.customer).toEqual({
      name: 'customer',
      kind: 'object',
      type: 'Customer',
      isList: false,
      isRequired: true,
      isId: false,
      isUnique: false,
      isReadOnly: false,
      isUpdatedAt: false,
      hasDefaultValue: false,
      relationName: 'CustomerToOrder',
      relationFromFields: ['customerId'],
      relationToFields: ['id'],
      relationOnDelete: 'Cascade',
    });
    expect(order?.fields.customerId).toMatchObject({ dbName: 'customer_id', isReadOnly: true });
    expect(order?.fields.status).toMatchObject({ kind: 'enum', default: 'a' });
    expect(order?.fields.tags).toMatchObject({ isList: true, default: [] });
    expect(order?.fields.price).toMatchObject({
      nativeType: ['Decimal', ['10', '2']],
      documentation: 'Gross',
    });
    expect(metadata.models.Customer?.fields.lastName).not.toHaveProperty('dbName');
    expect(metadata.models.Customer?.fields.orders).toMatchObject({
      isList: true,
      relationFromFields: [],
    });
  });

  it('describes models and enums', () => {
    expect(metadata.models.Customer).toMatchObject({
      dbName: 'customers',
      primaryKey: null,
      uniqueFields: [['firstName', 'lastName']],
    });
    expect(metadata.models.Item?.primaryKey).toEqual(['orderId', 'n']);
    expect(metadata.enums).toEqual({ Status: ['a', 'b'] });
  });

  it('maps constraint names to fields, as Postgres names them', () => {
    expect(metadata.constraints).toEqual({
      // Table names come from @@map, column names from @map.
      customers_pkey: { model: 'Customer', kind: 'primaryKey', fields: ['id'] },
      customers_email_key: { model: 'Customer', kind: 'unique', fields: ['email'] },
      cust_code_custom: { model: 'Customer', kind: 'unique', fields: ['code'] },
      customers_first_name_lastName_key: {
        model: 'Customer',
        kind: 'unique',
        fields: ['firstName', 'lastName'],
      },
      Order_pkey: { model: 'Order', kind: 'primaryKey', fields: ['id'] },
      Item_pkey: { model: 'Item', kind: 'primaryKey', fields: ['orderId', 'n'] },
      Order_customer_id_fkey: { model: 'Order', kind: 'foreignKey', fields: ['customerId'] },
    });
  });

  it('truncates long names like Prisma (63 bytes, suffix kept)', () => {
    // Verified with `prisma migrate diff` (WP1.1).
    expect(
      constraintName(
        'VeryLongModelNameThatIsReallyQuiteLongIndeed',
        ['anotherExtremelyLongColumnNameForTesting'],
        'key',
      ),
    ).toBe('VeryLongModelNameThatIsReallyQuiteLongIndeed_anotherExtreme_key');
    expect(primaryKeyName('x'.repeat(70))).toBe(`${'x'.repeat(58)}_pkey`);
    expect(constraintName('t', ['c'.repeat(80)], 'fkey')).toHaveLength(63);
    // Multi-byte characters are never split.
    expect(Buffer.byteLength(constraintName('é'.repeat(40), ['a'], 'key'))).toBeLessThanOrEqual(63);
  });

  it('is safe with any model or field name', () => {
    const tricky = buildModelMetadata({
      models: [
        {
          name: 'constructor',
          dbName: null,
          primaryKey: null,
          uniqueFields: [],
          fields: [scalar('__proto__', 'String', { isId: true })],
        },
      ],
      enums: [],
      indexes: [{ model: 'constructor', type: 'id', fields: [{ name: '__proto__' }] }],
    });
    expect(Object.hasOwn(tricky.models, 'constructor')).toBe(true);
    const fields = Object.getOwnPropertyDescriptor(tricky.models, 'constructor')?.value.fields;
    expect(Object.hasOwn(fields, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(fields)).toBe(Object.prototype);
  });

  it('fails on what it does not understand', () => {
    expect(() =>
      buildModelMetadata({
        ...datamodel,
        indexes: [{ model: 'Nope', type: 'unique', fields: [{ name: 'x' }] }],
      }),
    ).toThrow(/unknown model/);
    expect(() =>
      buildModelMetadata({
        models: [
          {
            name: 'A',
            dbName: null,
            primaryKey: null,
            uniqueFields: [],
            fields: [scalar('x', 'String', { kind: 'composite' })],
          },
        ],
        enums: [],
        indexes: [],
      }),
    ).toThrow(/unknown field kind/);
  });
});

describe('renderMetadataModule', () => {
  it('emits a typed, deeply readonly module', () => {
    const metadata = buildModelMetadata(datamodel);
    const source = renderMetadataModule(metadata, { source: 'prisma/schema.prisma' });
    expect(source).toContain('from prisma/schema.prisma. Do not edit');
    expect(source).toContain("import type { ModelMetadata } from '@fila-ts/core';");
    expect(source).toContain('as const satisfies ModelMetadata;');
    expect(source).toContain('export default filaMetadata;');
    const json = source.slice(source.indexOf('= ') + 2, source.indexOf(' as const'));
    expect(JSON.parse(json)).toEqual(metadata);
  });

  it('validates the export name and neutralizes comment terminators', () => {
    expect(() =>
      renderMetadataModule({ models: {}, enums: {}, constraints: {} }, { exportName: 'a-b' }),
    ).toThrow();
    expect(
      renderMetadataModule(
        { models: {}, enums: {}, constraints: {} },
        { source: 'x*/y', exportName: 'meta' },
      ),
    ).toMatch(/x\* \/y[\s\S]*export const meta =/);
  });
});
