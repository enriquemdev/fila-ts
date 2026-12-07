import { belongsTo, decimalString, defineResource, stringId } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createDefaultValues,
  extractEmbeddedRelationOption,
  fromDateTimeLocalInput,
  pickDirtyPatch,
  recordToFormValues,
  resolveFieldMeta,
  resolveSelectOptions,
  toDateTimeLocalInput,
} from './form-values.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

const STATUSES = ['draft', 'in_review', 'published'] as const;

const invoices = defineResource('invoices', {
  model: 'Invoice',
  id: stringId(),
  recordTitle: 'code',
  schema: z.object({
    id: z.string(),
    code: z.string(),
    customerId: z.number().int(),
    status: z.enum(STATUSES),
    total: decimalString(),
    quantity: z.number().int(),
    paid: z.boolean(),
    dueDate: z.iso.date().nullable(),
    publishedAt: z.iso.datetime().nullable(),
    notes: z.string().nullable(),
  }),
  input: z.object({
    id: stringId().schema,
    code: z.string().min(2),
    customerId: customers.id.schema,
    status: z.enum(STATUSES).default('draft'),
    total: decimalString(),
    quantity: z.number().int().default(1),
    paid: z.boolean().default(true),
    dueDate: z.iso.date().nullable(),
    publishedAt: z.iso.datetime().nullable(),
    notes: z
      .string()
      .nullish()
      .transform((v) => v || null),
  }),
  relations: {
    customer: belongsTo(() => customers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
    }),
  },
  table: { columns: [{ type: 'text', field: 'code' }] },
  form: {
    fields: [
      { type: 'text', name: 'id', label: 'ID' },
      { type: 'text', name: 'code' },
      { type: 'belongsTo', name: 'customerId', relation: 'customer' },
      { type: 'select', name: 'status' },
      { type: 'number', name: 'total', step: 0.01 },
      { type: 'number', name: 'quantity', step: 1 },
      { type: 'toggle', name: 'paid' },
      { type: 'date', name: 'dueDate' },
      { type: 'datetime', name: 'publishedAt' },
      { type: 'textarea', name: 'notes' },
    ],
  },
});

describe('form-values helpers', () => {
  it('createDefaultValues applies zod defaults and clean empty baselines per field type', () => {
    expect(createDefaultValues(invoices)).toEqual({
      id: '',
      code: '',
      customerId: null,
      status: 'draft',
      total: '',
      quantity: 1,
      paid: true,
      dueDate: null,
      publishedAt: null,
      notes: null,
    });
  });

  it('recordToFormValues normalizes decimal, date-only, nullable and relation fields', () => {
    expect(
      recordToFormValues(invoices, {
        id: 'INV-1',
        code: 'INV-001',
        customerId: 7,
        status: 'published',
        total: '199.50',
        quantity: 3,
        paid: false,
        dueDate: '2026-12-04',
        publishedAt: '2026-12-04T10:30:00.000Z',
        notes: null,
      }),
    ).toEqual({
      id: 'INV-1',
      code: 'INV-001',
      customerId: 7,
      status: 'published',
      total: '199.50',
      quantity: 3,
      paid: false,
      dueDate: '2026-12-04',
      publishedAt: '2026-12-04T10:30:00.000Z',
      notes: null,
    });

    // Malformed date strings never pass through `new Date()`: they normalize to null.
    expect(
      recordToFormValues(invoices, {
        id: 'INV-2',
        code: 'INV-002',
        customerId: 7,
        status: 'draft',
        total: 42.5,
        quantity: Number.NaN,
        paid: 0,
        dueDate: '2026-02-30',
        publishedAt: '',
        notes: 'ok',
      }),
    ).toMatchObject({
      total: '42.5',
      quantity: null,
      paid: false,
      dueDate: null,
      publishedAt: null,
      notes: 'ok',
    });
  });

  it('pickDirtyPatch returns only dirty fields present in resource.update (never id)', () => {
    const values = {
      id: 'INV-NEW',
      code: 'INV-009',
      customerId: 12,
      status: 'published',
      total: '10.00',
      quantity: 5,
      paid: false,
      dueDate: '2026-12-10',
      publishedAt: null,
      notes: 'Updated',
    };
    expect(
      pickDirtyPatch(values, { id: true, notes: true, dueDate: true, code: false }, invoices),
    ).toEqual({
      dueDate: '2026-12-10',
      notes: 'Updated',
    });
    expect(pickDirtyPatch(values, {}, invoices)).toEqual({});
  });

  it('resolveFieldMeta marks non-updatable natural PK id as updatable=false and labels belongsTo by relation', () => {
    const idField = invoices.form.fields[0];
    const codeField = invoices.form.fields[1];
    const customerField = invoices.form.fields[2];
    expect(idField && resolveFieldMeta(invoices, idField).updatable).toBe(false);
    expect(codeField && resolveFieldMeta(invoices, codeField).updatable).toBe(true);
    expect(customerField && resolveFieldMeta(invoices, customerField).label).toBe('Customer');
  });

  it('createDefaultValues evaluates static and dynamic field defaults in order and ignores throwing closures', () => {
    const reactive = defineResource('reactive', {
      model: 'Reactive',
      recordTitle: 'name',
      schema: z.object({
        id: z.number().int(),
        name: z.string(),
        kind: z.enum(['free', 'paid']),
        code: z.string(),
        note: z.string().nullable(),
      }),
      input: z.object({
        name: z.string().default('SchemaName'),
        kind: z.enum(['free', 'paid']).default('paid'),
        code: z.string().default('FALLBACK'),
        note: z.string().nullish(),
      }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: {
        fields: [
          { type: 'text', name: 'name', default: ({ can }) => (can('delete') ? 'Admin' : 'Guest') },
          { type: 'select', name: 'kind', default: 'free' },
          {
            type: 'text',
            name: 'code',
            default: ({ get }) => `${String(get('kind')).toUpperCase()}-${String(get('name'))}`,
          },
          {
            type: 'text',
            name: 'note',
            default: () => {
              throw new Error('boom');
            },
          },
        ],
      },
    });

    expect(createDefaultValues(reactive, { can: (ability) => ability === 'delete' })).toEqual({
      name: 'Admin',
      kind: 'free',
      code: 'FREE-Admin',
      note: null,
    });
    expect(createDefaultValues(reactive)).toEqual({
      name: 'Guest',
      kind: 'free',
      code: 'FREE-Guest',
      note: null,
    });
  });

  it('resolveSelectOptions reads enum values, static options, or resolved dynamic state.options', () => {
    expect(resolveSelectOptions(invoices, { type: 'select', name: 'status' })).toEqual([
      { value: 'draft', label: 'Draft' },
      { value: 'in_review', label: 'In review' },
      { value: 'published', label: 'Published' },
    ]);
    const explicit = [{ value: 'draft', label: 'Custom Draft' }];
    expect(
      resolveSelectOptions(invoices, { type: 'select', name: 'status', options: explicit }),
    ).toEqual(explicit);
    const dynamicField = {
      type: 'select' as const,
      name: 'status',
      options: () => [{ value: 'published', label: 'Live' }],
    };
    expect(resolveSelectOptions(invoices, dynamicField)).toEqual([]);
    expect(
      resolveSelectOptions(invoices, dynamicField, {
        options: [{ value: 'published', label: 'Live' }],
      }),
    ).toEqual([{ value: 'published', label: 'Live' }]);
  });

  it('extractEmbeddedRelationOption reads titleAttribute or falls back to #<id>', () => {
    expect(
      extractEmbeddedRelationOption(invoices, 'customer', 7, {
        customer: { id: 7, name: 'Ada Lovelace' },
      }),
    ).toEqual({ value: 7, label: 'Ada Lovelace' });

    expect(
      extractEmbeddedRelationOption(invoices, 'customer', 7, {
        customer: { id: 7, name: '   ' },
      }),
    ).toEqual({ value: 7, label: '#7' });

    expect(extractEmbeddedRelationOption(invoices, 'customer', null, {})).toBeNull();
  });

  it('round-trips datetime-local strings cleanly including seconds and non-UTC timezones (N7)', () => {
    const iso = fromDateTimeLocalInput('2026-12-05T14:30:45');
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:45\.000Z$/);
    expect(toDateTimeLocalInput(iso)).toBe('2026-12-05T14:30:45');
    expect(fromDateTimeLocalInput('2026-12-05T14:30')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/,
    );
    expect(fromDateTimeLocalInput('')).toBeNull();
    expect(toDateTimeLocalInput('not-a-date')).toBe('');

    const previousTz = process.env.TZ;
    try {
      process.env.TZ = 'America/New_York';
      // EST (UTC-5) in December preserves seconds without truncating to :00.
      expect(toDateTimeLocalInput('2026-12-05T19:30:45.000Z')).toBe('2026-12-05T14:30:45');
      expect(fromDateTimeLocalInput('2026-12-05T14:30:45')).toBe('2026-12-05T19:30:45.000Z');
      // EDT (UTC-4) in July.
      expect(toDateTimeLocalInput('2026-07-15T18:15:30.000Z')).toBe('2026-07-15T14:15:30');
      expect(fromDateTimeLocalInput('2026-07-15T14:15:30')).toBe('2026-07-15T18:15:30.000Z');
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});
