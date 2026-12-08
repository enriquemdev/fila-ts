import { defineResource, PASSWORD_MISMATCH_MESSAGE } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createDefaultValues, pickDirtyPatch, recordToFormValues } from './form-values.ts';
import {
  emptyPasswordValues,
  NO_PASSWORDS,
  passwordPlan,
  preparePasswordValues,
  scrubPasswordValues,
  withConfirmationKeys,
} from './password-values.ts';

const accounts = defineResource('accounts', {
  model: 'Account',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({
    name: z.string(),
    password: z.string().min(8).optional(),
    pin: z.string().optional(),
    pinAgain: z.string().optional(),
  }),
  virtual: ['password', 'pin', 'pinAgain'],
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      // Client-only confirmation (`passwordConfirmation` is not in the schema).
      { type: 'password', name: 'password', confirm: true },
      // Server-checked confirmation (`pinAgain` is a schema key).
      { type: 'password', name: 'pin', confirm: { name: 'pinAgain' }, revealable: false },
    ],
  },
});

const plan = passwordPlan(accounts.form.fields, accounts.form.schema, accounts.input);

describe('passwordPlan', () => {
  it('lists password fields and their confirmations', () => {
    expect(plan.passwords).toEqual(['password', 'pin']);
    expect(plan.confirmations).toEqual([
      { field: 'password', key: 'passwordConfirmation', label: undefined, server: false },
      { field: 'pin', key: 'pinAgain', label: undefined, server: true },
    ]);
    expect(
      passwordPlan(
        [{ type: 'text', name: 'name' }],
        [{ type: 'text', name: 'name' }],
        accounts.input,
      ),
    ).toBe(NO_PASSWORDS);
  });

  it('adds confirmation keys right after their password', () => {
    expect(withConfirmationKeys(['name', 'password', 'pin'], plan)).toEqual([
      'name',
      'password',
      'passwordConfirmation',
      'pin',
      'pinAgain',
    ]);
    expect(emptyPasswordValues(plan)).toEqual({
      password: '',
      pin: '',
      passwordConfirmation: '',
      pinAgain: '',
    });
  });
});

describe('preparePasswordValues', () => {
  it('drops empty passwords with their confirmation', () => {
    expect(
      preparePasswordValues(
        { name: 'A', password: '', passwordConfirmation: 'x', pin: null, pinAgain: '1' },
        plan,
      ),
    ).toEqual({ values: { name: 'A' }, errors: {} });
  });

  it('checks matches; keeps only server-checked confirmations', () => {
    expect(
      preparePasswordValues(
        { password: 'abcdefgh', passwordConfirmation: 'abcdefgh', pin: '1234', pinAgain: '1234' },
        plan,
      ),
    ).toEqual({ values: { password: 'abcdefgh', pin: '1234', pinAgain: '1234' }, errors: {} });
    expect(
      preparePasswordValues(
        { password: 'abcdefgh', passwordConfirmation: 'other', pin: '1234', pinAgain: '' },
        plan,
      ).errors,
    ).toEqual({
      passwordConfirmation: PASSWORD_MISMATCH_MESSAGE,
      pinAgain: PASSWORD_MISMATCH_MESSAGE,
    });
  });

  it('never sends the password of a blocked (not writable) field', () => {
    const blocked = new Set(['pin']);
    expect(preparePasswordValues({ pin: '1234', pinAgain: 'nope' }, plan, blocked)).toEqual({
      values: { pin: '1234' },
      errors: {},
    });
  });

  it('is a no-op without passwords', () => {
    const values = { name: 'A' };
    expect(preparePasswordValues(values, NO_PASSWORDS).values).toBe(values);
  });
});

describe('form values of password fields', () => {
  it('start empty and are never prefilled from a record', () => {
    expect(createDefaultValues(accounts)).toEqual({
      name: '',
      password: '',
      pin: '',
      passwordConfirmation: '',
      pinAgain: '',
    });
    expect(
      recordToFormValues(accounts, { id: 1, name: 'Ada', password: 'leaked', pin: '9999' }),
    ).toEqual({ name: 'Ada', password: '', pin: '', passwordConfirmation: '', pinAgain: '' });
  });

  it('ignore a field `default` and a zod `.default()` (review WP2.9 N3)', () => {
    const defaulted = defineResource('defaulted', {
      model: 'Account',
      recordTitle: 'name',
      schema: z.object({ id: z.number().int(), name: z.string() }),
      input: z.object({ name: z.string(), password: z.string().default('zod-default') }),
      virtual: ['password'],
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: {
        fields: [
          { type: 'text', name: 'name' },
          { type: 'password', name: 'password', default: 'field-default' },
        ],
      },
    });
    expect(createDefaultValues(defaulted)).toEqual({ name: '', password: '' });
  });

  it('PATCH: a dirty password goes with its server-checked confirmation only', () => {
    const values = { name: 'Ada', password: 'abcdefgh', pin: '1234', pinAgain: '1234' };
    expect(pickDirtyPatch(values, { pin: true }, accounts)).toEqual({
      pin: '1234',
      pinAgain: '1234',
    });
    expect(pickDirtyPatch(values, { password: true }, accounts)).toEqual({
      password: 'abcdefgh',
    });
    // The confirmation alone (password untouched) is never sent.
    expect(pickDirtyPatch(values, { pinAgain: true }, accounts)).toEqual({});
  });
});

describe('scrubPasswordValues (review WP2.9 M2)', () => {
  it('removes passwords and confirmations from mutation variables, in place', () => {
    const variables = {
      resource: 'accounts',
      values: {
        name: 'A',
        password: 'abcdefgh',
        passwordConfirmation: 'abcdefgh',
        pin: '1',
        pinAgain: '1',
      },
    };
    scrubPasswordValues(variables, plan);
    expect(variables).toEqual({ resource: 'accounts', values: { name: 'A' } });
    // Anything else is left alone.
    expect(() => scrubPasswordValues(undefined, plan)).not.toThrow();
    const other = { values: 'x' };
    scrubPasswordValues(other, plan);
    expect(other).toEqual({ values: 'x' });
  });
});
