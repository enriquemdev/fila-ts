import { decimalString, defineResource, INT32_MAX } from '@fila-ts/core';
import { z } from 'zod';

/** `@db.Decimal(10, 2)`: up to 8 integer digits and 2 decimals, never negative. */
const PRICE = /^\d{1,8}(?:\.\d{1,2})?$/;

export const products = defineResource('products', {
  model: 'Product',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    sku: z.string(),
    price: decimalString(),
    stock: z.number().int(),
    active: z.boolean(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
  input: z.object({
    name: z
      .string({ error: 'Name is required' })
      .trim()
      .min(2, 'Name must have at least 2 characters')
      .max(100, 'Name must have at most 100 characters'),
    sku: z
      .string({ error: 'SKU is required' })
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9-]{2,31}$/, 'Use 3–32 letters, digits or dashes'),
    // A string, as Prisma serializes Decimal: no float rounding on the way to the database.
    price: decimalString().regex(PRICE, 'Enter a price such as 19.99'),
    stock: z
      .number({ error: 'Stock must be a number' })
      .int('Stock must be a whole number')
      .min(0, 'Stock cannot be negative')
      .max(INT32_MAX)
      .default(0),
    active: z.boolean().default(true),
  }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'sku', label: 'SKU', sortable: true },
      { type: 'money', field: 'price', currency: 'EUR', sortable: true },
      { type: 'number', field: 'stock', sortable: true, alignment: 'end' },
      { type: 'boolean', field: 'active' },
      { type: 'datetime', field: 'createdAt', label: 'Created', sortable: true },
    ],
    filters: [
      { type: 'ternary', field: 'active', trueLabel: 'Active', falseLabel: 'Inactive' },
      {
        type: 'select',
        field: 'stock',
        label: 'Stock',
        options: [{ value: 0, label: 'Out of stock' }],
      },
      { type: 'text', field: 'sku', label: 'SKU', operator: 'startswith' },
    ],
    // Advanced filters (WP2.8): nested `and`/`or` conditions over these fields, every operator of
    // their type (docs/protocol.md §5.5).
    queryBuilder: ['price', 'stock', 'active', 'createdAt'],
    search: ['name', 'sku'],
    defaultSort: [{ field: 'name', order: 'asc' }],
  },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'text', name: 'sku', label: 'SKU', placeholder: 'SKU-00001' },
      { type: 'number', name: 'price', min: 0, step: 0.01 },
      { type: 'number', name: 'stock', min: 0, step: 1 },
      { type: 'toggle', name: 'active' },
    ],
  },
  navigation: { group: 'Shop', sort: 2, icon: 'package' },
});
