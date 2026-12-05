import { defineResource } from '@fila-ts/core';
import { z } from 'zod';

/** Values of the Prisma enum `Role`, in schema order (checked against the metadata in tests). */
export const USER_ROLES = ['admin', 'editor'] as const;

export const users = defineResource('users', {
  model: 'User',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    role: z.enum(USER_ROLES),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
  input: z.object({
    name: z.string().trim().min(2, 'Name must have at least 2 characters').max(100),
    email: z.string().trim().toLowerCase().max(255).pipe(z.email('Invalid email address')),
    role: z.enum(USER_ROLES).default('editor'),
  }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'email', sortable: true },
      { type: 'badge', field: 'role', colors: { admin: 'primary', editor: 'gray' } },
      { type: 'datetime', field: 'createdAt', label: 'Created', sortable: true },
    ],
    filters: [{ type: 'select', field: 'role' }],
    search: ['name', 'email'],
    defaultSort: [{ field: 'name', order: 'asc' }],
  },
  form: {
    fields: [
      { type: 'text', name: 'name', autoComplete: 'name' },
      { type: 'email', name: 'email', autoComplete: 'email' },
      { type: 'select', name: 'role' },
    ],
  },
  navigation: { group: 'Settings', icon: 'user' },
});
