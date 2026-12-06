import { belongsTo, decimalString, defineResource } from '@fila-ts/core';
import { z } from 'zod';
import { customers } from './customers.ts';

/** Values of the Prisma enum `OrderStatus`, in schema order (checked against the schema in tests). */
export const ORDER_STATUSES = [
  'pending',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** `@db.Decimal(12, 2)`, never negative. */
const TOTAL = /^\d{1,10}(?:\.\d{1,2})?$/;

const STATUS_COLORS = {
  pending: 'gray',
  processing: 'info',
  shipped: 'primary',
  delivered: 'success',
  cancelled: 'danger',
} as const;

export const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(ORDER_STATUSES),
    customerId: z.number().int(),
    total: decimalString(),
    notes: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
  input: z.object({
    reference: z
      .string({ error: 'Reference is required' })
      .trim()
      .toUpperCase()
      .min(3, 'Reference must have at least 3 characters')
      .max(50, 'Reference must have at most 50 characters'),
    status: z.enum(ORDER_STATUSES).default('pending'),
    // The customer's id codec: a positive int32, never a numeric string.
    customerId: customers.id.schema,
    total: decimalString().regex(TOTAL, 'Enter an amount such as 120.50'),
    notes: z
      .string()
      .trim()
      .max(1000, 'Notes must have at most 1000 characters')
      .nullish()
      .transform((value) => value || null),
  }),
  relations: {
    customer: belongsTo(() => customers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
      searchable: ['name', 'email'],
    }),
  },
  table: {
    columns: [
      { type: 'text', field: 'reference', sortable: true },
      { type: 'text', field: 'customer.name', label: 'Customer', sortable: true },
      { type: 'badge', field: 'status', colors: STATUS_COLORS },
      { type: 'money', field: 'total', currency: 'EUR', sortable: true },
      { type: 'datetime', field: 'createdAt', label: 'Created', sortable: true },
    ],
    filters: [
      { type: 'select', field: 'status', multiple: true },
      {
        type: 'select',
        field: 'customerId',
        relation: 'customer',
        label: 'Customer',
        multiple: true,
      },
      { type: 'dateRange', field: 'createdAt', label: 'Created' },
    ],
    search: ['reference', 'customer.name', 'customer.email'],
    defaultSort: [{ field: 'createdAt', order: 'desc' }],
    // `view` is not a default row action (WP2.0 N6); the reference column links to the view too.
    actions: ['view', 'edit', 'delete'],
  },
  // A wizard (create validates each step; edit reaches every step and saves from any of them) with
  // tabs inside its second step: fields of the inactive tab are still validated and submitted.
  form: {
    schema: [
      {
        type: 'wizard',
        key: 'order-wizard',
        steps: [
          {
            key: 'order',
            label: 'Order',
            description: 'Reference, customer and amount',
            icon: 'shopping-cart',
            columns: { default: 1, md: 2 },
            schema: [
              { type: 'text', name: 'reference', placeholder: 'ORD-000001' },
              { type: 'belongsTo', name: 'customerId', relation: 'customer', searchable: true },
              { type: 'number', name: 'total', min: 0, step: 0.01 },
            ],
          },
          {
            key: 'details',
            label: 'Details',
            description: 'Status and notes',
            icon: 'file-text',
            schema: [
              {
                type: 'tabs',
                key: 'order-details',
                tabs: [
                  {
                    key: 'status',
                    label: 'Status',
                    icon: 'truck',
                    schema: [{ type: 'select', name: 'status' }],
                  },
                  {
                    key: 'notes',
                    label: 'Notes',
                    icon: 'message',
                    schema: [{ type: 'textarea', name: 'notes', rows: 4 }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  infolist: {
    schema: [
      {
        type: 'section',
        key: 'summary',
        heading: 'Order',
        icon: 'shopping-cart',
        columns: { default: 1, md: 2 },
        schema: [
          { type: 'text', field: 'reference', copyable: true },
          { type: 'badge', field: 'status', colors: STATUS_COLORS },
          { type: 'money', field: 'total', currency: 'EUR' },
        ],
      },
      {
        type: 'section',
        key: 'customer',
        heading: 'Customer',
        icon: 'user',
        aside: true,
        description: 'Who placed the order.',
        schema: [{ type: 'text', field: 'customer.name', label: 'Name', link: true }],
      },
      {
        type: 'section',
        key: 'notes',
        heading: 'Notes',
        schema: [{ type: 'text', field: 'notes', hiddenLabel: true, placeholder: 'No notes' }],
      },
      {
        type: 'section',
        key: 'history',
        heading: 'History',
        collapsed: true,
        columns: { default: 1, md: 2 },
        schema: [
          { type: 'datetime', field: 'createdAt', label: 'Created' },
          { type: 'datetime', field: 'updatedAt', label: 'Updated' },
        ],
      },
    ],
  },
  navigation: { group: 'Shop', sort: 3, icon: 'shopping-cart' },
});
