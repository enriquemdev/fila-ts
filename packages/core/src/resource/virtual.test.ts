import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { metadata } from '../test/fixtures.ts';
import { belongsTo, defineResource, ResourceDefinitionError } from './define-resource.ts';
import type {
  InferCreateColumns,
  InferUpdateColumns,
  InferVirtualCreateData,
  InferVirtualKeys,
  InferVirtualUpdateData,
} from './types.ts';
import {
  checkPasswordConfirmations,
  confirmationKey,
  omitKeys,
  PASSWORD_MISMATCH_MESSAGE,
  passwordConfirmations,
  splitVirtual,
} from './virtual.ts';
import { deriveWhitelist } from './whitelist.ts';

const schema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string(),
  createdAt: z.iso.datetime(),
});
const input = z.object({
  name: z.string().min(2),
  email: z.email(),
  password: z.string().min(8).optional(),
  passwordConfirmation: z.string().optional(),
});

const accounts = defineResource('accounts', {
  model: 'Person',
  recordTitle: 'name',
  schema,
  input,
  virtual: ['password', 'passwordConfirmation'],
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    search: ['name'],
  },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
      { type: 'password', name: 'password', confirm: { name: 'passwordConfirmation' } },
    ],
  },
});

function definitionIssues(build: () => unknown): readonly string[] {
  try {
    build();
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error.issues;
    throw error;
  }
  return [];
}

const base = {
  model: 'Person',
  schema,
  input,
  table: { columns: [{ type: 'text' as const, field: 'name' as const }] },
};

describe('virtual · defineResource', () => {
  it('keeps the declared names (frozen) and an empty list by default', () => {
    expect(accounts.virtual).toEqual(['password', 'passwordConfirmation']);
    expect(Object.isFrozen(accounts.virtual)).toBe(true);
    expect(
      defineResource('plain', { ...base, input: z.object({ name: z.string() }) }).virtual,
    ).toEqual([]);
  });

  it('derives an update schema where the virtual key is optional and without default', () => {
    expect(accounts.update.safeParse({}).data).toEqual({});
    expect(accounts.update.safeParse({ password: 'x' }).success).toBe(false);
    expect(accounts.update.safeParse({ password: 'long enough' }).data).toEqual({
      password: 'long enough',
    });
  });

  it.each([
    [['nope'], 'virtual[0]: "nope" is not a key of input or update'],
    [['password', 'password'], 'virtual: "password" appears twice'],
    [['bad-name'], 'virtual[0]: "bad-name" is not a valid field name'],
    [['_form'], 'virtual[0]: "_form" is not a valid field name'],
  ])('rejects %j', (virtual, issue) => {
    expect(
      definitionIssues(() => defineResource('bad', { ...base, virtual: virtual as never })),
    ).toContain(issue);
  });

  it('rejects a virtual name that is a record key, the id or a relation', () => {
    expect(
      definitionIssues(() =>
        defineResource('bad', {
          ...base,
          input: z.object({ name: z.string(), id: z.number() }),
          virtual: ['name', 'id'],
        }),
      ),
    ).toEqual([
      'virtual[0]: "name" is a key of schema (a column the API returns); a virtual field is never read back',
      'virtual[1]: "id" is the primary key, not a virtual field',
    ]);
    const target = defineResource('targets', { ...base, recordTitle: 'name' });
    expect(
      definitionIssues(() =>
        defineResource('bad', {
          ...base,
          schema: schema.extend({ ownerId: z.number().int() }),
          input: z.object({ name: z.string(), owner: z.string() }),
          relations: { owner: belongsTo(() => target, { foreignKey: 'ownerId' }) },
          virtual: ['owner'],
        }),
      ),
    ).toContain('virtual[0]: "owner" is the name of a relation');
  });

  it('rejects virtual file and belongsTo fields', () => {
    expect(
      definitionIssues(() =>
        defineResource('bad', {
          ...base,
          input: z.object({ name: z.string(), avatar: z.string() }),
          virtual: ['avatar'],
          form: {
            fields: [{ type: 'file', name: 'avatar', accept: ['image/png'], maxSize: 10 }],
          },
        }),
      ),
    ).toContain('virtual[0]: "avatar" is a file field; uploaded keys are stored in a column');
  });

  it('checks password fields: confirm options, its key and autoComplete', () => {
    const build = (field: Record<string, unknown>) => () =>
      defineResource('bad', {
        ...base,
        virtual: ['password', 'passwordConfirmation'],
        form: { fields: [{ type: 'text', name: 'name' }, field as never] },
      });
    expect(definitionIssues(build({ type: 'password', name: 'password', confirm: true }))).toEqual(
      [],
    );
    expect(
      definitionIssues(build({ type: 'password', name: 'password', confirm: { name: 'name' } })),
    ).toEqual([
      'form.fields[1]: the confirmation key "name" is another form field',
      'form: the confirmation key "name" of password field "password" is a key of input; declare it in virtual (it is checked, then dropped from every write)',
    ]);
    expect(
      definitionIssues(
        build({ type: 'password', name: 'password', confirm: { name: 'password' } }),
      ),
    ).toEqual(['form.fields[1]: the confirmation key cannot be the password field itself']);
    expect(
      definitionIssues(
        build({ type: 'password', name: 'password', confirm: { name: 'x-y', extra: 1 } }),
      ),
    ).toEqual([
      'form.fields[1]: confirm.extra is not an option',
      'form.fields[1]: confirm.name "x-y" is not a valid field name',
    ]);
    expect(
      definitionIssues(build({ type: 'password', name: 'password', autoComplete: 'off' })),
    ).toEqual(['form.fields[1]: autoComplete must be "new-password" or "current-password"']);
  });

  it('a server-checked confirmation key must be virtual (review WP2.9 M3)', () => {
    const build = (virtual: readonly string[]) => () =>
      defineResource('bad', {
        ...base,
        virtual: virtual as never,
        form: {
          fields: [
            { type: 'text', name: 'name' },
            { type: 'password', name: 'password', confirm: { name: 'passwordConfirmation' } },
          ],
        },
      });
    expect(definitionIssues(build(['password']))).toEqual([
      'form: the confirmation key "passwordConfirmation" of password field "password" is a key of input; declare it in virtual (it is checked, then dropped from every write)',
    ]);
    expect(definitionIssues(build(['password', 'passwordConfirmation']))).toEqual([]);
    // A key outside the schema is a client-only confirmation: nothing to declare.
    expect(
      definitionIssues(() =>
        defineResource('ok', {
          ...base,
          input: z.object({ name: z.string(), password: z.string().optional() }),
          virtual: ['password'],
          form: { fields: [{ type: 'password', name: 'password', confirm: true }] },
        }),
      ),
    ).toEqual([]);
  });

  it('checks password fields in action forms too', () => {
    expect(
      definitionIssues(() =>
        defineResource('bad', {
          ...base,
          actions: ({ action }) => ({
            setPassword: action({
              kind: 'row',
              form: z.object({ password: z.string() }),
              fields: [{ type: 'password', name: 'password', confirm: 'yes' as never }],
            }),
          }),
        }),
      ),
    ).toEqual([
      'actions.setPassword.fields: "password": confirm must be true or { name?, label? }',
    ]);
  });
});

describe('virtual · deriveWhitelist with metadata', () => {
  it('accepts declared non-columns and never whitelists them', () => {
    const whitelist = deriveWhitelist(accounts, metadata);
    expect(whitelist.select).not.toContain('password');
    expect(whitelist.fields.has('password')).toBe(false);
  });

  it('keeps an undeclared non-column input key a startup error', () => {
    const undeclared = defineResource('undeclared', { ...base });
    expect(() => deriveWhitelist(undeclared, metadata)).toThrow(
      /input: "password" does not exist in model Person/,
    );
  });

  it('rejects a virtual name that is a database column or relation', () => {
    const colliding = defineResource('colliding', {
      ...base,
      input: z.object({ name: z.string(), phone: z.string(), tickets: z.string() }),
      virtual: ['phone', 'tickets'],
    });
    let issues: readonly string[] = [];
    try {
      deriveWhitelist(colliding, metadata);
    } catch (error) {
      issues = (error as ResourceDefinitionError).issues;
    }
    expect(issues).toEqual([
      'virtual: "phone" is a column of model Person; a virtual field cannot have the name of a real field',
      'virtual: "tickets" is a relation of model Person; a virtual field cannot have the name of a real field',
    ]);
  });

  it('accepts a password field on a string input', () => {
    expect(() => deriveWhitelist(accounts, metadata)).not.toThrow();
  });
});

describe('virtual · splitting and confirmations', () => {
  it('splits by own keys: absent stays absent, virtual is frozen', () => {
    const { columns, virtual } = splitVirtual(['password'], { name: 'Ada', password: 'secret' });
    expect(columns).toEqual({ name: 'Ada' });
    expect(virtual).toEqual({ password: 'secret' });
    expect(Object.isFrozen(virtual)).toBe(true);
    const absent = splitVirtual(['password'], { name: 'Ada' });
    expect(Object.hasOwn(absent.virtual, 'password')).toBe(false);
    expect(omitKeys({ a: 1, b: 2 }, ['b'])).toEqual({ a: 1 });
  });

  it('finds confirmations and whether the server checks them', () => {
    expect(passwordConfirmations(accounts.form.schema, accounts.input)).toEqual([
      { field: 'password', key: 'passwordConfirmation', label: undefined, server: true },
    ]);
    expect(confirmationKey({ type: 'password', name: 'secret', confirm: true })).toBe(
      'secretConfirmation',
    );
    expect(confirmationKey({ type: 'password', name: 'secret' })).toBeUndefined();
    expect(
      passwordConfirmations(
        [{ type: 'password', name: 'secret', confirm: { label: 'Again' } }],
        z.object({ secret: z.string() }),
      ),
    ).toEqual([{ field: 'secret', key: 'secretConfirmation', label: 'Again', server: false }]);
  });

  it('checks server confirmations and always drops their key', () => {
    const confirmations = passwordConfirmations(accounts.form.schema, accounts.input);
    expect(
      checkPasswordConfirmations(confirmations, {
        password: 'abcdefgh',
        passwordConfirmation: 'abcdefgh',
      }),
    ).toEqual({ errors: {}, drop: ['passwordConfirmation'] });
    expect(
      checkPasswordConfirmations(confirmations, {
        password: 'abcdefgh',
        passwordConfirmation: 'other',
      }).errors,
    ).toEqual({ passwordConfirmation: [PASSWORD_MISMATCH_MESSAGE] });
    expect(checkPasswordConfirmations(confirmations, { password: 'abcdefgh' }).errors).toEqual({
      passwordConfirmation: [PASSWORD_MISMATCH_MESSAGE],
    });
    // No password (unchanged on PATCH, or dropped by the rules): the confirmation is just dropped.
    expect(checkPasswordConfirmations(confirmations, { passwordConfirmation: 'x' })).toEqual({
      errors: {},
      drop: ['passwordConfirmation'],
    });
    // Client-only confirmations are not the server's business.
    expect(
      checkPasswordConfirmations(
        [{ field: 'p', key: 'pConfirmation', label: undefined, server: false }],
        { p: 'a' },
      ),
    ).toEqual({ errors: {}, drop: [] });
  });
});

describe('virtual · types', () => {
  it('separates columns and virtual keys for the hooks', () => {
    expectTypeOf<InferVirtualKeys<typeof accounts>>().toEqualTypeOf<
      'password' | 'passwordConfirmation'
    >();
    expectTypeOf<InferCreateColumns<typeof accounts>['name']>().toEqualTypeOf<string>();
    expectTypeOf<InferCreateColumns<typeof accounts>['password']>().toEqualTypeOf<undefined>();
    expectTypeOf<InferUpdateColumns<typeof accounts>['password']>().toEqualTypeOf<undefined>();
    expectTypeOf<InferVirtualCreateData<typeof accounts>['password']>().toEqualTypeOf<
      string | undefined
    >();
    expectTypeOf<InferVirtualUpdateData<typeof accounts>['password']>().toEqualTypeOf<
      string | undefined
    >();
  });

  it('only accepts input keys in virtual', () => {
    expect(
      definitionIssues(() =>
        defineResource('typed', {
          ...base,
          // @ts-expect-error: not a key of input
          virtual: ['nope'],
        }),
      ),
    ).toHaveLength(1);
  });
});
