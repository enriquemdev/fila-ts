/**
 * The shared rule-aware resolver (WP2.4 review F3, M1, N2): the branches `ResourceForm` and the
 * action modal rely on.
 */
import type { FormRuleNodes } from '@fila-ts/core';
import type { ResolverOptions } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { FormValues } from './form-values.ts';
import {
  createFormRulesResolver,
  type FormRulesResolverOptions,
  type FormRulesSnapshot,
  formCanWriteField,
} from './rules-resolver.ts';

const resolverOptions = {
  fields: {},
  shouldUseNativeValidation: false,
  criteriaMode: 'firstError',
  names: undefined,
} as unknown as ResolverOptions<FormValues>;

function run(
  options: Omit<FormRulesResolverOptions, 'read'>,
  snapshot: Partial<FormRulesSnapshot>,
  values: FormValues,
) {
  const resolver = createFormRulesResolver({
    ...options,
    read: () => ({ record: undefined, can: () => true, ...snapshot }),
  });
  return resolver(values, undefined, resolverOptions);
}

const messages = (errors: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(errors).map(([key, error]) => [key, (error as { message?: string }).message]),
  );

describe('createFormRulesResolver', () => {
  it('edit: closures see the stored record merged under the values (M1 a)', async () => {
    // `status` is not a form field: only the record has it. `notes` is required while open.
    const nodes = [
      {
        type: 'textarea',
        name: 'notes',
        required: true,
        visible: ({ get }: { get: (name: string) => unknown }) => get('status') !== 'closed',
      },
    ] as unknown as FormRuleNodes;
    const schema = z.object({ notes: z.string().nullish() });
    const closed = await run(
      { nodes, operation: 'edit', schema },
      { record: { id: 1, status: 'closed', notes: null } },
      { notes: '' },
    );
    expect(closed.errors).toEqual({});
    expect(closed.values).toEqual({});
    const open = await run(
      { nodes, operation: 'edit', schema },
      { record: { id: 1, status: 'open', notes: null } },
      { notes: '' },
    );
    expect(messages(open.errors)).toEqual({ notes: 'Required' });
  });

  it('edit: a stored value outside static options only fails once changed (M1 b)', async () => {
    const nodes = [
      { type: 'select', name: 'tier', options: [{ value: 'a' }, { value: 'b' }] },
      { type: 'text', name: 'name' },
    ] as unknown as FormRuleNodes;
    const schema = z.object({ tier: z.string().optional(), name: z.string().optional() });
    const serverValues = { tier: 'legacy', name: 'Old' };
    const record = { id: 1, ...serverValues };
    const kept = await run(
      { nodes, operation: 'edit', schema },
      { record, serverValues },
      { tier: 'legacy', name: 'New' },
    );
    expect(kept.errors).toEqual({});
    expect(kept.values).toEqual({ tier: 'legacy', name: 'New' });
    const changed = await run(
      { nodes, operation: 'edit', schema },
      { record, serverValues },
      { tier: 'z', name: 'New' },
    );
    expect(messages(changed.errors)).toEqual({ tier: 'Invalid option' });
  });

  it('action: checks Invalid option on computed and static options (N2)', async () => {
    const nodes = [
      {
        type: 'select',
        name: 'level',
        options: ({ get }: { get: (name: string) => unknown }) =>
          get('urgent') === true ? [{ value: 'high' }] : [{ value: 'low' }, { value: 'high' }],
      },
      { type: 'toggle', name: 'urgent' },
    ] as unknown as FormRuleNodes;
    const schema = z.object({ level: z.string().nullish(), urgent: z.boolean().default(false) });
    const result = await run(
      { nodes, operation: 'action', schema, defaultsSchema: schema },
      {},
      { level: 'low', urgent: true },
    );
    expect(messages(result.errors)).toEqual({ level: 'Invalid option' });
  });

  it('drops zod errors of fields that are not writable and leaves them out of the values', async () => {
    const nodes = [
      { type: 'toggle', name: 'escalate' },
      {
        type: 'text',
        name: 'reason',
        visible: ({ get }: { get: (name: string) => unknown }) => get('escalate') === true,
      },
    ] as unknown as FormRuleNodes;
    const schema = z.object({
      escalate: z.boolean().default(false),
      reason: z.string().min(5).nullish(),
    });
    const result = await run(
      { nodes, operation: 'action', schema, defaultsSchema: schema },
      {},
      { escalate: false, reason: 'ab' },
    );
    expect(result.errors).toEqual({});
    expect(result.values).toEqual({ escalate: false });
  });
});

describe('formCanWriteField (WP2.4 review F2, client side)', () => {
  const update = z.object({ notes: z.string().nullish() });

  it('on edit, a form field outside the update schema is not writable', () => {
    const canWrite = formCanWriteField('edit', update, undefined);
    expect(canWrite('notes')).toBe(true);
    expect(canWrite('customerId')).toBe(false);
  });

  it('on create, only the field policy decides', () => {
    const canWrite = formCanWriteField('create', update, (name) => name !== 'secret');
    expect(canWrite('customerId')).toBe(true);
    expect(canWrite('secret')).toBe(false);
  });
});
