/**
 * Review of WP2.4 (docs/reviews/wp2.4.md): adversarial tests for the bounded fixed point of
 * `applyFormRules` / `resolveFormState`. Tests marked `it.fails` reproduce a finding and pass while
 * the bug is present; the fix lane flips them to `it`. The plain `it` tests pin what the review
 * verified as correct.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { applyFormRules, type FormRuleNodes, resolveFormState } from './form-rules.ts';

/**
 * A shipping form: `shipping` only applies to physical goods; the delivery address is needed
 * unless the parcel is picked up; address notes only make sense once there is an address.
 */
const shippingForm = [
  { type: 'select', name: 'kind', options: [{ value: 'physical' }, { value: 'digital' }] },
  {
    type: 'select',
    name: 'shipping',
    options: [{ value: 'courier' }, { value: 'pickup' }],
    visible: ({ get }: { get: (name: string) => unknown }) => get('kind') === 'physical',
  },
  {
    type: 'text',
    name: 'address',
    required: true,
    visible: ({ get }: { get: (name: string) => unknown }) => get('shipping') !== 'pickup',
  },
  {
    type: 'text',
    name: 'addressNotes',
    visible: ({ get }: { get: (name: string) => unknown }) =>
      typeof get('address') === 'string' && (get('address') as string).length > 0,
  },
] as unknown as FormRuleNodes;

/** The body a client sends when it keeps a stale hidden value (`shipping` from a previous choice). */
const STALE_BODY = {
  kind: 'digital',
  shipping: 'pickup',
  address: 'Main St 1',
  addressNotes: 'Ring twice',
};

const byName = (fields: readonly { name: string }[]) =>
  Object.fromEntries(fields.map((field) => [field.name, field]));

describe('WP2.4 review · fixed point', () => {
  // F1: a field that is non-writable only in a transient pass (because of a value that is itself
  // reverted later) loses its body value for good, yet the final state reports it as writable.
  it.fails('F1: a writable field keeps its value when a stale hidden controller is reverted', () => {
    const result = applyFormRules(shippingForm, STALE_BODY, {
      operation: 'create',
      values: STALE_BODY,
    });
    const fields = byName(result.fields);
    expect(fields.address).toMatchObject({ visible: true, writable: true });
    // Protocol §14.2: only non-writable keys are dropped. Today `address` is dropped in pass 1
    // (the stale `shipping: 'pickup'` hides it) and never restored, so the server answers
    // `Required` for a value the body has (or silently loses it when the field is optional).
    expect(result.dropped).toEqual(['shipping']);
    expect(result.data).toMatchObject({ address: 'Main St 1', addressNotes: 'Ring twice' });
    expect(result.errors).toEqual({});
  });

  it.fails('F1: every field reported writable keeps the value the body sent for it', () => {
    const result = applyFormRules(shippingForm, STALE_BODY, {
      operation: 'create',
      values: STALE_BODY,
    });
    for (const field of result.fields) {
      if (field.writable && Object.hasOwn(STALE_BODY, field.name)) {
        expect(result.data, field.name).toHaveProperty(field.name);
      }
    }
  });

  it.fails('F1: the client state of a dependent follows the value the user sees', () => {
    // `resolveFormState` runs the same fixed point: `address` shows as writable with "Main St 1"
    // in the input, but its dependents are evaluated as if it were empty.
    const fields = byName(
      resolveFormState(shippingForm, { operation: 'create', values: STALE_BODY }),
    );
    expect(fields.address).toMatchObject({ visible: true, writable: true });
    expect(fields.addressNotes).toMatchObject({ visible: true, writable: true });
  });

  // F1 (oscillation): A hides B and B hides A. The protocol says unstable fields fail closed; the
  // implementation reports both writable and drops both values (the fail-closed branch is dead).
  const mutual = [
    {
      type: 'text',
      name: 'a',
      visible: ({ get }: { get: (name: string) => unknown }) => get('b') !== 'x',
    },
    {
      type: 'text',
      name: 'b',
      visible: ({ get }: { get: (name: string) => unknown }) => get('a') !== 'y',
    },
  ] as unknown as FormRuleNodes;

  it.fails('F1: mutually hiding fields never end up writable with their values dropped', () => {
    const body = { a: 'y', b: 'x' };
    const result = applyFormRules(mutual, body, { operation: 'create', values: body });
    for (const field of result.fields) {
      if (Object.hasOwn(body, field.name) && !Object.hasOwn(result.data, field.name)) {
        // Dropped → must be reported as not writable (fail closed), or the client shows an
        // editable field whose value the server throws away with a 201.
        expect(field.writable, field.name).toBe(false);
      }
    }
  });

  it('terminates with at most fields + 1 passes on a long forged chain (verified)', () => {
    let evaluations = 0;
    const size = 60;
    const chain = Array.from({ length: size }, (_, index) => ({
      type: 'text',
      name: `f${index}`,
      visible: ({ get }: { get: (name: string) => unknown }) => {
        evaluations += 1;
        return index === 0 ? false : get(`f${index - 1}`) === 'on';
      },
    })) as unknown as FormRuleNodes;
    const body = Object.fromEntries(Array.from({ length: size }, (_, i) => [`f${i}`, 'on']));
    const result = applyFormRules(chain, body, { operation: 'create', values: body });
    expect(result.data).toEqual({});
    expect(evaluations).toBeLessThanOrEqual(size * (size + 1));
  });

  it('is independent of field declaration order (verified)', () => {
    const reversed = [...(shippingForm as readonly unknown[])].reverse() as FormRuleNodes;
    const body = { kind: 'physical', shipping: 'courier', address: 'x' };
    const a = applyFormRules(shippingForm, body, { operation: 'create', values: body });
    const b = applyFormRules(reversed, body, { operation: 'create', values: body });
    expect(a.data).toEqual(b.data);
    expect(a.errors).toEqual(b.errors);
  });

  it('a throwing closure fails closed without a 500 (verified)', () => {
    const throwing = [
      {
        type: 'select',
        name: 's',
        options: () => {
          throw new Error('boom');
        },
      },
      {
        type: 'text',
        name: 't',
        required: () => {
          throw new Error('boom');
        },
      },
      {
        type: 'text',
        name: 'u',
        visible: () => {
          throw new Error('boom');
        },
      },
    ] as unknown as FormRuleNodes;
    const body = { s: 'a', u: 'forged' };
    const result = applyFormRules(throwing, body, { operation: 'create', values: body });
    expect(result.errors).toEqual({ s: ['Invalid option'], t: ['Required'] });
    expect(result.dropped).toEqual(['u']);
  });

  it('a schema default that is not among the static options is checked on create (verified)', () => {
    const nodes = [
      { type: 'select', name: 'tier', options: [{ value: 'a' }, { value: 'b' }] },
    ] as unknown as FormRuleNodes;
    const schema = z.object({ tier: z.string().default('z') });
    const result = applyFormRules(nodes, {}, { operation: 'create', values: {}, schema });
    expect(result.errors).toEqual({ tier: ['Invalid option'] });
  });
});
