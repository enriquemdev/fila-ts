// @vitest-environment jsdom
import { defineResource, parseExportQuery, parseListQuery } from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { Toaster } from 'sonner';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type FilaExportMode, FilaPanel, FilaView, MinimalLayout } from '../index.ts';
import { clientWhitelist } from './use-resource-table.ts';

/**
 * The "Export CSV" header button (WP2.10, docs/protocol.md §20.9) and the panel page cap (§20.10),
 * in a real `<FilaPanel>` against an MSW API (same harness as resource-table.test.tsx).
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
vi.mock('@refinedev/nextjs-router/app', async () => {
  const { useSyncExternalStore: useStore } = await import('react');
  const snapshot = () => window.location.pathname + window.location.search;
  return {
    default: {
      parse: () => {
        const href = useStore(locationStore.subscribe, snapshot, snapshot);
        return () => {
          const url = new URL(href, 'http://localhost');
          return { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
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
  softDeletes: true,
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    active: z.boolean(),
    deletedAt: z.iso.datetime().nullable(),
  }),
  input: z.object({ name: z.string() }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'boolean', field: 'active' },
    ],
    filters: [{ type: 'ternary', field: 'active' }],
    search: ['name'],
    perPageOptions: [10, 25],
    defaultPerPage: 10,
  },
  form: { fields: [] },
});
const resources = [products];
const whitelist = clientWhitelist(products);

let exportAbility: boolean | undefined = true;
let exportFailure: { status: number; body: unknown; headers?: Record<string, string> } | undefined;
let listRequests: URL[] = [];
let exportRequests: { method: string; url: URL; headers: Headers }[] = [];

const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: { id: 1 },
      resources: {
        products: {
          viewAny: true,
          create: true,
          deleteAny: true,
          restoreAny: true,
          forceDeleteAny: true,
          actions: {},
          fields: {},
          ...(exportAbility === undefined ? {} : { export: exportAbility }),
        },
      },
    }),
  ),
  http.get(`${API}/products`, ({ request }) => {
    const url = new URL(request.url);
    listRequests.push(url);
    const parsed = parseListQuery(url.searchParams, whitelist);
    if (!parsed.ok) return HttpResponse.json(parsed.error, { status: 400 });
    return HttpResponse.json({
      data: [{ id: 1, name: 'Mug', active: true, deletedAt: null }],
      total: 1,
    });
  }),
  ...(['head', 'get'] as const).map((method) =>
    http[method](`${API}/products/export/csv`, ({ request }) => {
      const url = new URL(request.url);
      exportRequests.push({ method: request.method, url, headers: request.headers });
      const parsed = parseExportQuery(url.searchParams, whitelist);
      if (!parsed.ok) return HttpResponse.json(parsed.error, { status: 400 });
      if (exportFailure) {
        return request.method === 'HEAD'
          ? new HttpResponse(null, {
              status: exportFailure.status,
              headers: exportFailure.headers ?? {},
            })
          : HttpResponse.json(exportFailure.body as never, {
              status: exportFailure.status,
              headers: exportFailure.headers ?? {},
            });
      }
      return new HttpResponse(request.method === 'HEAD' ? null : '\uFEFFName\r\nMug\r\n', {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="products-2026-12-07T10-00-00Z.csv"; filename*=UTF-8''products-2026-12-07T10-00-00Z.csv`,
          'x-fila-export-rows': '1',
        },
      });
    }),
  ),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
let clicked: HTMLAnchorElement[] = [];
beforeEach(() => {
  exportAbility = true;
  exportFailure = undefined;
  listRequests = [];
  exportRequests = [];
  clicked = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this);
  });
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/csv');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});

function renderList(
  query = '',
  options: { exportMode?: FilaExportMode; maxPerPage?: number; headers?: HeadersInit } = {},
) {
  window.history.replaceState(null, '', `/admin/products${query}`);
  const { maxPerPage, ...dataProviderOptions } = options;
  return render(
    <ThemeProvider attribute="class">
      <Toaster />
      <FilaPanel
        resources={resources}
        apiUrl={API}
        layout={MinimalLayout}
        dataProviderOptions={dataProviderOptions}
        {...(maxPerPage !== undefined ? { maxPerPage } : {})}
      >
        <FilaView slug={['products']} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const exportButton = () => screen.findByRole('button', { name: 'Export CSV' });

describe('Export CSV button', () => {
  it('exports the table state (sort, search, filters, trashed) by navigating after a HEAD preflight', async () => {
    const filters = JSON.stringify([{ field: 'active', operator: 'eq', value: true }]);
    renderList(
      `?sort=-name&search=mug&trashed=with&perPage=25&page=1&filters=${encodeURIComponent(filters)}`,
    );
    await screen.findByRole('table', { name: 'Products' });
    await user().click(await exportButton());
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(exportRequests.map((request) => request.method)).toEqual(['HEAD']);
    const href = new URL(clicked[0]?.href ?? '');
    expect(`${href.origin}${href.pathname}`).toBe(`${API}/products/export/csv`);
    expect(Object.fromEntries(href.searchParams)).toEqual({
      sort: '-name',
      search: 'mug',
      filters,
      trashed: 'with',
    });
    // Same tab, no `download` (the server's attachment decides), never window.open.
    expect(clicked[0]?.target).toBe('');
    expect(clicked[0]?.download).toBe('');
    expect(await screen.findByText('Export started')).toBeTruthy();
    expect(screen.getByText('1 row · products-2026-12-07T10-00-00Z.csv')).toBeTruthy();
  });

  it('fetch mode downloads a Blob with the provider headers and saves it under the server file name', async () => {
    renderList('?search=mug', { headers: { authorization: 'Bearer t' } });
    await screen.findByRole('table', { name: 'Products' });
    await user().click(await exportButton());
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(exportRequests).toHaveLength(1);
    expect(exportRequests[0]?.method).toBe('GET');
    expect(exportRequests[0]?.headers.get('authorization')).toBe('Bearer t');
    expect(exportRequests[0]?.url.search).toBe('?search=mug');
    expect(clicked[0]?.href).toBe('blob:http://localhost/csv');
    expect(clicked[0]?.download).toBe('products-2026-12-07T10-00-00Z.csv');
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0]?.[0] as Blob;
    // The bytes as sent, BOM included (`Blob.text()` would drop it while decoding).
    expect([...new Uint8Array(await blob.arrayBuffer())].slice(0, 3)).toEqual([0xef, 0xbb, 0xbf]);
    expect(await blob.text()).toBe('Name\r\nMug\r\n');
  });

  it('shows the server message of a refused export (422 export_too_large) and downloads nothing', async () => {
    exportFailure = {
      status: 422,
      body: {
        statusCode: 422,
        code: 'export_too_large',
        message:
          'This export has 20000 rows; the limit is 10000. Narrow it down with filters or search.',
      },
      headers: { 'x-fila-export-rows': '20000', 'x-fila-export-limit': '10000' },
    };
    for (const exportMode of ['navigate', 'fetch'] as const) {
      const view = renderList('', { exportMode });
      await screen.findByRole('table', { name: 'Products' });
      await user().click(await exportButton());
      expect(await screen.findByText('Export failed')).toBeTruthy();
      expect(
        screen.getByText(
          'This export has 20000 rows; the limit is 10000. Narrow it down with filters or search.',
        ),
      ).toBeTruthy();
      expect(clicked).toHaveLength(0);
      view.unmount();
    }
    // navigate: the HEAD alone (its headers carry the counts; review WP2.10 M3); fetch: one GET.
    expect(exportRequests.map((request) => request.method)).toEqual(['HEAD', 'GET']);
  });

  it('navigate: a failed HEAD is the error, without a second request (review WP2.10 M3)', async () => {
    const cases: [number, string][] = [
      [400, 'The table’s search, sort or filters cannot be exported'],
      [401, 'You are not signed in'],
      [403, 'You are not allowed to export products.'],
      [404, 'This resource has no CSV export'],
      [422, 'This export is too large. Narrow it down with filters or search.'],
      [500, 'The server could not complete the request'],
    ];
    for (const [status, message] of cases) {
      exportFailure = { status, body: { statusCode: status, message: 'unused' } };
      exportRequests = [];
      const view = renderList();
      await screen.findByRole('table', { name: 'Products' });
      await user().click(await exportButton());
      expect(await screen.findByText(message)).toBeTruthy();
      expect(exportRequests.map((request) => request.method)).toEqual(['HEAD']);
      expect(clicked).toHaveLength(0);
      view.unmount();
    }
  });

  it('navigate: a server without HEAD (405) goes straight to the download', async () => {
    server.use(
      http.head(`${API}/products/export/csv`, () => new HttpResponse(null, { status: 405 })),
    );
    renderList();
    await screen.findByRole('table', { name: 'Products' });
    await user().click(await exportButton());
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(new URL(clicked[0]?.href ?? '').pathname).toBe('/api/admin/products/export/csv');
    expect(await screen.findByText('Export started')).toBeTruthy();
  });

  it('is pending while the export starts', async () => {
    let release: () => void = () => undefined;
    server.use(
      http.head(`${API}/products/export/csv`, async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return new HttpResponse(null, { status: 200 });
      }),
    );
    renderList();
    await screen.findByRole('table', { name: 'Products' });
    await user().click(await exportButton());
    const pending = await screen.findByRole('button', { name: 'Exporting…' });
    expect(
      pending.hasAttribute('disabled') || pending.getAttribute('aria-disabled') === 'true',
    ).toBe(true);
    release();
    await exportButton();
    expect(clicked).toHaveLength(1);
  });

  it.each([
    ['false', false],
    ['absent (the resource has no export)', undefined],
  ])('is hidden when _me export is %s', async (_label, ability) => {
    exportAbility = ability;
    renderList();
    const grid = await screen.findByRole('table', { name: 'Products' });
    await within(grid).findByText('Mug');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull();
  });
});

describe('panel page cap (FilaPanel maxPerPage)', () => {
  it('clamps the URL perPage to the panel cap', async () => {
    renderList('?perPage=500', { maxPerPage: 25 });
    await screen.findByRole('table', { name: 'Products' });
    await waitFor(() => expect(listRequests).toHaveLength(1));
    expect(listRequests[0]?.searchParams.get('perPage')).toBe('25');
  });

  it('a page-size option above the panel cap is a definition error', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderList('', { maxPerPage: 20 })).toThrow(/perPageOptions/);
    spy.mockRestore();
  });
});
