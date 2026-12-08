// @vitest-environment jsdom
import { defineResource, parseListQuery } from '@fila-ts/core';
import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, FilaView, MinimalLayout } from '../index.ts';
import { clientWhitelist } from '../table/use-resource-table.ts';

/**
 * Review of WP2.4 (docs/reviews/wp2.4.md, F3): the action modal and the form rules on the client.
 * Same harness as actions.test.tsx. The F3 test reproduced the finding as `it.fails`; the fix
 * lane (wp/2.12) flipped it to `it`.
 *
 * Actions in a real `<FilaPanel>` (Refine, React Query, the fila-ts data provider) against an MSW
 * API, with a router over jsdom's `location` (as resource-table.test.tsx).
 */
const toasts = vi.hoisted(() => ({
  calls: [] as { type: string; title: string; body?: string }[],
}));
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>();
  const record = (type: string) => (title: unknown, options?: { description?: unknown }) => {
    toasts.calls.push({
      type,
      title: String(title),
      ...(options?.description === undefined ? {} : { body: String(options.description) }),
    });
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
const navigation = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock('@refinedev/nextjs-router/app', async () => {
  const { useSyncExternalStore: useStore } = await import('react');
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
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
      go: () => (options: { to?: string }) => {
        if (options.to) navigation.to.push(options.to);
        return undefined;
      },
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

/** A row action whose `reason` (min 5 when given) only applies when the task is escalated. */
const tasks = defineResource('tasks', {
  model: 'Task',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), status: z.string() }),
  input: z.object({ name: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    defaultSort: [{ field: 'name', order: 'asc' }],
    actions: ['edit'],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
  actions: ({ action }) => ({
    close: action({
      kind: 'row',
      form: z.object({
        escalate: z.boolean().default(false),
        reason: z.string().min(5, 'At least 5 characters').nullish(),
      }),
      fields: [
        { type: 'toggle', name: 'escalate', label: 'Escalate' },
        {
          type: 'textarea',
          name: 'reason',
          label: 'Reason',
          visible: ({ get }) => get('escalate') === true,
        },
      ],
      modal: { heading: 'Close task', submitLabel: 'Close it' },
    }),
  }),
});
const whitelist = clientWhitelist(tasks);

let actionBodies: { action: string; body: unknown }[] = [];
const rows = [
  {
    id: 1,
    name: 'Alpha',
    status: 'open',
    $abilities: { view: true, update: true, delete: true, actions: { close: true } },
  },
];
const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: {},
      resources: {
        tasks: { viewAny: true, create: true, deleteAny: true, actions: {}, fields: {} },
      },
    }),
  ),
  http.get(`${API}/tasks`, ({ request }) => {
    const parsed = parseListQuery(new URL(request.url).searchParams, whitelist);
    if (!parsed.ok) return HttpResponse.json(parsed.error, { status: 400 });
    return HttpResponse.json({ data: rows, total: rows.length });
  }),
  http.post(`${API}/tasks/actions/:action`, async ({ params, request }) => {
    actionBodies.push({ action: String(params.action), body: await request.json() });
    return HttpResponse.json({ count: 1, skipped: 0, record: rows[0] });
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
beforeEach(() => {
  actionBodies = [];
  toasts.calls = [];
  navigation.to = [];
});
afterEach(() => server.resetHandlers());

function renderList() {
  window.history.replaceState(null, '', '/admin/tasks');
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel resources={[tasks]} apiUrl={API} layout={MinimalLayout}>
        <FilaView slug={['tasks']} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function openDialog() {
  const table = await screen.findByRole('table', { name: 'Tasks' });
  await within(table).findByText('Alpha');
  const u = user();
  await u.click(await screen.findByRole('button', { name: 'Close Alpha' }));
  const dialog = await screen.findByRole('dialog', { name: 'Close task' });
  return { u, dialog };
}

describe('WP2.4 review · F3: action modal and hidden fields', () => {
  it('control: a visible invalid reason shows its error and sends nothing', async () => {
    renderList();
    const { u, dialog } = await openDialog();
    await u.click(within(dialog).getByRole('switch', { name: 'Escalate' }));
    await u.type(await within(dialog).findByRole('textbox', { name: 'Reason' }), 'ab');
    await u.click(within(dialog).getByRole('button', { name: 'Close it' }));
    expect(await within(dialog).findByText('At least 5 characters')).toBeTruthy();
    expect(actionBodies).toHaveLength(0);
  });

  // F3: the dialog validates every value with zod, hidden ones included (ResourceForm drops the
  // errors of non-writable fields since WP2.4; the dialog does not). A stale invalid value in a
  // field that is hidden again blocks the submit with no visible error.
  it('a stale invalid value in a hidden field does not block the submit', async () => {
    renderList();
    const { u, dialog } = await openDialog();
    const escalate = within(dialog).getByRole('switch', { name: 'Escalate' });
    await u.click(escalate);
    await u.type(await within(dialog).findByRole('textbox', { name: 'Reason' }), 'ab');
    await u.click(escalate);
    expect(within(dialog).queryByRole('textbox', { name: 'Reason' })).toBeNull();
    await u.click(within(dialog).getByRole('button', { name: 'Close it' }));
    await vi.waitFor(() => expect(actionBodies).toHaveLength(1), { timeout: 2000 });
    expect(actionBodies[0]).toEqual({
      action: 'close',
      body: { id: 1, data: { escalate: false } },
    });
  });
});
