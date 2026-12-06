// @vitest-environment jsdom
import {
  type AnyResource,
  belongsTo,
  defineResource,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_IN_VALUES,
  MAX_SEARCH_TERMS,
  MAX_STRING_LENGTH,
} from '@fila-ts/core';
import { Refine } from '@refinedev/core';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { ThemeProvider } from 'next-themes';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { TableFilterValues } from './filters.ts';
import { TableToolbar } from './table-toolbar.tsx';
import { clientWhitelist } from './use-resource-table.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name'] },
  form: { fields: [] },
});

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    customerId: z.number().int(),
    createdAt: z.iso.date(),
  }),
  input: z.object({ reference: z.string() }),
  relations: { customer: belongsTo(() => customers, { foreignKey: 'customerId' }) },
  table: {
    columns: [{ type: 'text', field: 'reference' }],
    filters: [
      { type: 'select', field: 'customerId', relation: 'customer', multiple: true },
      { type: 'dateRange', field: 'createdAt' },
      { type: 'text', field: 'reference', operator: 'startswith' },
    ],
    search: ['reference'],
  },
  form: { fields: [] },
});

type Custom = (params: { query?: URLSearchParams }) => Promise<{ data: unknown }>;

function Harness({
  resource = orders,
  initialSearch = '',
  initialFilters = {},
  onSearch = () => {},
  onFilters = () => {},
  locale,
  custom = async () => ({ data: { data: [] } }),
}: {
  resource?: AnyResource;
  initialSearch?: string;
  initialFilters?: TableFilterValues;
  onSearch?: (search: string) => void;
  onFilters?: (filters: TableFilterValues) => void;
  locale?: string;
  custom?: Custom;
}) {
  const [search, setSearch] = useState(initialSearch);
  const [filters, setFilters] = useState(initialFilters);
  return (
    <ThemeProvider attribute="class">
      <Refine dataProvider={{ default: { custom } as never }} options={{ disableTelemetry: true }}>
        <TableToolbar
          resource={resource}
          whitelist={clientWhitelist(resource)}
          search={search}
          onSearchChange={(next) => {
            onSearch(next);
            setSearch(next);
          }}
          filters={filters}
          onFilterChange={(key, value) => {
            const next = { ...filters };
            if (value === undefined || value === '') delete next[key];
            else next[key] = value;
            onFilters(next);
            setFilters(next);
          }}
          onReset={() => {
            setSearch('');
            setFilters({});
          }}
          {...(locale ? { locale } : {})}
        />
      </Refine>
    </ThemeProvider>
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('RelationFilter (review WP1.5 I1)', () => {
  it('does not loop when the labels of the ids and of the search disagree', async () => {
    const custom = vi.fn<Custom>(async ({ query }) => ({
      data: {
        data: [{ value: 1, label: query?.has('ids') ? 'Alice Old' : 'Alice New' }],
      },
    }));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<Harness initialFilters={{ customerId: [1] }} custom={custom} />);
    await user().click(await screen.findByRole('button', { name: /Customer/ }));
    await screen.findByRole('checkbox', { checked: true });
    await sleep(100);
    expect(errors.mock.calls.flat().join('\n')).not.toMatch(/Too many re-renders/);
    errors.mockRestore();
    // One request for the label of the selected id, one for the options.
    expect(custom.mock.calls.filter(([params]) => params.query?.has('ids'))).toHaveLength(1);
  });

  it('asks once for an id the API does not return', async () => {
    const custom = vi.fn<Custom>(async ({ query }) => ({
      data: {
        data: query?.has('ids') ? [{ value: 1, label: 'Alice' }] : [{ value: 1, label: 'Alice' }],
      },
    }));
    render(<Harness initialFilters={{ customerId: [1, 999999] }} custom={custom} />);
    await waitFor(() => expect(custom).toHaveBeenCalled());
    await sleep(150);
    const asks = custom.mock.calls
      .map(([params]) => params.query?.getAll('ids'))
      .filter((ids) => ids !== undefined);
    expect(asks).toEqual([['1', '999999']]);
  });
});

describe('search box and text filter bounds (review WP1.5 I2)', () => {
  it('commits at most MAX_STRING_LENGTH code points, without NUL', async () => {
    const onSearch = vi.fn();
    const onFilters = vi.fn();
    render(<Harness onSearch={onSearch} onFilters={onFilters} />);
    const u = user();
    const box = screen.getByRole('searchbox', { name: 'Search orders' });
    await u.click(box);
    await u.paste(`${'😀'.repeat(MAX_STRING_LENGTH + 45)}\u0000`);
    await u.keyboard('{Enter}');
    expect(Array.from(onSearch.mock.lastCall?.[0] as string)).toHaveLength(MAX_STRING_LENGTH);
    expect(Array.from((box as HTMLInputElement).value)).toHaveLength(MAX_STRING_LENGTH);

    const reference = screen.getByRole('textbox', { name: 'Reference' });
    await u.click(reference);
    await u.paste(`${'A'.repeat(MAX_STRING_LENGTH + 5)}\u0000`);
    await u.keyboard('{Enter}');
    const sent = onFilters.mock.lastCall?.[0].reference as string;
    expect(sent).toBe('A'.repeat(MAX_STRING_LENGTH));
  });

  it('commits at most MAX_SEARCH_TERMS terms, and the box shows what was committed', async () => {
    const onSearch = vi.fn();
    render(<Harness onSearch={onSearch} />);
    const u = user();
    const box = screen.getByRole('searchbox', { name: 'Search orders' });
    await u.click(box);
    await u.paste('w1 w2 w3 w4 w5 w6 w7 w8 w9 w10');
    await u.keyboard('{Enter}');
    expect(MAX_SEARCH_TERMS).toBe(8);
    expect(onSearch.mock.lastCall?.[0]).toBe('w1 w2 w3 w4 w5 w6 w7 w8');
    expect((box as HTMLInputElement).value).toBe('w1 w2 w3 w4 w5 w6 w7 w8');
  });
});

describe('debounced inputs (review WP1.5 I4)', () => {
  it('Reset cancels what was typed and not yet committed', async () => {
    const onSearch = vi.fn();
    render(<Harness initialFilters={{ reference: 'ORD' }} onSearch={onSearch} />);
    const u = user();
    const box = screen.getByRole('searchbox', { name: 'Search orders' });
    await u.type(box, 'ghost');
    await u.click(screen.getByRole('button', { name: 'Reset' }));
    await sleep(500);
    expect(onSearch).not.toHaveBeenCalled();
    expect((box as HTMLInputElement).value).toBe('');
  });

  it('a text filter keeps its spaces: "ORD " can be edited back to "ORD" and extended', async () => {
    const onFilters = vi.fn();
    render(<Harness initialFilters={{ reference: 'ORD ' }} onFilters={onFilters} />);
    const u = user();
    const input = screen.getByRole('textbox', { name: 'Reference' });
    await u.click(input);
    await u.keyboard('{End}{Backspace}');
    await waitFor(() => expect(onFilters.mock.lastCall?.[0].reference).toBe('ORD'));
    await u.keyboard(' ');
    await waitFor(() => expect(onFilters.mock.lastCall?.[0].reference).toBe('ORD '));
  });
});

describe('date range filter (review WP1.5 I8)', () => {
  const range = { createdAt: { from: '2026-12-01', to: '2026-12-04' } };

  it('its accessible name contains the visible text (WCAG 2.5.3)', async () => {
    const { container } = render(<Harness initialFilters={range} />);
    const button = await screen.findByRole('button', {
      name: 'Created at: Dec 1, 2026 – Dec 4, 2026',
    });
    expect(button.textContent).toBe('Dec 1, 2026 – Dec 4, 2026');
    const result = await axe.run(container, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag21a'] },
      // Experimental in axe's defaults, but a WCAG 2.1 A criterion (2.5.3 Label in Name).
      rules: { 'label-content-name-mismatch': { enabled: true }, region: { enabled: false } },
    });
    expect(
      result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`),
    ).toEqual([]);
  });

  it('formats the range in the table locale', async () => {
    render(<Harness initialFilters={range} locale="es-ES" />);
    const button = await screen.findByRole('button', { name: /Created at/ });
    expect(button.textContent).toBe(
      `${new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2026-12-01T00:00:00Z'))} – ${new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2026-12-04T00:00:00Z'))}`,
    );
    expect(button.textContent).not.toContain('Dec');
  });
});

describe('filter protocol limits in TableToolbar (Gate F1 Gemini I4)', () => {
  it('caps RelationFilter at MAX_IN_VALUES, shows feedback, and re-enables after unchecking', async () => {
    const selectedIds = Array.from({ length: MAX_IN_VALUES }, (_, i) => i + 1);
    const custom = vi.fn<Custom>(async ({ query }) => {
      if (query?.has('ids')) {
        return {
          data: {
            data: selectedIds.map((id) => ({ value: id, label: `Customer ${id}` })),
          },
        };
      }
      return {
        data: {
          data: [{ value: MAX_IN_VALUES + 1, label: 'Customer 101' }],
        },
      };
    });
    const onFilters = vi.fn();
    render(
      <Harness
        initialFilters={{ customerId: selectedIds }}
        onFilters={onFilters}
        custom={custom}
      />,
    );

    const u = user();
    await u.click(await screen.findByRole('button', { name: /Customer/ }));
    expect((await screen.findByRole('status')).textContent).toContain(
      `Maximum of ${MAX_IN_VALUES} selections reached.`,
    );

    const extra = await screen.findByRole('checkbox', { name: 'Customer 101' });
    expect(extra.getAttribute('aria-disabled')).toBe('true');
    await u.click(extra);
    expect(onFilters).not.toHaveBeenCalled();

    // Unchecking one existing selection drops below the cap and re-enables option 101.
    const first = screen.getByRole('checkbox', { name: 'Customer 1' });
    await u.click(first);
    expect(onFilters).toHaveBeenCalledTimes(1);
    expect(onFilters.mock.lastCall?.[0].customerId).toHaveLength(MAX_IN_VALUES - 1);
    expect(screen.queryByText(`Maximum of ${MAX_IN_VALUES} selections reached.`)).toBeNull();
    expect(extra.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('caps MultiSelectFilter at MAX_IN_VALUES with user feedback', async () => {
    const manyOptions = Array.from({ length: MAX_IN_VALUES + 2 }, (_, i) => ({
      value: `opt_${i + 1}`,
      label: `Option ${i + 1}`,
    }));
    const tagged = defineResource('tagged', {
      model: 'Tagged',
      schema: z.object({ id: z.number().int(), tag: z.string() }),
      input: z.object({ tag: z.string() }),
      table: {
        columns: [{ type: 'text', field: 'tag' }],
        filters: [{ type: 'select', field: 'tag', multiple: true, options: manyOptions }],
      },
      form: { fields: [] },
    });
    const selected = manyOptions.slice(0, MAX_IN_VALUES).map((o) => o.value);
    const onFilters = vi.fn();
    render(<Harness resource={tagged} initialFilters={{ tag: selected }} onFilters={onFilters} />);

    const u = user();
    await u.click(screen.getByRole('button', { name: /Tag/ }));
    expect(screen.getByRole('status').textContent).toContain(
      `Maximum of ${MAX_IN_VALUES} selections reached.`,
    );
    const extra = screen.getByRole('checkbox', { name: 'Option 101' });
    expect(extra.getAttribute('aria-disabled')).toBe('true');
    await u.click(extra);
    expect(onFilters).not.toHaveBeenCalled();
  });

  it('refuses a filter change that would exceed MAX_FILTERS_PARAM_LENGTH and shows a status notice', async () => {
    const fieldCount = 40;
    const shape = Object.fromEntries([
      ['id', z.number().int()],
      ...Array.from({ length: fieldCount }, (_, i) => [`f${i}`, z.string()]),
    ]);
    const wide = defineResource('wide', {
      model: 'Wide',
      schema: z.object(shape),
      input: z.object({ f0: z.string() }),
      table: {
        columns: [{ type: 'text', field: 'f0' }],
        filters: Array.from({ length: fieldCount }, (_, i) => ({
          type: 'text' as const,
          field: `f${i}`,
          label: `Field ${i}`,
        })),
      },
      form: { fields: [] },
    });

    // Fill as many 255-char filters as fit within MAX_FILTERS_PARAM_LENGTH.
    const initial: Record<string, string> = {};
    let nextIndex = 0;
    for (let i = 0; i < fieldCount; i++) {
      const candidate = { ...initial, [`f${i}`]: 'a'.repeat(MAX_STRING_LENGTH) };
      const json = JSON.stringify(
        Object.entries(candidate).map(([field, value]) => ({
          field,
          operator: 'contains',
          value,
        })),
      );
      if (json.length > MAX_FILTERS_PARAM_LENGTH) {
        nextIndex = i;
        break;
      }
      initial[`f${i}`] = 'a'.repeat(MAX_STRING_LENGTH);
    }
    expect(nextIndex).toBeGreaterThan(0);

    const onFilters = vi.fn();
    render(<Harness resource={wide} initialFilters={initial} onFilters={onFilters} />);

    const u = user();
    const extraInput = screen.getByRole('textbox', {
      name: `Field ${nextIndex}`,
    }) as HTMLInputElement;
    await u.click(extraInput);
    await u.paste('b'.repeat(MAX_STRING_LENGTH));
    await u.keyboard('{Enter}');

    expect(onFilters).not.toHaveBeenCalled();
    expect(extraInput.value).toBe('');
    expect(screen.getByRole('status').textContent).toMatch(/Filter limit reached/i);

    // Clearing one existing filter clears the notice.
    const firstInput = screen.getByRole('textbox', { name: 'Field 0' });
    await u.clear(firstInput);
    await u.keyboard('{Enter}');
    expect(onFilters).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Filter limit reached/i)).toBeNull();
  });
});
