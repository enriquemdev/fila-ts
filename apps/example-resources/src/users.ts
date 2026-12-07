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
    avatar: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
  input: z.object({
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
    role: z.enum(USER_ROLES).default('editor'),
    avatar: z.string().nullable().optional(),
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
      {
        type: 'file',
        name: 'avatar',
        label: 'Avatar',
        accept: ['image/png', 'image/jpeg', 'image/webp'],
        maxSize: 2 * 1024 * 1024,
        helperText: 'PNG, JPEG, or WebP up to 2 MB.',
      },
    ],
  },
  navigation: { group: 'Settings', icon: 'user' },
});
