// @vitest-environment jsdom
import { defineResource, MAX_FILTERS_PARAM_LENGTH, parseListQuery } from '@fila-ts/core';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, FilaView, MinimalLayout } from '../index.ts';
import { clientWhitelist } from './use-resource-table.ts';

/**
 * ResourceTable mounted in a real `<FilaPanel>` (Refine, React Query, the fila-ts data provider)
 * against an MSW API. Refine's Next router needs Next's app router, so a router over jsdom's
 * `location` stands in: `parse` follows `history.replaceState`/`pushState` like Next's does.
 */
const locationStore = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify() {
      for (const listener of listeners) listener();
    },
  };
});
/** Counts the mounted `useDelete` instances (review WP1.5 I7). */
const deleteInstances = vi.hoisted(() => new Set<symbol>());
vi.mock('@refinedev/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@refinedev/core')>();
  const { useRef } = await import('react');
  const useDelete = ((...args: Parameters<typeof actual.useDelete>) => {
    const id = useRef(Symbol('useDelete'));
    deleteInstances.add(id.current);
    return actual.useDelete(...args);
  }) as typeof actual.useDelete;
  return { ...actual, useDelete };
});
vi.mock('@refinedev/nextjs-router/app', async () => {
  const { useSyncExternalStore: useStore } = await import('react');
  const snapshot = () => window.location.pathname + window.location.search;
  return {
    default: {
      parse: () => {
        const href = useStore(locationStore.subscribe, snapshot, snapshot);
        return () => {
          const url = new URL(href, 'http://localhost');
          return {
            pathname: url.pathname,
            params: Object.fromEntries(url.searchParams),
          };
        };
      },
      go: () => () => undefined,
      back: () => () => undefined,
      Link: ({
        to,
        ref,
        ...props
      }: { to: string; ref?: Ref<HTMLAnchorElement> } & ComponentProps<'a'>) => (
        <a href={to} ref={ref} {...props} />
      ),
    },
  };
});

const API = 'http://msw.fila.test/api/admin';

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
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'number', field: 'stock', sortable: true },
      { type: 'boolean', field: 'active' },
    ],
    filters: [{ type: 'ternary', field: 'active', trueLabel: 'Active', falseLabel: 'Inactive' }],
    queryBuilder: ['stock'],
    search: ['name'],
    defaultSort: [{ field: 'name', order: 'asc' }],
    perPageOptions: [2, 10],
    defaultPerPage: 2,
  },
  form: { fields: [] },
});
const resources = [products];
const whitelist = clientWhitelist(products);

const ALL = Array.from({ length: 5 }, (_, i) => ({
  id: i + 1,
  name: `Product ${i + 1}`,
  stock: i * 10,
  active: i % 2 === 0,
}));

let listRequests: URL[] = [];
let failList: { status: number; body: unknown } | undefined;
let bulkBodies: unknown[] = [];
let deletedIds: string[] = [];

const server = setupServer(
  http.get(`${API}/products`, ({ request }) => {
    const url = new URL(request.url);
    listRequests.push(url);
    if (failList) return HttpResponse.json(failList.body as never, { status: failList.status });
    const parsed = parseListQuery(url.searchParams, whitelist);
    if (!parsed.ok) return HttpResponse.json(parsed.error, { status: 400 });
    const { page, perPage } = parsed.value;
    let rows = ALL;
    if (parsed.value.search) rows = rows.filter((r) => r.name.includes(parsed.value.search ?? ''));
    return HttpResponse.json({
      data: rows.slice((page - 1) * perPage, page * perPage),
      total: rows.length,
    });
  }),
  http.delete(`${API}/products/:id`, ({ params }) => {
    deletedIds.push(String(params.id));
    return HttpResponse.json({ data: { id: Number(params.id) } });
  }),
  http.post(`${API}/products/bulk/delete`, async ({ request }) => {
    bulkBodies.push(await request.json());
    return HttpResponse.json({ count: 1 });
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
beforeEach(() => {
  listRequests = [];
  bulkBodies = [];
  deletedIds = [];
  deleteInstances.clear();
  failList = undefined;
});
afterEach(() => server.resetHandlers());

function renderTable(query = '') {
  window.history.replaceState(null, '', `/admin/products${query}`);
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel resources={resources} apiUrl={API} layout={MinimalLayout}>
        <FilaView slug={['products']} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

/** Next integrates `history.replaceState` with its router; here the stand-in router is told. */
const replaceState = window.history.replaceState.bind(window.history);
beforeAll(() => {
  window.history.replaceState = (...args: Parameters<History['replaceState']>) => {
    replaceState(...args);
    locationStore.notify();
  };
});
afterAll(() => {
  window.history.replaceState = replaceState;
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const table = () => screen.findByRole('table', { name: 'Products' });

describe('ResourceTable mounted in FilaPanel', () => {
  it('reads its state from the URL, canonicalizes it and sends one request', async () => {
    renderTable(
      `?page=2&perPage=500&sort=-stock,-nope&search=Product&filters=${encodeURIComponent(
        JSON.stringify([
          { field: 'active', operator: 'eq', value: true },
          { field: 'secret', operator: 'eq', value: 1 },
        ]),
      )}`,
    );
    await table();
    await waitFor(() => expect(listRequests).toHaveLength(1));
    const sent = listRequests[0]?.searchParams;
    expect(sent?.get('page')).toBe('2');
    expect(sent?.get('perPage')).toBe('100'); // review WP1.3 I2
    expect(sent?.get('sort')).toBe('-stock');
    expect(sent?.get('search')).toBe('Product');
    expect(JSON.parse(sent?.get('filters') ?? '[]')).toEqual([
      { field: 'active', operator: 'eq', value: true },
    ]);
    // The URL now holds only what the table shows.
    const url = new URL(window.location.href);
    expect(url.searchParams.get('perPage')).toBe('100');
    expect(url.searchParams.get('sort')).toBe('-stock');
    expect(url.searchParams.get('filters')).toBe(
      JSON.stringify([{ field: 'active', operator: 'eq', value: true }]),
    );
  });

  it('drops ?filters= longer than MAX_FILTERS_PARAM_LENGTH instead of emitting a 400 GET (Gate F1 Gemini I4)', async () => {
    const oversized = JSON.stringify(
      Array.from({ length: 400 }, () => ({ field: 'active', operator: 'eq', value: true })),
    );
    expect(oversized.length).toBeGreaterThan(MAX_FILTERS_PARAM_LENGTH);

    renderTable(`?filters=${encodeURIComponent(oversized)}`);
    const grid = await table();
    await within(grid).findByRole('link', { name: 'Product 1' });
    await waitFor(() => expect(listRequests).toHaveLength(1));
    expect(listRequests[0]?.searchParams.has('filters')).toBe(false);
    expect(window.location.search).toBe('');
  });

  it('writes changes to the URL with one request per change, and follows navigation', async () => {
    renderTable();
    const grid = await table();
    await within(grid).findByRole('link', { name: 'Product 1' });
    expect(window.location.search).toBe('');

    await user().click(screen.getByRole('button', { name: 'Next page' }));
    await within(grid).findByRole('link', { name: 'Product 3' });
    expect(window.location.search).toBe('?page=2');

    await user().click(within(grid).getByRole('button', { name: 'Stock' }));
    await waitFor(() => expect(window.location.search).toBe('?sort=stock'));
    await waitFor(() => expect(listRequests).toHaveLength(3));
    // The URL catching up with the state does not refetch (table params kept out of `meta`).
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(listRequests).toHaveLength(3);

    // Navigation to the bare list (sidebar link) resets the table to its defaults.
    act(() => window.history.replaceState(null, '', '/admin/products'));
    await waitFor(() => expect(listRequests.at(-1)?.search).toBe('?page=1&perPage=2'));
    expect(
      within(grid).getByRole('columnheader', { name: 'Stock' }).getAttribute('aria-sort'),
    ).toBe('none');
  });

  it('goes back to page 1 when the query builder changes (review WP2.8 N5d)', async () => {
    renderTable('?page=2');
    const grid = await table();
    await within(grid).findByRole('link', { name: 'Product 3' });
    const u = user();
    await u.click(screen.getByRole('button', { name: /^Filters/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Advanced filters' });
    await u.click(within(dialog).getByRole('button', { name: 'Add condition' }));
    await u.type(within(dialog).getByRole('textbox', { name: 'Value' }), '10{Enter}');
    await waitFor(() => {
      const url = new URL(window.location.href);
      expect(url.searchParams.get('filters')).not.toBeNull();
      expect(url.searchParams.get('page')).toBeNull();
    });
  });

  it('ignores the query of another page and canonicalizes a dirty URL it navigates to (review WP1.5 I6)', async () => {
    renderTable();
    const grid = await table();
    await within(grid).findByRole('link', { name: 'Product 1' });
    await waitFor(() => expect(listRequests).toHaveLength(1));

    // Another page's parameters are not this table's state (no `Activity` hiding it here).
    act(() => window.history.replaceState(null, '', '/admin/customers?search=ada&page=2'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listRequests).toHaveLength(1);
    expect(window.location.search).toBe('?search=ada&page=2');

    // A dirty link to this list is applied and rewritten to what the table shows.
    act(() => window.history.replaceState(null, '', '/admin/products?perPage=500&sort=-nope'));
    await waitFor(() => expect(window.location.search).toBe('?perPage=100'));
    await waitFor(() => expect(listRequests.at(-1)?.searchParams.get('perPage')).toBe('100'));
    expect(listRequests.at(-1)?.searchParams.has('sort')).toBe(false);
  });

  it('resets the selection when the query changes, and bulk deletes the selection', async () => {
    renderTable();
    const grid = await table();
    await user().click(await within(grid).findByRole('checkbox', { name: 'Select Product 1' }));
    expect(screen.getByRole('region', { name: 'Bulk actions' }).textContent).toContain(
      '1 selected',
    );

    await user().click(screen.getByRole('button', { name: 'Next page' }));
    await within(grid).findByRole('link', { name: 'Product 3' });
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    await user().click(screen.getByRole('button', { name: 'Previous page' }));
    const first = await within(grid).findByRole('checkbox', { name: 'Select Product 1' });
    expect(first.getAttribute('aria-checked')).toBe('false');

    await user().click(
      within(grid).getByRole('checkbox', { name: 'Select all rows on this page' }),
    );
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    expect(bar.textContent).toContain('2 selected');
    await user().click(within(bar).getByRole('button', { name: 'Delete selected' }));
    await user().click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Delete 2 products',
      }),
    );
    await waitFor(() => expect(bulkBodies).toEqual([{ ids: [1, 2] }]));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull());
  });

  it('shares one delete dialog and one mutation hook between all rows (review WP1.5 I7)', async () => {
    renderTable('?perPage=10');
    const grid = await table();
    await within(grid).findByRole('link', { name: 'Product 5' });
    expect(within(grid).getAllByRole('button', { name: /^Delete Product/ })).toHaveLength(5);
    expect(deleteInstances.size).toBe(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await user().click(within(grid).getByRole('button', { name: 'Delete Product 3' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Delete Product 3?');
    await user().click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deletedIds).toEqual(['3']));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('shows an error state, not "no results", and retries', { timeout: 15_000 }, async () => {
    failList = { status: 500, body: { statusCode: 500, message: 'Internal server error' } };
    renderTable();
    const alert = await screen.findByRole('alert', {}, { timeout: 8000 });
    expect(alert.textContent).toContain('Could not load products');
    expect(alert.textContent).toContain('Internal server error');
    expect(screen.queryByText(/No products/)).toBeNull();
    // 5xx are retried twice by the panel's QueryClient before the error shows.
    expect(listRequests).toHaveLength(3);

    failList = undefined;
    await user().click(within(alert).getByRole('button', { name: 'Try again' }));
    await table();
  });

  it('a 4xx is not retried and is not shown as empty', async () => {
    failList = {
      status: 400,
      body: { statusCode: 400, message: 'Invalid query: bad', code: 'invalid_query' },
    };
    renderTable();
    expect((await screen.findByRole('alert')).textContent).toContain('Invalid query: bad');
    expect(listRequests).toHaveLength(1);
  });

  it('distinguishes "nothing yet" from "nothing matches"', async () => {
    renderTable('?search=zzz');
    expect(await screen.findByText('No products found')).toBeTruthy();
    await user().click(screen.getByRole('button', { name: 'Reset filters' }));
    await table();
    expect(window.location.search).toBe('');
  });

  it('has no axe violations', async () => {
    const { container } = renderTable();
    const grid = await table();
    await within(grid).findByRole('link', { name: 'Product 1' });
    const result = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`),
    ).toEqual([]);
  });

  describe('narrow layouts (WP2.11)', () => {
    const OriginalResizeObserver = window.ResizeObserver;
    const originalMatchMedia = window.matchMedia;
    afterEach(() => {
      window.ResizeObserver = OriginalResizeObserver;
      window.matchMedia = originalMatchMedia;
    });

    it('collapses several row actions into one menu when the table is narrow', async () => {
      // Every observed element reports 600px (< ROW_ACTIONS_INLINE_MIN_WIDTH).
      window.ResizeObserver = class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          this.callback(
            [{ target, contentRect: { width: 600 } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        }
        unobserve() {}
        disconnect() {}
      };
      renderTable('?perPage=10');
      const grid = await table();
      const trigger = await within(grid).findByRole('button', { name: 'Actions for Product 3' });
      expect(within(grid).queryByRole('button', { name: 'Delete Product 3' })).toBeNull();
      expect(within(grid).queryByRole('link', { name: 'Edit Product 3' })).toBeNull();

      await user().click(trigger);
      const menu = await screen.findByRole('menu');
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((item) => item.textContent),
      ).toEqual(['Edit', 'Delete']);
      expect(within(menu).getByRole('menuitem', { name: 'Edit' }).getAttribute('href')).toBe(
        '/admin/products/3/edit',
      );
      await user().click(within(menu).getByRole('menuitem', { name: 'Delete' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('Delete Product 3?');
      // The popups render inside the panel's scope (portal container), not in <body> directly.
      expect(dialog.closest('[data-fila-scope]')).not.toBeNull();
    });

    it('opens the filters in a sheet on phones', async () => {
      window.matchMedia = ((query: string) => ({
        ...originalMatchMedia(query),
        matches: query === '(max-width: 767px)',
      })) as typeof window.matchMedia;
      renderTable();
      await table();
      const search = screen.getByLabelText('Search and filter products');
      expect(within(search).queryByRole('combobox', { name: /Active/ })).toBeNull();
      await user().click(within(search).getByRole('button', { name: 'Filters' }));
      const sheet = await screen.findByRole('dialog', { name: 'Filter products' });
      expect(within(sheet).getByText('Active')).toBeDefined();
    });
  });
});
