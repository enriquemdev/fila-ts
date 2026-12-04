/** Resources and Prisma metadata shared by the core tests (not part of the package). */
import { z } from 'zod';
import { decimalString, protocolString } from '../protocol/values.ts';
import { belongsTo, defineResource } from '../resource/define-resource.ts';
import type { FieldMeta, ModelMetadata } from '../resource/metadata.ts';

export const PERSON_STATUSES = ['active', 'blocked'] as const;

export const people = defineResource('people', {
  model: 'Person',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    status: z.enum(PERSON_STATUSES),
    active: z.boolean(),
    score: z.number(),
    stock: z.number().int(),
    balance: decimalString(),
    birthday: z.iso.date().nullable(),
    createdAt: z.iso.datetime(),
  }),
  input: z.object({
    name: protocolString({ max: 100 }).trim().min(2),
    email: z.email(),
    phone: z.string().nullish(),
    status: z.enum(PERSON_STATUSES).default('active'),
    active: z.boolean().default(true),
  }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'email', sortable: true },
      { type: 'text', field: 'phone' },
      { type: 'badge', field: 'status', colors: { active: 'success', blocked: 'danger' } },
      { type: 'boolean', field: 'active' },
      { type: 'number', field: 'score', sortable: true },
      { type: 'number', field: 'stock' },
      { type: 'money', field: 'balance', currency: 'EUR', sortable: true },
      { type: 'date', field: 'birthday', sortable: true },
      { type: 'datetime', field: 'createdAt', sortable: true },
    ],
    filters: [
      { type: 'text', field: 'name' },
      { type: 'text', field: 'email', operator: 'startswith' },
      { type: 'ternary', field: 'phone', nullable: true, trueLabel: 'With phone' },
      { type: 'select', field: 'status', multiple: true },
      { type: 'ternary', field: 'active' },
      { type: 'select', field: 'score', options: [{ value: 10, label: 'Ten' }] },
      { type: 'select', field: 'stock', options: [{ value: 0, label: 'Out of stock' }] },
      { type: 'select', field: 'balance', options: [{ value: 0, label: 'Zero' }] },
      { type: 'dateRange', field: 'birthday' },
      { type: 'dateRange', field: 'createdAt' },
    ],
    search: ['name', 'email', 'phone'],
    defaultSort: [{ field: 'createdAt', order: 'desc' }],
  },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
      { type: 'text', name: 'phone' },
      { type: 'select', name: 'status' },
      { type: 'toggle', name: 'active' },
    ],
  },
});

export const tickets = defineResource('tickets', {
  model: 'Ticket',
  recordTitle: 'title',
  schema: z.object({
    id: z.number().int(),
    title: z.string(),
    assigneeId: z.number().int().nullable(),
    createdAt: z.iso.datetime(),
  }),
  input: z.object({ title: z.string().min(1), assigneeId: z.number().int().nullable() }),
  relations: {
    assignee: belongsTo(() => people, { foreignKey: 'assigneeId', searchable: ['name', 'email'] }),
  },
  table: {
    columns: [
      { type: 'text', field: 'title', sortable: true },
      { type: 'text', field: 'assignee.name', sortable: true },
      { type: 'badge', field: 'assignee.status' },
    ],
    filters: [{ type: 'select', field: 'assigneeId', relation: 'assignee', multiple: true }],
    search: ['title', 'assignee.email'],
  },
  form: {
    fields: [{ type: 'belongsTo', name: 'assigneeId', relation: 'assignee', searchable: true }],
  },
});

const field = (name: string, type: string, extra: Partial<FieldMeta> = {}): FieldMeta => ({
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

const id = field('id', 'Int', {
  isId: true,
  hasDefaultValue: true,
  default: { name: 'autoincrement', args: [] },
});

/** What the Prisma generator would emit for the fixtures above. */
export const metadata = {
  models: {
    Person: {
      name: 'Person',
      dbName: null,
      primaryKey: null,
      uniqueFields: [],
      fields: {
        id,
        name: field('name', 'String'),
        email: field('email', 'String', { isUnique: true }),
        phone: field('phone', 'String', { isRequired: false }),
        status: field('status', 'PersonStatus', {
          kind: 'enum',
          hasDefaultValue: true,
          default: 'active',
        }),
        active: field('active', 'Boolean', { hasDefaultValue: true, default: true }),
        score: field('score', 'Float'),
        stock: field('stock', 'Int'),
        balance: field('balance', 'Decimal', { nativeType: ['Decimal', ['10', '2']] }),
        birthday: field('birthday', 'DateTime', { isRequired: false, nativeType: ['Date', []] }),
        tickets: field('tickets', 'Ticket', {
          kind: 'object',
          isList: true,
          relationName: 'PersonToTicket',
        }),
        createdAt: field('createdAt', 'DateTime', {
          hasDefaultValue: true,
          default: { name: 'now', args: [] },
        }),
        updatedAt: field('updatedAt', 'DateTime', { isUpdatedAt: true }),
      },
    },
    Ticket: {
      name: 'Ticket',
      dbName: null,
      primaryKey: null,
      uniqueFields: [],
      fields: {
        id,
        title: field('title', 'String'),
        assigneeId: field('assigneeId', 'Int', { isRequired: false, isReadOnly: true }),
        assignee: field('assignee', 'Person', {
          kind: 'object',
          isRequired: false,
          relationName: 'PersonToTicket',
          relationFromFields: ['assigneeId'],
          relationToFields: ['id'],
        }),
        createdAt: field('createdAt', 'DateTime', { hasDefaultValue: true }),
      },
    },
  },
  enums: { PersonStatus: ['active', 'blocked'] },
  constraints: {
    Person_pkey: { model: 'Person', kind: 'primaryKey', fields: ['id'] },
    Person_email_key: { model: 'Person', kind: 'unique', fields: ['email'] },
    Ticket_assigneeId_fkey: { model: 'Ticket', kind: 'foreignKey', fields: ['assigneeId'] },
  },
} as const satisfies ModelMetadata;
