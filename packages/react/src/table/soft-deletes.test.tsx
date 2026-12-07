// @vitest-environment jsdom
import { defineResource } from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, FilaView, MinimalLayout } from '../index.ts';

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

const API = 'http://api.test/admin';

const softCustomers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    deletedAt: z.iso.datetime().nullable(),
  }),
  input: z.object({ name: z.string(), email: z.string() }),
  softDeletes: true,
  table: {
    columns: [
      { type: 'text', field: 'name' },
      { type: 'text', field: 'email' },
    ],
    search: ['name'],
  },
});

interface Row {
  id: number;
  name: string;
  email: string;
  deletedAt: string | null;
}

let records: Row[] = [];
const requests: string[] = [];

const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: { id: 'demo', name: 'Demo' },
      resources: {
        customers: {
          viewAny: true,
          create: true,
          deleteAny: true,
          restoreAny: true,
          forceDeleteAny: true,
          actions: {},
          fields: {},
        },
      },
    }),
  ),
  http.get(`${API}/customers`, ({ request }) => {
    const url = new URL(request.url);
    requests.push(url.search);
    const trashed = url.searchParams.get('trashed') ?? 'without';
    const data = records
      .filter((r) =>
        trashed === 'only'
          ? r.deletedAt !== null
          : trashed === 'with'
            ? true
            : r.deletedAt === null,
      )
      .map((r) => ({
        ...r,
        $abilities: {
          view: true,
          update: true,
          delete: true,
          restore: true,
          forceDelete: true,
          actions: {},
        },
      }));
    return HttpResponse.json({ data, total: data.length });
  }),
  http.post(`${API}/customers/actions/restore`, async ({ request }) => {
    const body = (await request.json()) as { id?: number; ids?: number[] };
    const ids = body.ids ?? (body.id !== undefined ? [body.id] : []);
    let count = 0;
    for (const row of records) {
      if (ids.includes(row.id) && row.deletedAt !== null) {
        row.deletedAt = null;
        count++;
      }
    }
    const restored = body.id !== undefined ? records.find((r) => r.id === body.id) : undefined;
    return HttpResponse.json({
      count,
      skipped: 0,
      ...(restored ? { record: restored } : {}),
    });
  }),
  http.post(`${API}/customers/actions/forceDelete`, async ({ request }) => {
    const body = (await request.json()) as { id?: number; ids?: number[] };
    const ids = body.ids ?? (body.id !== undefined ? [body.id] : []);
    const before = records.length;
    records = records.filter((r) => !(ids.includes(r.id) && r.deletedAt !== null));
    return HttpResponse.json({ count: before - records.length, skipped: 0 });
  }),
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

beforeEach(() => {
  records = [
    { id: 1, name: 'Ada Lovelace', email: 'ada@example.test', deletedAt: null },
    {
      id: 2,
      name: 'Grace Hopper',
      email: 'grace@example.test',
      deletedAt: '2026-06-01T12:00:00.000Z',
    },
  ];
  requests.length = 0;
  window.history.replaceState({}, '', '/admin/customers');
  locationStore.notify();
});

function renderTable() {
  return render(
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <FilaPanel apiUrl={API} basePath="/admin" resources={[softCustomers]} layout={MinimalLayout}>
        <FilaView slug={['customers']} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('ResourceTable soft deletes (§18)', () => {
  it('filters trashed records and runs row restore and forceDelete actions', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTable();

    // Default: active only, with Edit/Delete actions and no Restore/Force delete.
    await screen.findByText('Ada Lovelace');
    expect(screen.queryByText('Grace Hopper')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete Ada Lovelace' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Restore Ada Lovelace' })).toBeNull();

    // Delete dialog copy mentions moving to trash (not permanent).
    await user.click(screen.getByRole('button', { name: 'Delete Ada Lovelace' }));
    expect(await screen.findByText(/moved to the trash/i)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // Switch Trash filter to "Only trashed".
    await user.click(screen.getByRole('combobox', { name: /Trash/i }));
    await user.click(await screen.findByRole('option', { name: 'Only trashed' }));

    await screen.findByText('Grace Hopper');
    expect(screen.queryByText('Ada Lovelace')).toBeNull();
    expect(requests.some((search) => search.includes('trashed=only'))).toBe(true);

    // Trashed row shows Restore and Force delete, not Edit or Delete.
    const restoreBtn = screen.getByRole('button', { name: 'Restore Grace Hopper' });
    expect(screen.getByRole('button', { name: 'Force delete Grace Hopper' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Delete Grace Hopper' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Edit Grace Hopper' })).toBeNull();

    // Confirm Restore.
    await user.click(restoreBtn);
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));

    await waitFor(() => {
      expect(records.find((r) => r.id === 2)?.deletedAt).toBeNull();
    });
  });

  it('shows bulk Restore and Force delete when trashed rows are selected', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    window.history.replaceState({}, '', '/admin/customers?trashed=only');
    locationStore.notify();
    renderTable();

    await screen.findByText('Grace Hopper');
    await user.click(screen.getByRole('checkbox', { name: 'Select Grace Hopper' }));

    const bar = await screen.findByRole('region', { name: 'Bulk actions' });
    expect(within(bar).getByRole('button', { name: 'Restore' })).toBeDefined();
    expect(within(bar).getByRole('button', { name: 'Force delete' })).toBeDefined();
    expect(within(bar).queryByRole('button', { name: 'Delete selected' })).toBeNull();

    await user.click(within(bar).getByRole('button', { name: 'Force delete' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => {
      expect(records.find((r) => r.id === 2)).toBeUndefined();
    });
  });
});
