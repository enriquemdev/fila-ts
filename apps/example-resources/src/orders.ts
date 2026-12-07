import { belongsTo, decimalString, defineResource, intId } from '@fila-ts/core';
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

/** Orders that are finished: no action changes them any more. */
const FINAL_STATUSES: ReadonlySet<string> = new Set(['delivered', 'cancelled']);

/** Most characters of the text an action appends to `notes` (the column allows 1000). */
export const ACTION_NOTE_MAX = 200;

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
    // Matches customers' default `intId()` without touching `customers` at top level in the
    // `customers ↔ orders` module cycle (WP2.5).
    customerId: intId().schema,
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
  // Custom actions (WP2.2, docs/protocol.md §13): what they are and when they apply. Who may run
  // them (`policy.actions`) and what they do (the handlers) live in the API only.
  actions: ({ action }) => ({
    // Row: table row and view/edit header. Hidden (and refused by the server) once finished.
    markDelivered: action({
      kind: 'row',
      label: 'Mark delivered',
      icon: 'truck',
      color: 'success',
      visible: ({ record }) => record !== undefined && !FINAL_STATUSES.has(record.status),
      modal: {
        heading: 'Mark the order as delivered?',
        description:
          'The status changes to Delivered. A note is added to the order if you write one.',
        submitLabel: 'Mark delivered',
      },
      form: z.object({
        notes: z
          .string()
          .trim()
          .max(ACTION_NOTE_MAX, `At most ${ACTION_NOTE_MAX} characters`)
          .nullish()
          .transform((value) => value || null),
      }),
      fields: [
        {
          type: 'textarea',
          name: 'notes',
          label: 'Delivery note',
          rows: 3,
          helperText: 'Optional, e.g. who received it.',
        },
      ],
      successNotification: { title: 'Order delivered' },
    }),
    // Header: no record, no form; the handler answers with its own notification.
    exportSummary: action({
      kind: 'header',
      label: 'Export summary',
      icon: 'file-text',
    }),
    // Bulk: the server skips the orders it does not apply to (finished, or denied by the policy).
    cancel: action({
      kind: 'bulk',
      label: 'Cancel orders',
      color: 'danger',
      visible: ({ record }) => record !== undefined && !FINAL_STATUSES.has(record.status),
      confirmation: {
        title: 'Cancel the selected orders?',
        description: 'Orders that are already delivered, cancelled or shipped are skipped.',
        confirmLabel: 'Cancel orders',
        cancelLabel: 'Keep them',
      },
      form: z.object({
        reason: z
          .string({ error: 'Enter a reason' })
          .trim()
          .min(3, 'Enter a reason (3 characters or more)')
          .max(ACTION_NOTE_MAX, `At most ${ACTION_NOTE_MAX} characters`),
      }),
      fields: [{ type: 'textarea', name: 'reason', label: 'Reason', rows: 3, required: true }],
    }),
  }),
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
