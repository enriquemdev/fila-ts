import { decimalString, defineResource, INT32_MAX } from '@fila-ts/core';
import { z } from 'zod';

/** `@db.Decimal(10, 2)`: up to 8 integer digits and 2 decimals, never negative. */
const PRICE = /^\d{1,8}(?:\.\d{1,2})?$/;

/**
 * A free item (price `0`, `0.0` or `0.00`: a sample, a gift) is never on sale and does not track
 * stock. Closures get the raw value (any JSON on the server, docs/protocol.md §14.3).
 */
export function isFreePrice(price: unknown): boolean {
  return (
    (typeof price === 'string' && /^0+(?:\.0{1,2})?$/.test(price.trim())) ||
    (typeof price === 'number' && price === 0)
  );
}

/** The SKU the form suggests for a name: `Blue mug 2` → `BLUE-MUG-2` (3–32 characters). */
export function skuFromName(name: unknown): string {
  if (typeof name !== 'string') return '';
  const sku = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return sku.length >= 3 ? sku : '';
}

const ON_SALE = { value: true, label: 'On sale' } as const;
const HIDDEN = { value: false, label: 'Hidden' } as const;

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
  // Reactive form (WP2.4, docs/protocol.md §14): the browser and the server evaluate the same rules.
  form: {
    fields: [
      {
        type: 'text',
        name: 'name',
        // UI only: while creating, suggest a SKU from the name until the user types their own.
        afterStateUpdated: ({ operation, state, old, get, set }) => {
          if (operation !== 'create') return;
          const sku = get('sku') ?? '';
          if (sku === '' || sku === skuFromName(old)) set('sku', skuFromName(state));
        },
      },
      { type: 'text', name: 'sku', label: 'SKU', placeholder: 'SKU-00001' },
      {
        type: 'number',
        name: 'price',
        min: 0,
        step: 0.01,
        helperText: 'A free item (0.00) is never on sale and does not track stock.',
        // UI only: a free item cannot stay on sale (the options below are what the server checks).
        afterStateUpdated: ({ state, set }) => {
          if (isFreePrice(state)) set('active', false);
        },
      },
      {
        type: 'select',
        name: 'active',
        label: 'Status',
        // Enforced: a free item can only be hidden (422 `Invalid option` otherwise, even when
        // `active` is omitted and its default, `true`, applies).
        options: ({ get }) => (isFreePrice(get('price')) ? [HIDDEN] : [ON_SALE, HIDDEN]),
      },
      {
        type: 'number',
        name: 'stock',
        min: 0,
        step: 1,
        // Enforced: hidden for a free item, so its stock is never written (create: the default, 0;
        // edit: the stored value).
        visible: ({ get }) => !isFreePrice(get('price')),
      },
    ],
  },
  navigation: { group: 'Shop', sort: 2, icon: 'package' },
});
