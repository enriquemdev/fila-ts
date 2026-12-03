/**
 * Customer write schema, shared by the API (validation) and the web app (form resolver).
 *
 * WP0.2 keeps two identical copies: `apps/example-api/src/customers/customer.schema.ts` and
 * `apps/example-web/src/resources/customers/customer.schema.ts` (a unit test in the API fails if
 * they drift). Fase 1 moves it to `@fila-ts/core`.
 */
import { z } from 'zod';

export const customerSchema = z.object({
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
  // Optional: an empty input ('' from a text field) is stored as null.
  phone: z
    .string()
    .trim()
    .max(30, 'Phone must have at most 30 characters')
    .regex(/^\+?[0-9 ().-]{6,30}$/, 'Invalid phone number')
    .or(z.literal(''))
    .nullish()
    .transform((value) => value || null),
});

/** PATCH payload: every field optional; unknown keys are stripped. */
export const customerUpdateSchema = customerSchema.partial();

/** What a form holds / the API accepts. */
export type CustomerInput = z.input<typeof customerSchema>;
/** What the API stores after parsing. */
export type CustomerData = z.output<typeof customerSchema>;
export type CustomerUpdateData = z.output<typeof customerUpdateSchema>;
