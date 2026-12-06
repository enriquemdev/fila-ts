// @vitest-environment jsdom
import { type ConditionalFilter, defineResource, MAX_FILTERS } from '@fila-ts/core';
import { Refine } from '@refinedev/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ThemeProvider } from 'next-themes';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { TableFilterValues } from './filters.ts';
import { TableToolbar } from './table-toolbar.tsx';
import { clientWhitelist } from './use-resource-table.ts';

/** The query builder mounted in the table toolbar (WP2.8). */
const products = defineResource('products', {
  model: 'Product',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    stock: z.number().int(),
    active: z.boolean(),
  }),
  input: z.object({ name: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name' }],
    filters: [{ type: 'ternary', field: 'active', trueLabel: 'Active', falseLabel: 'Inactive' }],
    queryBuilder: ['stock', 'active'],
  },
  form: { fields: [] },
});

function Harness({
  resource = products,
  initialTree,
  initialFilters = {},
  onTree = () => {},
  onFilters = () => {},
  onReset = () => {},
}: {
  resource?: typeof products;
  initialTree?: ConditionalFilter;
  initialFilters?: TableFilterValues;
  onTree?: (tree: ConditionalFilter | undefined) => void;
  onFilters?: (filters: TableFilterValues) => void;
  onReset?: () => void;
}) {
  const [tree, setTree] = useState(initialTree);
  const [filters, setFilters] = useState(initialFilters);
  return (
    <ThemeProvider attribute="class">
      <Refine
        dataProvider={{ default: { custom: async () => ({ data: {} }) } as never }}
        options={{ disableTelemetry: true }}
      >
        <TableToolbar
          resource={resource}
          whitelist={clientWhitelist(resource)}
          search=""
          onSearchChange={() => {}}
          filters={filters}
          onFilterChange={(key, value) => {
            const next = { ...filters };
            if (value === undefined) delete next[key];
            else next[key] = value;
            onFilters(next);
            setFilters(next);
          }}
          queryBuilder={tree}
          onQueryBuilderChange={(next) => {
            onTree(next);
            setTree(next);
          }}
          onReset={() => {
            onReset();
            setTree(undefined);
            setFilters({});
          }}
        />
      </Refine>
    </ThemeProvider>
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

describe('TableToolbar with table.queryBuilder', () => {
  it('shows the builder, emits its tree and resets it with the toolbar', async () => {
    const onTree = vi.fn();
    const onReset = vi.fn();
    render(<Harness onTree={onTree} onReset={onReset} />);
    const u = user();

    await u.click(screen.getByRole('button', { name: /^Filters/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Advanced filters' });
    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    await u.type(within(dialog).getByRole('textbox', { name: 'Value' }), '3{Enter}');
    await waitFor(() =>
      expect(onTree).toHaveBeenLastCalledWith({
        operator: 'and',
        value: [{ field: 'stock', operator: 'eq', value: 3 }],
      }),
    );
    const trigger = screen.getByRole('button', { name: /^Filters\s*1\s*active/ });
    await u.click(trigger);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await u.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /^Filters$/ })).toBeTruthy();
  });

  it('is hidden without onQueryBuilderChange or table.queryBuilder', () => {
    const plain = defineResource('plain', {
      model: 'Plain',
      recordTitle: 'name',
      schema: z.object({ id: z.number().int(), name: z.string(), active: z.boolean() }),
      input: z.object({ name: z.string() }),
      table: {
        columns: [{ type: 'text', field: 'name' }],
        filters: [{ type: 'ternary', field: 'active' }],
      },
      form: { fields: [] },
    });
    render(<Harness resource={plain as never} />);
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
  });

  it('refuses a quick filter that would push quick filters + tree past MAX_FILTERS', async () => {
    const full: ConditionalFilter = {
      operator: 'or',
      value: Array.from({ length: MAX_FILTERS - 1 }, (_, i) => ({
        field: 'stock',
        operator: 'eq' as const,
        value: i,
      })),
    };
    const onFilters = vi.fn();
    render(<Harness initialTree={full} onFilters={onFilters} />);
    const u = user();

    await u.click(screen.getByRole('combobox', { name: /^Active/ }));
    await u.click(await screen.findByRole('option', { name: 'Active' }));
    expect(onFilters).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/Filter limit reached/);
  });
});
