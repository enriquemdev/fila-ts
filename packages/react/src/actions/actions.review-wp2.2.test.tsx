// @vitest-environment jsdom
/**
 * Independent review of WP2.2 (custom actions), front end. See docs/reviews/wp2.2.md.
 *
 * The M1 and M2 tests reproduced findings as `it.fails(...)`; the fix lane (wp/2.12) flipped them to
 * `it(...)`. `it(...)` controls pin the behavior the findings compare to; the `WP2.2 fixes` tests
 * pin N4 and M3.
 * Same harness as actions.test.tsx: a real `<FilaPanel>` against an MSW API.
 */
import { defineResource, parseListQuery } from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { delay, HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, FilaView, MinimalLayout } from '../index.ts';
import { clientWhitelist } from '../table/use-resource-table.ts';

const toasts = vi.hoisted(() => ({ calls: [] as { type: string; title: string }[] }));
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>();
  const record = (type: string) => (title: unknown) => {
    toasts.calls.push({ type, title: String(title) });
    return 1;
  };
  const toast = Object.assign(record('default'), {
    success: record('success'),
    info: record('info'),
    warning: record('warning'),
    error: record('error'),
    dismiss: () => undefined,
  });
  return { ...actual, toast };
});
vi.mock('@refinedev/nextjs-router/app', async () => {
  const { useSyncExternalStore: useStore } = await import('react');
  const subscribe = () => () => undefined;
  const snapshot = () => window.location.pathname + window.location.search;
  return {
    default: {
      parse: () => {
        const href = useStore(subscribe, snapshot, snapshot);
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

const jobs = defineResource('jobs', {
  model: 'Job',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    defaultSort: [{ field: 'name', order: 'asc' }],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
  actions: ({ action }) => ({
    // Row and header actions that run at once (no form, no confirmation).
    ping: action({ kind: 'row', label: 'Ping' }),
    exportAll: action({ kind: 'header', label: 'Export' }),
  }),
});
const whitelist = clientWhitelist(jobs);

let rows: { id: number; name: string }[] = [];
let posts: { action: string; body: unknown }[] = [];
let reply: () => { status: number; body: unknown } = () => ({
  status: 200,
  body: { count: 1, skipped: 0 },
});
let listRequests = 0;
/** Rows whose `ping` no longer applies (the button disappears after a refresh). */
const gone = new Set<number>();

const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: {},
      resources: {
        jobs: {
          viewAny: true,
          create: true,
          deleteAny: true,
          actions: { exportAll: true },
          fields: {},
        },
      },
    }),
  ),
  http.get(`${API}/jobs`, ({ request }) => {
    listRequests += 1;
    const parsed = parseListQuery(new URL(request.url).searchParams, whitelist);
    if (!parsed.ok) return HttpResponse.json(parsed.error, { status: 400 });
    return HttpResponse.json({
      data: rows.map((row) => ({
        ...row,
        $abilities: {
          view: true,
          update: true,
          delete: true,
          actions: { ping: !gone.has(row.id) },
        },
      })),
      total: rows.length,
    });
  }),
  http.post(`${API}/jobs/actions/:action`, async ({ params, request }) => {
    posts.push({ action: String(params.action), body: await request.json() });
    await delay(150);
    const r = reply();
    return HttpResponse.json(r.body as never, { status: r.status });
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
beforeEach(() => {
  rows = [{ id: 1, name: 'Alpha' }];
  posts = [];
  toasts.calls = [];
  listRequests = 0;
  gone.clear();
  reply = () => ({ status: 200, body: { count: 1, skipped: 0 } });
});
afterEach(() => server.resetHandlers());

function renderList() {
  window.history.replaceState(null, '', '/admin/jobs');
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel resources={[jobs]} apiUrl={API} layout={MinimalLayout}>
        <FilaView slug={['jobs']} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const rowOf = async (name: string) => {
  const table = await screen.findByRole('table', { name: 'Jobs' });
  await within(table).findByText(name);
};

describe('review WP2.2: front end', () => {
  it('control: a header action without a dialog is busy while it runs (one POST per double click)', async () => {
    renderList();
    await rowOf('Alpha');
    await user().dblClick(await screen.findByRole('button', { name: 'Export' }));
    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));
    expect(posts.filter((post) => post.action === 'exportAll')).toHaveLength(1);
  });

  // M1 (docs/reviews/wp2.2.md): the table's row action buttons never get `busy`, so a row action
  // without form or confirmation runs once per click (double submit, no spinner).
  it('M1: a row action without a dialog runs once per double click', async () => {
    renderList();
    await rowOf('Alpha');
    await user().dblClick(await screen.findByRole('button', { name: 'Ping Alpha' }));
    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));
    expect(posts.filter((post) => post.action === 'ping')).toHaveLength(1);
  });

  // M2 (docs/reviews/wp2.2.md): a failed action (404: the record is gone; 409: a concurrent change)
  // does not refresh the list, so the stale row and its buttons stay until a manual reload.
  it('M2: a 404 from a row action refreshes the list', async () => {
    reply = () => ({
      status: 404,
      body: { statusCode: 404, code: 'not_found', message: 'Job not found' },
    });
    renderList();
    await rowOf('Alpha');
    const before = listRequests;
    rows = [];
    await user().click(await screen.findByRole('button', { name: 'Ping Alpha' }));
    await waitFor(() =>
      expect(toasts.calls).toContainEqual({ type: 'error', title: 'Could not run "Ping"' }),
    );
    await waitFor(() => expect(listRequests).toBeGreaterThan(before), { timeout: 2000 });
  });
});

describe('WP2.2 fixes: front end', () => {
  it('N4: a running row action only busies its own row', async () => {
    rows = [
      { id: 1, name: 'Alpha' },
      { id: 2, name: 'Beta' },
    ];
    renderList();
    await rowOf('Beta');
    await user().click(await screen.findByRole('button', { name: 'Ping Alpha' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Ping Alpha' }).hasAttribute('disabled')).toBe(
        true,
      ),
    );
    expect(screen.getByRole('button', { name: 'Ping Beta' }).hasAttribute('disabled')).toBe(false);
    await user().click(screen.getByRole('button', { name: 'Ping Beta' }));
    await waitFor(() => expect(posts.filter((post) => post.action === 'ping')).toHaveLength(2));
  });

  it('M3: focus moves to the row when a row action removes its own button', async () => {
    renderList();
    await rowOf('Alpha');
    const button = await screen.findByRole('button', { name: 'Ping Alpha' });
    button.focus();
    gone.add(1);
    await user().keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ping Alpha' })).toBeNull());
    await waitFor(() => expect(document.activeElement?.tagName).toBe('A'));
    expect(document.activeElement?.textContent).toBe('Alpha');
  });
});
