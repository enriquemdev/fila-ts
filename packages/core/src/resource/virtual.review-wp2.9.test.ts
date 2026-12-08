/**
 * Review WP2.9 (docs/reviews/wp2.9.md): startup checks of virtual and password fields.
 * `it.fails` = a finding.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineResource, ResourceDefinitionError } from './define-resource.ts';
import { checkPasswordConfirmations, passwordConfirmations } from './virtual.ts';

const define = (form: unknown, virtual: readonly string[] = ['password']) =>
  defineResource('accounts', {
    model: 'Customer',
    schema: z.object({ id: z.number().int(), name: z.string(), phone: z.string().nullable() }),
    input: z.object({
      name: z.string(),
      // A real column the API writes, but not a form field (e.g. set by an integration).
      phone: z.string().nullish(),
      password: z.string().min(8).optional(),
      passwordConfirmation: z.string().optional(),
    }),
    virtual: virtual as never,
    table: { columns: [{ type: 'text', field: 'name' }] },
    form: form as never,
  });

describe('review WP2.9: password confirmation keys', () => {
  // M3: `confirm.name` may name a real (non-virtual) input column that is not a form field. The
  // server then drops that column from EVERY write (checkPasswordConfirmations `drop`) and demands
  // it equal the password whenever a password is sent; §19.2 says the key is declared in
  // `virtual`. Reject it at startup.
  it('M3: confirm.name naming a non-virtual input column is a startup error', () => {
    expect(() =>
      define({
        fields: [
          { type: 'text', name: 'name' },
          { type: 'password', name: 'password', confirm: { name: 'phone' } },
        ],
      }),
    ).toThrow(ResourceDefinitionError);
  });

  // Fixed (wp/2.9): `defineResource` now refuses this configuration (test above); the helper
  // still drops the key, which is why the startup check is needed.
  it('M3 impact: that column is dropped from every write, password or not', () => {
    const confirmations = passwordConfirmations(
      [
        { type: 'text', name: 'name' },
        { type: 'password', name: 'password', confirm: { name: 'phone' } },
      ],
      z.object({ name: z.string(), phone: z.string().nullish(), password: z.string() }),
    );
    const { drop, errors } = checkPasswordConfirmations(confirmations, { phone: '+1 555' });
    expect(drop).toEqual(['phone']);
    expect(errors).toEqual({});
  });

  it('pinned: a server-checked confirmation declared virtual is accepted', () => {
    expect(() =>
      define(
        {
          fields: [
            { type: 'text', name: 'name' },
            { type: 'password', name: 'password', confirm: { name: 'passwordConfirmation' } },
          ],
        },
        ['password', 'passwordConfirmation'],
      ),
    ).not.toThrow();
  });

  it('pinned: confirmation check is strict (missing, null, other type, other string → mismatch)', () => {
    const confirmations = [{ field: 'password', key: 'pc', label: undefined, server: true }];
    for (const pc of [undefined, null, 12345678, ['x'], 'other']) {
      const data = pc === undefined ? { password: 'secret-12' } : { password: 'secret-12', pc };
      expect(checkPasswordConfirmations(confirmations, data).errors).toEqual({
        pc: ['Passwords do not match'],
      });
    }
    // Absent / null password: the confirmation is dropped without error (the schema decides).
    expect(checkPasswordConfirmations(confirmations, { pc: 'x' })).toEqual({
      errors: {},
      drop: ['pc'],
    });
  });
});
