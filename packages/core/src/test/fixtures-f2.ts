/** Fase 2 fixtures (WP2.0): a resource using every new key, on the models of `fixtures.ts`. */
import { z } from 'zod';
import { belongsTo, defineResource } from '../resource/define-resource.ts';
import type { FieldMeta, ModelMetadata } from '../resource/metadata.ts';
import { hasMany } from '../resource/relation-managers.ts';
import type { AnyResource } from '../resource/types.ts';
import { metadata } from './fixtures.ts';

export const TICKET_STATUSES = ['open', 'pending', 'closed'] as const;

const personF2Schema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string(),
});

export const issues = defineResource('issues', {
  model: 'Ticket',
  recordTitle: 'title',
  schema: z.object({
    id: z.number().int(),
    title: z.string(),
    status: z.enum(TICKET_STATUSES),
    priority: z.number().int(),
    reason: z.string().nullable(),
    assigneeId: z.number().int().nullable(),
    deletedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  }),
  input: z.object({
    title: z.string().min(1),
    status: z.enum(TICKET_STATUSES).default('open'),
    priority: z.number().int().default(1),
    reason: z.string().nullish(),
    assigneeId: z.number().int().nullable(),
  }),
  relations: {
    assignee: belongsTo<typeof personF2Schema>((): AnyResource => peopleWithIssues, {
      foreignKey: 'assigneeId',
    }),
  },
  table: {
    columns: [
      { type: 'text', field: 'title', sortable: true },
      { type: 'badge', field: 'status' },
      { type: 'text', field: 'assignee.name' },
    ],
    search: ['title'],
    queryBuilder: ['priority', 'createdAt', 'assignee.email'],
  },
  form: {
    schema: [
      {
        type: 'section',
        heading: 'Issue',
        columns: 2,
        schema: [
          { type: 'text', name: 'title', disabled: ({ operation }) => operation === 'edit' },
          { type: 'select', name: 'status', default: 'open' },
          {
            type: 'select',
            name: 'priority',
            options: ({ get }) =>
              get('status') === 'closed'
                ? [{ value: 1, label: 'Low' }]
                : [
                    { value: 1, label: 'Low' },
                    { value: 2, label: 'High' },
                  ],
          },
          {
            type: 'textarea',
            name: 'reason',
            visible: ({ get }) => get('status') === 'closed',
            required: ({ get }) => get('status') === 'closed',
          },
        ],
      },
      {
        type: 'tabs',
        tabs: [
          {
            label: 'Assignment',
            schema: [{ type: 'belongsTo', name: 'assigneeId', relation: 'assignee' }],
          },
        ],
      },
    ],
  },
  infolist: {
    schema: [
      {
        type: 'section',
        heading: 'Issue',
        schema: [
          { type: 'text', field: 'title', copyable: true },
          { type: 'badge', field: 'status', colors: { open: 'info', closed: 'gray' } },
          { type: 'text', field: 'assignee.email', link: true },
          { type: 'datetime', field: 'createdAt' },
        ],
      },
    ],
  },
  actions: ({ action }) => ({
    close: action({
      kind: 'row',
      color: 'warning',
      visible: ({ record }) => record?.status !== 'closed',
      confirmation: { title: 'Close the issue?' },
      form: z.object({ reason: z.string().min(3), notify: z.boolean().default(false) }),
      fields: [
        { type: 'textarea', name: 'reason', required: true },
        { type: 'toggle', name: 'notify' },
      ],
      fillForm: ({ record }) => ({ reason: record?.reason ?? '' }),
    }),
    reopen: action({ kind: 'row', placement: { table: false } }),
    importCsv: action({ kind: 'header', label: 'Import' }),
    assignToMe: action({ kind: 'bulk', confirmation: true }),
  }),
  globalSearch: { fields: ['title', 'assignee.name'], details: ['assignee.name'], limit: 3 },
  softDeletes: true,
});

/** People with a relation manager of their issues (mutually linked by identity with `issues`). */
export const peopleWithIssues = defineResource('people', {
  model: 'Person',
  recordTitle: 'name',
  schema: personF2Schema,
  input: z.object({ name: z.string(), email: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  relationManagers: {
    issues: hasMany(() => issues, { inverse: 'assignee' }),
  },
});

/** A self-referencing (cyclic) relation manager: the thunk is annotated. */
export const cyclicManager = hasMany((): AnyResource => issues, { inverse: 'assignee' });

const deletedAt: FieldMeta = {
  name: 'deletedAt',
  kind: 'scalar',
  type: 'DateTime',
  isList: false,
  isRequired: false,
  isId: false,
  isUnique: false,
  isReadOnly: false,
  isUpdatedAt: false,
  hasDefaultValue: false,
};

const scalar = (name: string, type: string, extra: Partial<FieldMeta> = {}): FieldMeta => ({
  ...deletedAt,
  name,
  type,
  isRequired: true,
  ...extra,
});

/** `metadata` with the columns `issues` needs on `Ticket`. */
export const metadataF2 = {
  ...metadata,
  models: {
    ...metadata.models,
    Ticket: {
      ...metadata.models.Ticket,
      fields: {
        ...metadata.models.Ticket.fields,
        status: scalar('status', 'TicketStatus', { kind: 'enum', hasDefaultValue: true }),
        priority: scalar('priority', 'Int', { hasDefaultValue: true }),
        reason: scalar('reason', 'String', { isRequired: false }),
        deletedAt,
      },
    },
  },
  enums: { ...metadata.enums, TicketStatus: [...TICKET_STATUSES] },
} satisfies ModelMetadata;
