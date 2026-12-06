// @vitest-environment jsdom
import {
  type AnyResource,
  belongsTo,
  type ConditionalFilter,
  decimalString,
  defineResource,
  FILTER_OPERATORS,
  type Filter,
  type FilterOperator,
  MAX_FILTERS,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_IN_VALUES,
  MAX_STRING_LENGTH,
  parseListQuery,
  serializeListQuery,
} from '@fila-ts/core';
import { Refine } from '@refinedev/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { ThemeProvider } from 'next-themes';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { TableFilterValues } from './filters.ts';
import { QueryBuilder } from './query-builder.tsx';
import { QUERY_BUILDER_OPERATOR_LABELS } from './query-builder-model.ts';
import { clientWhitelist } from './use-resource-table.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name'] },
  form: { fields: [] },
});

const catalog = defineResource('catalog', {
  model: 'Catalog',
  recordTitle: 'title',
  schema: z.object({
    id: z.number().int(),
    title: z.string(),
    notes: z.string().nullable(),
    stock: z.number().int(),
    price: decimalString(),
    active: z.boolean(),
    dueOn: z.iso.date(),
    createdAt: z.iso.datetime(),
    status: z.enum(['draft', 'published', 'archived']),
    customerId: z.number().int(),
  }),
  input: z.object({ title: z.string() }),
  relations: { customer: belongsTo(() => customers, { foreignKey: 'customerId' }) },
  table: {
    columns: [
      { type: 'text', field: 'title', label: 'Title' },
      { type: 'money', field: 'price', currency: 'EUR', label: 'Price' },
      { type: 'datetime', field: 'createdAt', label: 'Created' },
    ],
    filters: [{ type: 'ternary', field: 'active', trueLabel: 'Active', falseLabel: 'Inactive' }],
    queryBuilder: [
      'title',
      'notes',
      'stock',
      'price',
      'active',
      'dueOn',
      'createdAt',
      'status',
      'id',
      'customerId',
    ],
  },
  form: { fields: [] },
});

const whitelist = clientWhitelist(catalog);

type Custom = (params: { query?: URLSearchParams }) => Promise<{ data: unknown }>;

function Harness({
  resource = catalog,
  initialValue,
  tableFilters = {},
  resetToken = 0,
  onChange = () => {},
  custom = async () => ({
    data: {
      data: [
        { value: 1, label: 'Ada Lovelace' },
        { value: 2, label: 'Grace Hopper' },
      ],
    },
  }),
}: {
  resource?: AnyResource;
  initialValue?: ConditionalFilter;
  tableFilters?: TableFilterValues;
  resetToken?: number;
  onChange?: (next: ConditionalFilter | undefined) => void;
  custom?: Custom;
}) {
  const [value, setValue] = useState<ConditionalFilter | undefined>(initialValue);
  return (
    <ThemeProvider attribute="class">
      <Refine dataProvider={{ default: { custom } as never }} options={{ disableTelemetry: true }}>
        <QueryBuilder
          resource={resource}
          whitelist={clientWhitelist(resource)}
          value={value}
          tableFilters={tableFilters}
          resetToken={resetToken}
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
        />
      </Refine>
    </ThemeProvider>
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function openBuilder(u: ReturnType<typeof user>) {
  await u.click(screen.getByRole('button', { name: /^Filters/ }));
  return screen.findByRole('dialog', { name: 'Advanced filters' });
}

async function pickSelectOption(
  u: ReturnType<typeof user>,
  scope: HTMLElement,
  comboboxName: RegExp,
  optionName: string,
) {
  await u.click(within(scope).getByRole('combobox', { name: comboboxName }));
  await u.click(await screen.findByRole('option', { name: optionName }));
}

function assertValidProtocol(filter: ConditionalFilter | undefined, wl = whitelist) {
  expect(filter).toBeDefined();
  const params = serializeListQuery({ filters: filter ? [filter] : [] });
  const parsed = parseListQuery(params, wl);
  expect(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.error)).toBe(true);
}

describe('QueryBuilder UI: every operator in docs/protocol.md §5.5 passes parseListQuery', () => {
  const testedOperators = new Set<FilterOperator>();

  it.each([
    ['eq', 'Widget'],
    ['ne', 'Legacy'],
    ['contains', 'Pro 100%'],
    ['ncontains', 'Beta'],
    ['startswith', 'SKU-'],
    ['endswith', '-XL'],
  ] as const)('string operator %s emits a valid filter', async (operator, text) => {
    testedOperators.add(operator);
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();
    const dialog = await openBuilder(u);

    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
    await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS[operator]);
    const input = within(row).getByRole('textbox', { name: 'Value' });
    await u.type(input, `${text}{Enter}`);

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const emitted = onChange.mock.lastCall?.[0] as ConditionalFilter;
    expect(emitted).toEqual({
      operator: 'and',
      value: [{ field: 'title', operator, value: text }],
    });
    assertValidProtocol(emitted);
  });

  it.each(['in', 'nin'] as const)(
    'string list operator %s emits a valid filter',
    async (operator) => {
      testedOperators.add(operator);
      const onChange = vi.fn();
      render(<Harness onChange={onChange} />);
      const u = user();
      const dialog = await openBuilder(u);

      await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
      const row = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
      await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS[operator]);

      const addInput = within(row).getByRole('textbox', { name: 'Add value' });
      await u.type(addInput, 'Alpha{Enter}');
      await u.type(addInput, 'Beta{Enter}');

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
      const emitted = onChange.mock.lastCall?.[0] as ConditionalFilter;
      expect(emitted).toEqual({
        operator: 'and',
        value: [{ field: 'title', operator, value: ['Alpha', 'Beta'] }],
      });
      assertValidProtocol(emitted);
    },
  );

  it.each(['null', 'nnull'] as const)(
    'nullable operator %s hides value input and emits valid filter',
    async (operator) => {
      testedOperators.add(operator);
      const onChange = vi.fn();
      render(<Harness onChange={onChange} />);
      const u = user();
      const dialog = await openBuilder(u);

      await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
      const row = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
      await pickSelectOption(u, row, /^Field/, 'Notes');
      await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS[operator]);

      expect(within(row).queryByRole('textbox')).toBeNull();
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      const emitted = onChange.mock.lastCall?.[0] as ConditionalFilter;
      expect(emitted).toEqual({
        operator: 'and',
        value: [{ field: 'notes', operator }],
      });
      assertValidProtocol(emitted);
    },
  );

  it.each([
    ['lt', '100', 100],
    ['lte', '50', 50],
    ['gt', '5', 5],
    ['gte', '10', 10],
  ] as const)(
    'number comparison operator %s emits int number and passes parseListQuery',
    async (operator, raw, expected) => {
      testedOperators.add(operator);
      const onChange = vi.fn();
      render(<Harness onChange={onChange} />);
      const u = user();
      const dialog = await openBuilder(u);

      await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
      const row = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
      await pickSelectOption(u, row, /^Field/, 'Stock');
      await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS[operator]);
      await u.type(within(row).getByRole('textbox', { name: 'Value' }), `${raw}{Enter}`);

      await waitFor(() => expect(onChange).toHaveBeenCalled());
      const emitted = onChange.mock.lastCall?.[0] as ConditionalFilter;
      expect(emitted).toEqual({
        operator: 'and',
        value: [{ field: 'stock', operator, value: expected }],
      });
      assertValidProtocol(emitted);
    },
  );

  it('decimal between operator emits canonical strings and passes parseListQuery', async () => {
    testedOperators.add('between');
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();
    const dialog = await openBuilder(u);

    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
    await pickSelectOption(u, row, /^Field/, 'Price');
    await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS.between);

    await u.type(within(row).getByRole('textbox', { name: 'From value' }), '10.50{Enter}');
    await u.type(within(row).getByRole('textbox', { name: 'To value' }), '99.90{Enter}');

    await waitFor(() => {
      const last = onChange.mock.lastCall?.[0] as ConditionalFilter | undefined;
      expect(last).toEqual({
        operator: 'and',
        value: [{ field: 'price', operator: 'between', value: ['10.5', '99.9'] }],
      });
    });
    assertValidProtocol(onChange.mock.lastCall?.[0] as ConditionalFilter);
  });

  it('boolean, enum (scalar + multi), date/datetime, id, and relation fields all pass parseListQuery', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();
    const dialog = await openBuilder(u);

    // 1. Boolean: active eq true
    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
    await pickSelectOption(u, row, /^Field/, 'Active');
    await pickSelectOption(u, row, /^Value/, 'True');
    await waitFor(() =>
      expect(onChange.mock.lastCall?.[0]).toEqual({
        operator: 'and',
        value: [{ field: 'active', operator: 'eq', value: true }],
      }),
    );
    assertValidProtocol(onChange.mock.lastCall?.[0] as ConditionalFilter);

    // 2. Enum multi: status in [draft, published]
    await pickSelectOption(u, row, /^Field/, 'Status');
    await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS.in);
    await u.click(within(row).getByRole('button', { name: /^Value/ }));
    const enumPopup = await screen.findByRole('dialog', { name: 'Status values' });
    await u.click(within(enumPopup).getByRole('checkbox', { name: 'Draft' }));
    await u.click(within(enumPopup).getByRole('checkbox', { name: 'Published' }));
    await u.keyboard('{Escape}');
    await waitFor(() =>
      expect(onChange.mock.lastCall?.[0]).toEqual({
        operator: 'and',
        value: [{ field: 'status', operator: 'in', value: ['draft', 'published'] }],
      }),
    );
    assertValidProtocol(onChange.mock.lastCall?.[0] as ConditionalFilter);

    // 3. Date: dueOn gte <today>
    await pickSelectOption(u, row, /^Field/, 'Due on');
    await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS.gte);
    await u.click(within(row).getByRole('button', { name: /^Value/ }));
    const cal = await screen.findByRole('dialog', { name: 'Value: choose a date' });
    const dayButtons = within(cal)
      .getAllByRole('button')
      .filter((btn) => btn.hasAttribute('data-day'));
    expect(dayButtons.length).toBeGreaterThan(0);
    await u.click(dayButtons[0] as HTMLElement);
    await waitFor(() => {
      const last = onChange.mock.lastCall?.[0] as ConditionalFilter;
      expect(last?.value[0]).toMatchObject({ field: 'dueOn', operator: 'gte' });
    });
    assertValidProtocol(onChange.mock.lastCall?.[0] as ConditionalFilter);

    // 4. Primary key ID: id eq 42
    await pickSelectOption(u, row, /^Field/, 'Id');
    await u.type(within(row).getByRole('textbox', { name: 'Value' }), '42{Enter}');
    await waitFor(() =>
      expect(onChange.mock.lastCall?.[0]).toEqual({
        operator: 'and',
        value: [{ field: 'id', operator: 'eq', value: 42 }],
      }),
    );
    assertValidProtocol(onChange.mock.lastCall?.[0] as ConditionalFilter);

    // 5. BelongsTo relation ID: customerId in [1]
    await pickSelectOption(u, row, /^Field/, 'Customer id');
    await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS.in);
    await u.click(within(row).getByRole('button', { name: /^Value/ }));
    const relPopup = await screen.findByRole('dialog', { name: 'Customer id' });
    await u.click(await within(relPopup).findByRole('checkbox', { name: 'Ada Lovelace' }));
    await u.keyboard('{Escape}');
    await waitFor(() =>
      expect(onChange.mock.lastCall?.[0]).toEqual({
        operator: 'and',
        value: [{ field: 'customerId', operator: 'in', value: [1] }],
      }),
    );
    assertValidProtocol(onChange.mock.lastCall?.[0] as ConditionalFilter);

    // Confirm every single operator in FILTER_OPERATORS was covered by UI tests above.
    expect([...testedOperators].sort()).toEqual([...FILTER_OPERATORS].sort());
  });
});

describe('QueryBuilder nested AND/OR groups and MAX_FILTER_DEPTH', () => {
  it('builds a nested AND/OR filter, enforces MAX_FILTER_DEPTH in UI, and resets cleanly', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();
    const dialog = await openBuilder(u);

    // Root condition: active eq true
    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const firstRow = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
    await pickSelectOption(u, firstRow, /^Field/, 'Active');
    await pickSelectOption(u, firstRow, /^Value/, 'True');

    // Add nested OR group (at depth 2; its conditions sit at depth 3 = MAX_FILTER_DEPTH)
    await u.click(within(dialog).getByRole('button', { name: 'Add group' }));
    const group = within(dialog).getByRole('group', { name: 'Group 2' });
    // Cannot add another subgroup inside depth-2 group because depth 4 > MAX_FILTER_DEPTH.
    expect(within(group).queryByRole('button', { name: 'Add group' })).toBeNull();

    // First condition in nested group: price gte 20
    const subRow1 = within(group).getAllByRole('listitem')[0] as HTMLElement;
    await pickSelectOption(u, subRow1, /^Field/, 'Price');
    await pickSelectOption(u, subRow1, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS.gte);
    await u.type(within(subRow1).getByRole('textbox', { name: 'Value' }), '20.00{Enter}');

    // Second condition in nested group: stock eq 0
    await u.click(within(group).getByRole('button', { name: 'Add condition' }));
    const subRow2 = within(group).getAllByRole('listitem')[1] as HTMLElement;
    await pickSelectOption(u, subRow2, /^Field/, 'Stock');
    await u.type(within(subRow2).getByRole('textbox', { name: 'Value' }), '0{Enter}');

    await waitFor(() =>
      expect(onChange.mock.lastCall?.[0]).toEqual({
        operator: 'and',
        value: [
          { field: 'active', operator: 'eq', value: true },
          {
            operator: 'or',
            value: [
              { field: 'price', operator: 'gte', value: '20' },
              { field: 'stock', operator: 'eq', value: 0 },
            ],
          },
        ],
      }),
    );
    assertValidProtocol(onChange.mock.lastCall?.[0] as ConditionalFilter);

    // Trigger badge displays count of active leaf conditions (3).
    expect(screen.getByRole('button', { name: /^Filters/ }).textContent).toContain('3');

    // Reset clears everything.
    await u.click(within(dialog).getByRole('button', { name: 'Clear conditions' }));
    expect(onChange.mock.lastCall?.[0]).toBeUndefined();
  });
});

describe('QueryBuilder protocol limits and validation (Gate F1 Gemini I4)', () => {
  it('shows inline validation error for invalid number and does not emit broken query', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();
    const dialog = await openBuilder(u);

    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getAllByRole('listitem')[0] as HTMLElement;
    await pickSelectOption(u, row, /^Field/, 'Stock');
    await u.type(within(row).getByRole('textbox', { name: 'Value' }), 'not-a-number{Enter}');

    expect(await within(row).findByRole('alert')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('caps list values at MAX_IN_VALUES with status feedback', async () => {
    const initial: ConditionalFilter = {
      operator: 'and',
      value: [
        {
          field: 'stock',
          operator: 'in',
          value: Array.from({ length: MAX_IN_VALUES }, (_, i) => i + 1),
        },
      ],
    };
    render(<Harness initialValue={initial} />);
    const u = user();
    const dialog = await openBuilder(u);

    expect(within(dialog).getByRole('status').textContent).toContain(
      `Maximum of ${MAX_IN_VALUES} values reached.`,
    );
    expect(
      (within(dialog).getByRole('textbox', { name: 'Add value' }) as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it('disables adding conditions once MAX_FILTERS combined nodes are reached', async () => {
    // 1 active quick filter + 1 root group + (MAX_FILTERS - 2) conditions = MAX_FILTERS total nodes.
    const initial: ConditionalFilter = {
      operator: 'and',
      value: Array.from({ length: MAX_FILTERS - 2 }, (_, i) => ({
        field: 'stock',
        operator: 'eq',
        value: i,
      })),
    };
    render(<Harness initialValue={initial} tableFilters={{ active: true }} />);
    const u = user();
    const dialog = await openBuilder(u);

    expect(
      (within(dialog).getByRole('button', { name: 'Add condition' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (within(dialog).getByRole('button', { name: 'Add group' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('refuses a change that would exceed MAX_FILTERS_PARAM_LENGTH and shows status notice', async () => {
    // Fill conditions close to MAX_FILTERS_PARAM_LENGTH.
    const longConditions: Filter[] = [];
    while (true) {
      const candidate = [
        ...longConditions,
        { field: 'title', operator: 'contains' as const, value: 'a'.repeat(MAX_STRING_LENGTH) },
      ];
      if (
        JSON.stringify([{ operator: 'and', value: candidate }]).length > MAX_FILTERS_PARAM_LENGTH
      ) {
        break;
      }
      longConditions.push({
        field: 'title',
        operator: 'contains',
        value: 'a'.repeat(MAX_STRING_LENGTH),
      });
    }
    const onChange = vi.fn();
    render(
      <Harness initialValue={{ operator: 'and', value: longConditions }} onChange={onChange} />,
    );
    const u = user();
    const dialog = await openBuilder(u);

    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const rows = within(dialog).getAllByRole('listitem');
    const lastRow = rows.at(-1) as HTMLElement;
    const input = within(lastRow).getByRole('textbox', { name: 'Value' });
    await u.click(input);
    await u.paste('b'.repeat(MAX_STRING_LENGTH));
    await u.keyboard('{Enter}');

    expect(onChange).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('status').textContent).toMatch(/Filter limit reached/i);
  });

  it('has no axe violations (including WCAG 2.5.3 label-content-name-mismatch)', async () => {
    const initial: ConditionalFilter = {
      operator: 'and',
      value: [
        { field: 'active', operator: 'eq', value: true },
        {
          operator: 'or',
          value: [
            { field: 'price', operator: 'gte', value: '20' },
            { field: 'stock', operator: 'between', value: [1, 10] },
          ],
        },
      ],
    };
    const { container } = render(<Harness initialValue={initial} />);
    const u = user();
    await openBuilder(u);

    const result = await axe.run(container, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag21a'] },
      rules: { 'label-content-name-mismatch': { enabled: true }, region: { enabled: false } },
    });
    expect(
      result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`),
    ).toEqual([]);
  });
});

describe('QueryBuilder accessibility and commit guards (WP2.8 review N2–N6)', () => {
  const twoConditions: ConditionalFilter = {
    operator: 'and',
    value: [
      { field: 'stock', operator: 'eq', value: 1 },
      { field: 'stock', operator: 'eq', value: 2 },
    ],
  };

  it('names each condition as a group with fixed control names (N2)', async () => {
    render(<Harness initialValue={twoConditions} />);
    const dialog = await openBuilder(user());
    const second = within(dialog).getByRole('group', { name: 'Condition 2' });
    expect(within(second).getByRole('combobox', { name: 'Field' })).toBeTruthy();
    expect(within(second).getByRole('combobox', { name: 'Operator' })).toBeTruthy();
    expect(within(second).getByRole('textbox', { name: 'Value' })).toBeTruthy();
    expect(within(second).getByRole('button', { name: 'Remove condition 2' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Remove condition 1' })).toBeTruthy();
  });

  it('links the row error to its input (N3)', async () => {
    render(<Harness />);
    const u = user();
    const dialog = await openBuilder(u);
    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getByRole('group', { name: 'Condition 1' });
    await pickSelectOption(u, row, /^Field/, 'Stock');
    const input = within(row).getByRole('textbox', { name: 'Value' });
    await u.type(input, 'x{Enter}');
    const alert = await within(dialog).findByRole('alert');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(alert.id).not.toBe('');
  });

  it('moves focus to the new row, and never to body after removing one (N3)', async () => {
    render(<Harness initialValue={twoConditions} />);
    const u = user();
    const dialog = await openBuilder(u);

    await u.click(within(dialog).getByRole('button', { name: 'Remove condition 2' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: 'Remove condition 1' }),
      ),
    );

    await u.click(within(dialog).getByRole('button', { name: 'Remove condition 1' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: 'Add condition' }),
      ),
    );

    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getByRole('group', { name: 'Condition 1' });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(row).getByRole('combobox', { name: 'Field' })),
    );
  });

  it('picks a single relation value with radios for eq (N4)', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();
    const dialog = await openBuilder(u);
    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getByRole('group', { name: 'Condition 1' });
    await pickSelectOption(u, row, /^Field/, 'Customer id');
    await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS.eq);
    await u.click(within(row).getByRole('button', { name: /^Value/ }));
    const popup = await screen.findByRole('dialog', { name: 'Customer id' });
    expect(await within(popup).findByRole('radiogroup', { name: 'Customer id' })).toBeTruthy();
    expect(within(popup).queryByRole('checkbox')).toBeNull();
    await u.click(within(popup).getByRole('radio', { name: 'Grace Hopper' }));
    await waitFor(() =>
      expect(onChange.mock.lastCall?.[0]).toEqual({
        operator: 'and',
        value: [{ field: 'customerId', operator: 'eq', value: 2 }],
      }),
    );
  });

  it('refuses a change that only passes the limits once the quick filters count (N5a)', async () => {
    // A tree exactly at MAX_FILTERS_PARAM_LENGTH after the added condition; the active quick
    // filter pushes the combined `?filters=` over it.
    const added = { field: 'title', operator: 'eq' as const, value: 'b'.repeat(60) };
    const pad = (n: number): Filter => ({
      field: 'title',
      operator: 'contains',
      value: 'a'.repeat(n),
    });
    const lengthOf = (conditions: Filter[]) =>
      JSON.stringify([{ operator: 'and', value: [...conditions, added] }]).length;
    const conditions: Filter[] = [];
    for (;;) {
      const room = MAX_FILTERS_PARAM_LENGTH - lengthOf([...conditions, pad(0)]);
      if (room <= MAX_STRING_LENGTH) {
        conditions.push(pad(room));
        break;
      }
      const step = room - JSON.stringify(pad(0)).length - 1;
      conditions.push(pad(Math.min(MAX_STRING_LENGTH, step)));
    }
    expect(lengthOf(conditions)).toBe(MAX_FILTERS_PARAM_LENGTH);

    const onChange = vi.fn();
    render(
      <Harness
        initialValue={{ operator: 'and', value: conditions }}
        tableFilters={{ active: true }}
        onChange={onChange}
      />,
    );
    const u = user();
    const dialog = await openBuilder(u);
    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    const row = within(dialog).getByRole('group', { name: `Condition ${conditions.length + 1}` });
    await pickSelectOption(u, row, /^Operator/, QUERY_BUILDER_OPERATOR_LABELS.eq);
    await u.click(within(row).getByRole('textbox', { name: 'Value' }));
    await u.paste(added.value);
    await u.keyboard('{Enter}');

    expect(onChange).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('status').textContent).toMatch(/Filter limit reached/i);
  });
});
