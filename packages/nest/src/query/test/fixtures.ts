/**
 * Test fixtures (not part of the package): resources over the models of
 * `src/query/integration/extra.prisma`, and the metadata the generator emits for them (the
 * integration suite checks it against the real generator output, so the two cannot drift).
 */
import {
  belongsTo,
  decimalString,
  defineResource,
  type FieldMeta,
  type ModelMetadata,
} from '@fila-ts/core';
import { z } from 'zod';

export const PERSON_STATUSES = ['active', 'blocked'] as const;

export const teams = defineResource('teams', {
  model: 'Team',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), code: z.string().nullable() }),
  input: z.object({ name: z.string().min(1), code: z.string().nullable() }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'code' },
    ],
    search: ['name', 'code'],
    // Not a sortable column: `defaultSort` alone makes it sortable (WP1.0 review B1).
    defaultSort: [{ field: 'code', order: 'desc' }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
});

export const people = defineResource('people', {
  model: 'Person',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    nickname: z.string().nullable(),
    status: z.enum(PERSON_STATUSES).nullable(),
    active: z.boolean().nullable(),
    score: z.number().nullable(),
    big: z.number().int().nullable(),
    balance: decimalString().nullable(),
    birthday: z.iso.date().nullable(),
    seenAt: z.iso.datetime().nullable(),
    teamId: z.number().int(),
  }),
  input: z.object({ name: z.string().min(1), teamId: z.number().int() }),
  relations: {
    team: belongsTo(() => teams, { foreignKey: 'teamId', searchable: ['name', 'code'] }),
  },
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'nickname', sortable: true },
      { type: 'badge', field: 'status' },
      { type: 'boolean', field: 'active' },
      { type: 'number', field: 'score', sortable: true },
      { type: 'number', field: 'big', sortable: true },
      { type: 'money', field: 'balance', currency: 'EUR', sortable: true },
      { type: 'date', field: 'birthday', sortable: true },
      { type: 'datetime', field: 'seenAt', sortable: true },
      { type: 'text', field: 'team.name', sortable: true },
      { type: 'text', field: 'team.code', sortable: true },
    ],
    filters: [
      { type: 'text', field: 'name' },
      { type: 'text', field: 'nickname' },
      { type: 'select', field: 'status', multiple: true },
      { type: 'ternary', field: 'active' },
      { type: 'select', field: 'score', options: [{ value: 1.5, label: '1.5' }] },
      { type: 'select', field: 'big', options: [{ value: 0, label: 'Zero' }] },
      { type: 'select', field: 'balance', options: [{ value: 0, label: 'Zero' }] },
      { type: 'dateRange', field: 'birthday' },
      { type: 'dateRange', field: 'seenAt' },
      { type: 'select', field: 'teamId', relation: 'team', multiple: true },
      { type: 'text', field: 'team.name' },
      { type: 'text', field: 'team.code' },
    ],
    search: ['name', 'nickname', 'team.name', 'team.code'],
    defaultSort: [{ field: 'name', order: 'asc' }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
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
    assignee: belongsTo(() => people, {
      foreignKey: 'assigneeId',
      searchable: ['name', 'nickname'],
    }),
  },
  table: {
    columns: [
      { type: 'text', field: 'title', sortable: true },
      { type: 'text', field: 'assignee.name', sortable: true },
      { type: 'text', field: 'assignee.nickname' },
      { type: 'datetime', field: 'createdAt', sortable: true },
    ],
    filters: [
      { type: 'text', field: 'title' },
      { type: 'select', field: 'assigneeId', relation: 'assignee', multiple: true },
      { type: 'text', field: 'assignee.name' },
      { type: 'text', field: 'assignee.nickname' },
      { type: 'dateRange', field: 'createdAt' },
    ],
    search: ['title', 'assignee.name', 'assignee.nickname'],
    defaultSort: [{ field: 'createdAt', order: 'desc' }],
  },
  form: { fields: [{ type: 'text', name: 'title' }] },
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

const relation = (
  name: string,
  type: string,
  relationName: string,
  extra: Partial<FieldMeta> = {},
): FieldMeta =>
  field(name, type, {
    kind: 'object',
    relationName,
    relationFromFields: [],
    relationToFields: [],
    ...extra,
  });

/** What fila-prisma-generator emits for the models of `integration/extra.prisma`. */
export const fixtureMetadata = {
  models: {
    Team: {
      name: 'Team',
      dbName: null,
      fields: {
        id,
        name: field('name', 'String'),
        code: field('code', 'String', { isRequired: false }),
        members: relation('members', 'Person', 'PersonToTeam', { isList: true }),
      },
      primaryKey: null,
      uniqueFields: [],
    },
    Person: {
      name: 'Person',
      dbName: null,
      fields: {
        id,
        name: field('name', 'String'),
        nickname: field('nickname', 'String', { isRequired: false }),
        status: field('status', 'PersonStatus', { kind: 'enum', isRequired: false }),
        active: field('active', 'Boolean', { isRequired: false }),
        score: field('score', 'Float', { isRequired: false }),
        big: field('big', 'BigInt', { isRequired: false }),
        balance: field('balance', 'Decimal', {
          isRequired: false,
          nativeType: ['Decimal', ['30', '10']],
        }),
        birthday: field('birthday', 'DateTime', { isRequired: false, nativeType: ['Date', []] }),
        seenAt: field('seenAt', 'DateTime', { isRequired: false }),
        teamId: field('teamId', 'Int', { isReadOnly: true }),
        team: relation('team', 'Team', 'PersonToTeam', {
          relationFromFields: ['teamId'],
          relationToFields: ['id'],
        }),
        tickets: relation('tickets', 'Ticket', 'PersonToTicket', { isList: true }),
      },
      primaryKey: null,
      uniqueFields: [],
    },
    Ticket: {
      name: 'Ticket',
      dbName: null,
      fields: {
        id,
        title: field('title', 'String'),
        assigneeId: field('assigneeId', 'Int', { isRequired: false, isReadOnly: true }),
        assignee: relation('assignee', 'Person', 'PersonToTicket', {
          isRequired: false,
          relationFromFields: ['assigneeId'],
          relationToFields: ['id'],
        }),
        createdAt: field('createdAt', 'DateTime', {
          hasDefaultValue: true,
          default: { name: 'now', args: [] },
        }),
      },
      primaryKey: null,
      uniqueFields: [['title', 'assigneeId']],
    },
  },
  enums: { PersonStatus: ['active', 'blocked'] },
  constraints: {
    Team_pkey: { model: 'Team', kind: 'primaryKey', fields: ['id'] },
    Person_pkey: { model: 'Person', kind: 'primaryKey', fields: ['id'] },
    Ticket_pkey: { model: 'Ticket', kind: 'primaryKey', fields: ['id'] },
    Ticket_title_assigneeId_key: {
      model: 'Ticket',
      kind: 'unique',
      fields: ['title', 'assigneeId'],
    },
    Person_teamId_fkey: { model: 'Person', kind: 'foreignKey', fields: ['teamId'] },
    Ticket_assigneeId_fkey: { model: 'Ticket', kind: 'foreignKey', fields: ['assigneeId'] },
  },
} as const satisfies ModelMetadata;
