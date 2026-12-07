import { defineResource } from '@fila-ts/core';
import { z } from 'zod';

/** Values of the Prisma enum `Role`, in schema order (checked against the metadata in tests). */
export const USER_ROLES = ['admin', 'editor'] as const;

/** Password rules of the demo (WP2.9): the API hashes it with scrypt into `User.passwordHash`. */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
const password = z
  .string({ error: 'Password is required' })
  .min(PASSWORD_MIN, `Password must have at least ${PASSWORD_MIN} characters`)
  .max(PASSWORD_MAX, `Password must have at most ${PASSWORD_MAX} characters`);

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
    // Virtual (docs/protocol.md §19.1): not a column; the API's hooks hash it into `passwordHash`,
    // which the record schema never selects. Optional: an account can get one later ("Set
    // password"); on edit an absent password means "unchanged".
    password: password.optional(),
  }),
  virtual: ['password'],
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
      // Masked, never prefilled; the confirmation is checked in the browser and never sent.
      {
        type: 'password',
        name: 'password',
        confirm: true,
        helperText: `At least ${PASSWORD_MIN} characters. Leave empty to keep the current one.`,
      },
    ],
  },
  actions: ({ action }) => ({
    // The confirmation is part of the action form: the server checks it too and drops it before
    // the handler (docs/protocol.md §19.2).
    setPassword: action({
      kind: 'row',
      label: 'Set password',
      icon: 'key',
      modal: { heading: 'Set a new password', submitLabel: 'Set password' },
      form: z.object({ password, passwordConfirmation: z.string().optional() }),
      fields: [
        {
          type: 'password',
          name: 'password',
          label: 'New password',
          confirm: { name: 'passwordConfirmation', label: 'Confirm new password' },
        },
      ],
      successNotification: { title: 'Password updated' },
    }),
  }),
  navigation: { group: 'Settings', icon: 'user' },
});
