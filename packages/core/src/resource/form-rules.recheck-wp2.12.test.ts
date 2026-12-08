/**
 * Re-check of wp/2.12 (docs/reviews/wp2.4.md, "Re-check of wp/2.12"): pins of the new fixed point.
 *
 * - The fix lane's random-graph test checks "writable ⇒ kept" and "dropped ⇒ non-writable", but not
 *   the security invariant "non-writable ⇒ its key is not in `data`". Removing the growth step of
 *   the fail-closed branch (`form-rules.ts`, "Grow the union…") passed every core test; the
 *   arbitrary rule graphs below catch it.
 * - The cycle lock on the client (re-check finding R2): pinned as current behaviour so a change to it
 *   is deliberate.
 */
import { describe, expect, it } from 'vitest';
import { applyFormRules, type FormRuleNodes, resolveFormState } from './form-rules.ts';

/** Fields whose visibility is an arbitrary truth table over which fields hold a value. */
function truthTableNodes(names: readonly string[], tables: readonly string[]): FormRuleNodes {
  return names.map((name, index) => ({
    type: 'text',
    name,
    visible: ({ get }: { get: (field: string) => unknown }) => {
      let mask = 0;
      names.forEach((other, bit) => {
        if (get(other) !== undefined) mask |= 1 << bit;
      });
      return tables[index]?.[mask] === '1';
    },
  })) as unknown as FormRuleNodes;
}

describe('re-check wp/2.12 · F1 fail-closed branch', () => {
  it('a field that is not writable never keeps its key in data (found counterexample)', () => {
    // Found by a random search: without the growth step, f1 is reported non-writable but its value
    // stays in `data`.
    const names = ['f0', 'f1', 'f2', 'f3'];
    const nodes = truthTableNodes(names, [
      '0010100011010111',
      '0101101101110110',
      '0011111111010000',
      '0000011100100001',
    ]);
    const body = { f0: 'v', f1: 'v', f2: 'v', f3: 'v' };
    const result = applyFormRules(nodes, body, { operation: 'create', values: body });
    for (const field of result.fields) {
      if (!field.writable) expect(result.data, field.name).not.toHaveProperty(field.name);
    }
  });

  it('holds "non-writable ⇒ dropped" on arbitrary rule graphs (deterministic seed)', () => {
    let seed = 3;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let round = 0; round < 3000; round++) {
      const size = 3 + Math.floor(random() * 2);
      const names = Array.from({ length: size }, (_, i) => `f${i}`);
      const tables = names.map(() =>
        Array.from({ length: 1 << size }, () => (random() < 0.5 ? '1' : '0')).join(''),
      );
      const nodes = truthTableNodes(names, tables);
      const body = Object.fromEntries(names.map((name) => [name, 'v']));
      const result = applyFormRules(nodes, body, { operation: 'create', values: body });
      for (const field of result.fields) {
        if (!field.writable) {
          expect(result.data, `${field.name} ${JSON.stringify(tables)}`).not.toHaveProperty(
            field.name,
          );
        }
        if (field.writable) expect(result.data).toHaveProperty(field.name);
      }
    }
  });
});

describe('re-check wp/2.12 · R2 cycle lock on the client (current behaviour)', () => {
  const empty = (value: unknown) => value === undefined || value === null || value === '';
  // "Either a percent or an amount": each alternative shows only while the other is empty.
  const nodes = [
    {
      type: 'text',
      name: 'percent',
      visible: ({ get }: { get: (n: string) => unknown }) => empty(get('amount')),
    },
    {
      type: 'text',
      name: 'amount',
      visible: ({ get }: { get: (n: string) => unknown }) => empty(get('percent')),
    },
  ] as unknown as FormRuleNodes;

  it('both prefilled alternatives render visible but disabled (the user cannot clear either)', () => {
    const values = { percent: 10, amount: 5 };
    const fields = resolveFormState(nodes, { operation: 'action', values });
    expect(
      fields.map(({ name, visible, disabled, writable }) => ({
        name,
        visible,
        disabled,
        writable,
      })),
    ).toEqual([
      { name: 'percent', visible: true, disabled: true, writable: false },
      { name: 'amount', visible: true, disabled: true, writable: false },
    ]);
  });
});
