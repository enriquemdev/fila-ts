import { type AnyResource, defineResource, hasMany } from '@fila-ts/core';
import { z } from 'zod';
import { orders } from './orders.ts';

/**
 * Input rules of `customers` (the same ones the hand-made WP0.2 CRUD had). NUL characters are
 * rejected by the server for every body (docs/protocol.md §5.1), so the schema does not repeat that
 * check.
 */
export const customerInput = z.object({
  name: z
    .string({ error: 'Name is required' })
    .trim()
    .min(2, 'Name must have at least 2 characters')
    .max(100, 'Name must have at most 100 characters'),
  email: z
    .string({ error: 'Email is required' })
    .trim()
    .toLowerCase()
    .max(255, 'Email must have at most 255 characters')
    .pipe(z.email('Invalid email address')),
  // Optional: an empty (or blank) input from a text field is stored as null.
  phone: z
    .string()
    .trim()
    .max(30, 'Phone must have at most 30 characters')
    .regex(/^(\+?[0-9 ().-]{6,30})?$/, 'Invalid phone number')
    .nullish()
    .transform((value) => value || null),
});

export const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    deletedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
  input: customerInput,
  softDeletes: true,
  globalSearch: { details: ['email', 'phone'] },
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'email', sortable: true },
      { type: 'text', field: 'phone', placeholder: '—' },
      { type: 'datetime', field: 'createdAt', label: 'Created', sortable: true },
    ],
    filters: [
      { type: 'text', field: 'email' },
      { type: 'ternary', field: 'phone', nullable: true, trueLabel: 'With phone' },
      { type: 'dateRange', field: 'createdAt', label: 'Created' },
    ],
    search: ['name', 'email', 'phone'],
    defaultSort: [{ field: 'createdAt', order: 'desc' }],
    defaultPerPage: 25,
  },
  form: {
    fields: [
      { type: 'text', name: 'name', autoComplete: 'name' },
      { type: 'email', name: 'email', autoComplete: 'email' },
      { type: 'text', name: 'phone', autoComplete: 'tel', helperText: 'Optional' },
    ],
  },
  relationManagers: {
    orders: hasMany((): AnyResource => orders, { inverse: 'customer' }),
  },
  navigation: { group: 'Shop', sort: 1, icon: 'users' },
});
