import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { issues } from '../test/fixtures-f2.ts';
import {
  applyFormRules,
  evaluateFormState,
  type FormRuleNodes,
  isEmptyFormValue,
  resolveFormState,
} from './form-rules.ts';

const nodes = issues.form.schema as FormRuleNodes;

const state = (
  values: Record<string, unknown>,
  extra: Partial<Parameters<typeof evaluateFormState>[1]> = {},
) =>
  Object.fromEntries(
    evaluateFormState(nodes, { operation: 'create', values, ...extra }).map((field) => [
      field.name,
      field,
    ]),
  );

describe('evaluateFormState', () => {
  it('evaluates visible, disabled, required and options from the values', () => {
    const open = state({ status: 'open' });
    expect(open.reason).toMatchObject({ visible: false, required: false, writable: false });
    expect(open.title).toMatchObject({ visible: true, disabled: false, writable: true });
    expect(open.priority?.options).toHaveLength(2);

    const closed = state({ status: 'closed' });
    expect(closed.reason).toMatchObject({ visible: true, required: true, writable: true });
    expect(closed.priority?.options).toEqual([{ value: 1, label: 'Low' }]);
  });

  it('uses the operation and the field policy', () => {
    const edit = state({}, { operation: 'edit', record: { id: 1 } });
    expect(edit.title).toMatchObject({ disabled: true, writable: false });
    const denied = state({}, { canWriteField: (name) => name !== 'assigneeId' });
    expect(denied.assigneeId).toMatchObject({ visible: true, disabled: true, writable: false });
  });

  it('hides the fields of hidden containers (tabs, sections, steps)', () => {
    const fields = evaluateFormState(
      [
        { type: 'section', visible: () => false, schema: [{ type: 'text', name: 'a' }] },
        {
          type: 'tabs',
          tabs: [
            {
              label: 'T',
              visible: ({ can }) => can('update'),
              schema: [{ type: 'text', name: 'b' }],
            },
          ],
        },
      ],
      { operation: 'edit', values: {}, can: () => false },
    );
    expect(fields.map((field) => [field.name, field.visible])).toEqual([
      ['a', false],
      ['b', false],
    ]);
  });

  it('fails closed when a closure throws', () => {
    const boom = () => {
      throw new Error('boom');
    };
    const [field] = evaluateFormState(
      [{ type: 'select', name: 'a', visible: boom, options: boom }],
      { operation: 'create', values: {} },
    );
    expect(field).toMatchObject({ visible: false, writable: false, options: [] });
    const [disabled] = evaluateFormState(
      [{ type: 'text', name: 'a', disabled: boom, required: boom }],
      {
        operation: 'create',
        values: {},
      },
    );
    expect(disabled).toMatchObject({ disabled: true, required: true, writable: false });
    const [policy] = evaluateFormState([{ type: 'text', name: 'a' }], {
      operation: 'create',
      values: {},
      canWriteField: boom,
    });
    expect(policy?.writable).toBe(false);
  });

  it('only allows a closure result that is exactly true', () => {
    const [field] = evaluateFormState(
      [{ type: 'text', name: 'a', visible: (() => 'yes') as never }],
      { operation: 'create', values: {} },
    );
    expect(field?.visible).toBe(false);
  });
});

describe('applyFormRules', () => {
  it('drops the keys of fields that are not writable', () => {
    const body = { title: 'Changed', status: 'open', reason: 'sneaky', priority: 1 };
    const record = { id: 1, title: 'Old', reason: null };
    const result = applyFormRules(nodes, body, {
      operation: 'edit',
      values: { ...record, ...body },
      record,
    });
    expect(result.data).toEqual({ status: 'open', priority: 1 });
    expect(result.dropped).toEqual(['title', 'reason']);
    expect(result.errors).toEqual({});
  });

  it('reports Required on the merged values (a PATCH cannot skip a required field)', () => {
    const body = { status: 'closed' };
    const record = { id: 1, status: 'open', reason: null };
    const result = applyFormRules(nodes, body, {
      operation: 'edit',
      values: { ...record, ...body },
      record,
    });
    expect(result.errors).toEqual({ reason: ['Required'] });
    const ok = applyFormRules(
      nodes,
      { status: 'closed', reason: 'Fixed' },
      {
        operation: 'create',
        values: { status: 'closed', reason: 'Fixed' },
      },
    );
    expect(ok.errors).toEqual({});
  });

  it('rejects values outside explicit options', () => {
    const body = { status: 'closed', reason: 'x', priority: 2 };
    const result = applyFormRules(nodes, body, { operation: 'create', values: body });
    expect(result.errors).toEqual({ priority: ['Invalid option'] });
    const strict = applyFormRules(
      nodes,
      { priority: '1' },
      { operation: 'create', values: { priority: '1' } },
    );
    expect(strict.errors).toEqual({ priority: ['Invalid option'] });
  });

  it('leaves input keys without a form field to the input schema', () => {
    const result = applyFormRules(
      [{ type: 'text', name: 'a' }],
      { a: 'x', b: 'y' },
      {
        operation: 'create',
        values: { a: 'x', b: 'y' },
      },
    );
    expect(result.data).toEqual({ a: 'x', b: 'y' });
  });

  it('is safe with prototype keys', () => {
    const body = JSON.parse('{"__proto__": {"polluted": true}, "constructor": 1}') as Record<
      string,
      unknown
    >;
    const result = applyFormRules([{ type: 'text', name: '__proto__', visible: false }], body, {
      operation: 'create',
      values: body,
    });
    expect(Object.hasOwn(result.data, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  // ── WP2.0 review B1 & N5 ──

  it('re-evaluates dependent fields after dropping forged non-writable fields (B1)', () => {
    const schemaNodes: FormRuleNodes = [
      {
        type: 'select',
        name: 'role',
        options: [
          { value: 'user', label: 'User' },
          { value: 'admin', label: 'Admin' },
        ],
      },
      {
        type: 'textarea',
        name: 'adminNotes',
        visible: ({ get }) => get('role') === 'admin',
      },
      {
        type: 'text',
        name: 'auditReason',
        required: ({ get }) => get('role') === 'user',
      },
    ];
    const record = { role: 'user', adminNotes: null, auditReason: null };
    const body = { role: 'admin', adminNotes: 'escalated' };
    const result = applyFormRules(schemaNodes, body, {
      operation: 'edit',
      values: { ...record, ...body },
      record,
      canWriteField: (name) => name !== 'role',
    });
    expect(result.data).toEqual({});
    expect(result.dropped).toEqual(['role', 'adminNotes']);
    expect(result.errors).toEqual({ auditReason: ['Required'] });
  });

  it('reverts forged non-writable fields on create (back to schema default or absent) (B1)', () => {
    const input = z.object({
      role: z.enum(['user', 'admin']).default('user'),
      adminNotes: z.string().nullish(),
      reason: z.string().nullish(),
    });
    const schemaNodes: FormRuleNodes = [
      { type: 'text', name: 'role', disabled: true },
      { type: 'text', name: 'adminNotes', visible: ({ get }) => get('role') === 'admin' },
      { type: 'text', name: 'reason', required: ({ get }) => get('role') === 'user' },
    ];
    const body = { role: 'admin', adminNotes: 'escalated' };
    const result = applyFormRules(schemaNodes, body, {
      operation: 'create',
      values: body,
      schema: input,
    });
    expect(result.data).toEqual({});
    expect(result.dropped).toEqual(['role', 'adminNotes']);
    expect(result.errors).toEqual({ reason: ['Required'] });
  });

  it('drops a forged dependency chain longer than any fixed pass cap (WP2.0 re-check R-I1)', () => {
    const length = 20;
    const chain: FormRuleNodes = Array.from({ length }, (_, index) =>
      index === 0
        ? { type: 'text', name: 'f0', disabled: true }
        : {
            type: 'text',
            name: `f${index}`,
            visible: ({ get }) => get(`f${index - 1}`) === 'x',
          },
    );
    const body = Object.fromEntries(chain.map((node) => [(node as { name: string }).name, 'x']));
    const result = applyFormRules(chain, body, { operation: 'create', values: body });
    expect(result.data).toEqual({});
    expect(result.dropped).toHaveLength(length);
  });

  it('validates dynamic options against resulting values on PATCH even when the key is omitted (B1)', () => {
    const record = { id: 1, title: 'Old', status: 'open', priority: 2, reason: null };
    const body = { status: 'closed', reason: 'done' };
    const result = applyFormRules(nodes, body, {
      operation: 'edit',
      values: { ...record, ...body },
      record,
    });
    expect(result.errors).toEqual({ priority: ['Invalid option'] });

    // Providing a valid priority for the new status passes.
    const fixedBody = { status: 'closed', reason: 'done', priority: 1 };
    const ok = applyFormRules(nodes, fixedBody, {
      operation: 'edit',
      values: { ...record, ...fixedBody },
      record,
    });
    expect(ok.errors).toEqual({});
  });

  it('applies schema .default() values on POST and actions so required/options are not skipped (B1)', () => {
    const input = z.object({
      status: z.enum(['open', 'closed']).default('open'),
      reason: z.string().nullish(),
      priority: z.number().int().default(2),
    });
    const schemaNodes: FormRuleNodes = [
      { type: 'select', name: 'status' },
      { type: 'textarea', name: 'reason', required: ({ get }) => get('status') === 'open' },
      {
        type: 'select',
        name: 'priority',
        options: ({ get }) =>
          get('status') === 'open' ? [{ value: 1, label: 'Only 1' }] : [{ value: 2, label: 'Two' }],
      },
    ];
    const postResult = applyFormRules(
      schemaNodes,
      {},
      {
        operation: 'create',
        values: {},
        schema: input,
      },
    );
    expect(postResult.errors).toEqual({
      reason: ['Required'],
      priority: ['Invalid option'],
    });
    // Same for an action form with .default().
    const actionForm = z.object({
      notify: z.boolean().default(true),
      message: z.string().nullish(),
    });
    const actionNodes: FormRuleNodes = [
      { type: 'toggle', name: 'notify' },
      { type: 'text', name: 'message', required: ({ get }) => get('notify') === true },
    ];
    const actionResult = applyFormRules(
      actionNodes,
      {},
      {
        operation: 'action',
        values: {},
        schema: actionForm,
      },
    );
    expect(actionResult.errors).toEqual({ message: ['Required'] });
  });

  it('handles non-object bodies and malformed option items safely (N5)', () => {
    const arrayBody = applyFormRules([{ type: 'text', name: 'a' }], ['x', 'y'] as never, {
      operation: 'create',
      values: ['x', 'y'] as never,
    });
    expect(arrayBody.data).toEqual({});
    expect(arrayBody.errors).toEqual({});

    const malformedOptions = applyFormRules(
      [
        {
          type: 'select',
          name: 'choice',
          options: (() => [null, undefined, 'bad', { value: 1, label: 'One' }]) as never,
        },
      ],
      { choice: 2 },
      { operation: 'create', values: { choice: 2 } },
    );
    expect(malformedOptions.errors).toEqual({ choice: ['Invalid option'] });
    expect(malformedOptions.fields[0]?.options).toEqual([{ value: 1, label: 'One' }]);
  });
});

describe('isEmptyFormValue', () => {
  it('treats missing, null, blank strings and empty lists as empty', () => {
    expect([undefined, null, '', '  ', []].every(isEmptyFormValue)).toBe(true);
    expect([0, false, 'x', [1]].some(isEmptyFormValue)).toBe(false);
  });
});

describe('resolveFormState (WP2.0 re-check R-I2)', () => {
  it('matches the server fixed point when a hidden value still sits in the form state', () => {
    const chain: FormRuleNodes = [
      { type: 'select', name: 'type' },
      { type: 'text', name: 'companyName', visible: ({ get }) => get('type') === 'company' },
      {
        type: 'text',
        name: 'vatId',
        visible: ({ get }) => !isEmptyFormValue(get('companyName')),
      },
    ];
    const values = { type: 'person', companyName: 'ACME', vatId: 'X1' };
    const input = { operation: 'create' as const, values };
    const onePass = evaluateFormState(chain, input).find((field) => field.name === 'vatId');
    expect(onePass?.visible).toBe(true);
    const resolved = resolveFormState(chain, input).find((field) => field.name === 'vatId');
    expect(resolved).toMatchObject({ visible: false, writable: false });
    expect(applyFormRules(chain, values, input).data).toEqual({ type: 'person' });
  });
});
