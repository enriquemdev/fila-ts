// @vitest-environment jsdom
import { type ActionResponse, defineResource, parseListQuery, resolveActions } from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, FilaView, MinimalLayout } from '../index.ts';
import { clientWhitelist } from '../table/use-resource-table.ts';
import {
  isBulkActionAllowed,
  isHeaderActionAllowed,
  isRecordActionAllowed,
} from './action-access.ts';
import { actionSuccessNotification, redirectHref } from './use-action-runner.ts';

/**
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

const tasks = defineResource('tasks', {
  model: 'Task',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), status: z.string() }),
  input: z.object({ name: z.string() }),
  table: {
    columns: [{ type: 'text', field: 'name', sortable: true }],
    defaultSort: [{ field: 'name', order: 'asc' }],
    actions: ['view', 'edit', 'delete'],
  },
  form: { fields: [{ type: 'text', name: 'name' }] },
  actions: ({ action }) => ({
    approve: action({
      kind: 'row',
      visible: ({ record }) => record?.status !== 'done',
      form: z.object({ note: z.string().min(3, 'At least 3 characters') }),
      fields: [{ type: 'textarea', name: 'note' }],
      fillForm: ({ record }) => ({ note: `Re ${record?.name ?? ''}` }),
      modal: { heading: 'Approve task', submitLabel: 'Approve' },
      successNotification: { title: 'Approved' },
    }),
    exportAll: action({ kind: 'header', label: 'Export' }),
    archive: action({
      kind: 'bulk',
      color: 'danger',
      confirmation: { title: 'Archive them?', confirmLabel: 'Archive' },
    }),
  }),
});
const whitelist = clientWhitelist(tasks);

type Row = { id: number; name: string; status: string; $abilities?: unknown };
const abilitiesOf = (row: { status: string }, overrides: Record<string, unknown> = {}) => ({
  view: true,
  update: true,
  delete: true,
  actions: { approve: row.status !== 'done' },
  ...overrides,
});
let rows: Row[] = [];
let me: unknown;
let actionBodies: { action: string; body: unknown }[] = [];
let actionReply: (action: string, body: unknown) => { status: number; body: unknown } = () => ({
  status: 200,
  body: { count: 1, skipped: 0 },
});
let listRequests = 0;

const server = setupServer(
  http.get(`${API}/_me`, () => HttpResponse.json(me as never)),
  http.get(`${API}/tasks`, ({ request }) => {
    listRequests += 1;
    const parsed = parseListQuery(new URL(request.url).searchParams, whitelist);
    if (!parsed.ok) return HttpResponse.json(parsed.error, { status: 400 });
    return HttpResponse.json({ data: rows, total: rows.length });
  }),
  http.post(`${API}/tasks/actions/:action`, async ({ params, request }) => {
    const body = await request.json();
    actionBodies.push({ action: String(params.action), body });
    const reply = actionReply(String(params.action), body);
    return HttpResponse.json(reply.body as never, { status: reply.status });
  }),
);

const ME_ALL = {
  user: {},
  resources: {
    tasks: {
      viewAny: true,
      create: true,
      deleteAny: true,
      actions: { exportAll: true, archive: true },
      fields: {},
    },
  },
};

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
beforeEach(() => {
  rows = [
    { id: 1, name: 'Alpha', status: 'open' },
    { id: 2, name: 'Beta', status: 'done' },
  ].map((row) => ({ ...row, $abilities: abilitiesOf(row) }));
  me = ME_ALL;
  actionBodies = [];
  toasts.calls = [];
  navigation.to = [];
  listRequests = 0;
  actionReply = () => ({ status: 200, body: { count: 1, skipped: 0 } });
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
/** Waits for a row (rows re-render once `_me` arrives, so queries go through `screen`). */
const rowOf = async (name: string) => {
  const table = await screen.findByRole('table', { name: 'Tasks' });
  await within(table).findByText(name);
};

describe('actions in the list page', () => {
  it('runs a header action without a dialog, notifies and refreshes the list', async () => {
    actionReply = () => ({
      status: 200,
      body: { count: 0, skipped: 0, notification: { status: 'info', title: '2 tasks' } },
    });
    renderList();
    await rowOf('Alpha');
    const before = listRequests;
    await user().click(await screen.findByRole('button', { name: 'Export' }));
    await waitFor(() => expect(actionBodies).toEqual([{ action: 'exportAll', body: {} }]));
    await waitFor(() => expect(toasts.calls).toContainEqual({ type: 'info', title: '2 tasks' }));
    await waitFor(() => expect(listRequests).toBeGreaterThan(before));
  });

  it('hides what _me denies: New, the header action, and the selection without bulk actions', async () => {
    me = {
      user: {},
      resources: {
        tasks: {
          viewAny: true,
          create: false,
          deleteAny: false,
          actions: { exportAll: false, archive: false },
          fields: {},
        },
      },
    };
    rows = rows.map((row) => ({
      ...row,
      $abilities: abilitiesOf(row, { update: false, delete: false, actions: { approve: false } }),
    }));
    renderList();
    await rowOf('Alpha');
    await waitFor(() => expect(screen.queryByRole('link', { name: /New task/ })).toBeNull());
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.getByRole('link', { name: 'View Alpha' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Edit Alpha' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Alpha' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve Alpha' })).toBeNull();
  });

  it('shows row actions from $abilities: approve only where the record allows it', async () => {
    renderList();
    await rowOf('Beta');
    expect(await screen.findByRole('button', { name: 'Approve Alpha' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve Beta' })).toBeNull();
    expect(screen.getByRole('link', { name: 'View Alpha' }).getAttribute('href')).toBe(
      '/admin/tasks/1',
    );
  });

  it('falls back to visible without $abilities (listRecordAbilities: false)', async () => {
    rows = rows.map(({ $abilities: _, ...row }) => row);
    renderList();
    await rowOf('Beta');
    expect(await screen.findByRole('button', { name: 'Approve Alpha' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve Beta' })).toBeNull();
  });

  it('a row title does not link when $abilities.view is false', async () => {
    rows = [
      {
        id: 1,
        name: 'Alpha',
        status: 'open',
        $abilities: abilitiesOf({ status: 'open' }, { view: false }),
      },
    ];
    renderList();
    await rowOf('Alpha');
    expect(screen.queryByRole('link', { name: 'Alpha' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'View Alpha' })).toBeNull();
  });

  it('a row action with a form: fillForm, client validation, 422 data.* under the field', async () => {
    let attempt = 0;
    actionReply = () => {
      attempt += 1;
      return attempt === 1
        ? {
            status: 422,
            body: {
              statusCode: 422,
              code: 'validation',
              message: 'Validation failed',
              errors: { 'data.note': ['Too polite'], id: ['Gone'] },
            },
          }
        : {
            status: 200,
            body: { count: 1, skipped: 0, record: { id: 1, name: 'Alpha', status: 'done' } },
          };
    };
    renderList();
    const u = user();
    await rowOf('Alpha');
    await u.click(await screen.findByRole('button', { name: 'Approve Alpha' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve task' });
    const note = within(dialog).getByRole('textbox', { name: 'Note' }) as HTMLTextAreaElement;
    expect(note.value).toBe('Re Alpha');
    await u.clear(note);
    await u.type(note, 'ok');
    await u.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(await within(dialog).findByText('At least 3 characters')).toBeTruthy();
    expect(actionBodies).toHaveLength(0);
    await u.type(note, ' then');
    await u.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(await within(dialog).findByText('Too polite')).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole('alert')
        .some((alert) => alert.textContent?.includes('Gone')),
    ).toBe(true);
    expect(actionBodies[0]).toEqual({
      action: 'approve',
      body: { id: 1, data: { note: 'ok then' } },
    });
    await u.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toasts.calls).toContainEqual({ type: 'success', title: 'Approved' });
  });

  it('a bulk action with confirmation: POST { ids }, skipped warning, selection cleared', async () => {
    actionReply = () => ({ status: 200, body: { count: 1, skipped: 1 } });
    renderList();
    const u = user();
    await rowOf('Beta');
    // After `_me` (the selection column depends on the bulk abilities).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy());
    await u.click(await screen.findByRole('checkbox', { name: 'Select Alpha' }));
    await u.click(await screen.findByRole('checkbox', { name: 'Select Beta' }));
    const bar = await screen.findByRole('region', { name: 'Bulk actions' });
    await u.click(within(bar).getByRole('button', { name: 'Archive' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Archive them?' });
    await u.click(within(confirm).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(actionBodies).toEqual([{ action: 'archive', body: { ids: [1, 2] } }]),
    );
    await waitFor(() =>
      expect(toasts.calls).toContainEqual({
        type: 'warning',
        title: 'Archive: done',
        body: '1 task skipped: the action does not apply to it.',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull());
  });

  it('an invalid action response is an error, never rendered', async () => {
    actionReply = () => ({
      status: 200,
      body: { count: 0, skipped: 0, notification: { status: 'x' } },
    });
    renderList();
    await rowOf('Alpha');
    await user().click(await screen.findByRole('button', { name: 'Export' }));
    await waitFor(() =>
      expect(toasts.calls).toContainEqual({
        type: 'error',
        title: 'Could not run "Export"',
        body: 'The API returned an invalid action response',
      }),
    );
  });
});

describe('action helpers', () => {
  const [view, edit, del, approve] = resolveActions(tasks, 'table');
  const [create, exportAll] = resolveActions(tasks, 'list');
  const [bulkDelete, archive] = resolveActions(tasks, 'bulk');
  if (!view || !edit || !del || !approve || !create || !exportAll || !bulkDelete || !archive) {
    throw new Error('descriptors');
  }

  it('header and bulk: _me decides; unknown is allowed', () => {
    expect(isHeaderActionAllowed(create, undefined)).toBe(true);
    expect(isHeaderActionAllowed(exportAll, ME_ALL.resources.tasks)).toBe(true);
    const denied = {
      ...ME_ALL.resources.tasks,
      create: false,
      deleteAny: false,
      actions: { exportAll: false, archive: false },
    };
    expect(isHeaderActionAllowed(create, denied)).toBe(false);
    expect(isHeaderActionAllowed(exportAll, denied)).toBe(false);
    expect(isBulkActionAllowed(bulkDelete, denied)).toBe(false);
    expect(isBulkActionAllowed(archive, denied)).toBe(false);
    expect(isBulkActionAllowed(archive, undefined)).toBe(true);
  });

  it('rows: $abilities first, optimistic visible without them', () => {
    const open = { id: 1, name: 'A', status: 'open' };
    const done = { id: 2, name: 'B', status: 'done' };
    expect(isRecordActionAllowed(approve, tasks, open, undefined)).toBe(true);
    expect(isRecordActionAllowed(approve, tasks, done, undefined)).toBe(false);
    const withAbilities = { ...open, $abilities: abilitiesOf(done, { update: false }) };
    expect(isRecordActionAllowed(approve, tasks, withAbilities, undefined)).toBe(false);
    expect(isRecordActionAllowed(edit, tasks, withAbilities, undefined)).toBe(false);
    expect(isRecordActionAllowed(view, tasks, withAbilities, undefined)).toBe(true);
  });

  it('notifications: server first, then the template, then a default; skipped counts', () => {
    const base: ActionResponse = { count: 1, skipped: 0 };
    expect(actionSuccessNotification(tasks, approve, base)).toEqual({
      status: 'success',
      title: 'Approved',
      body: undefined,
    });
    expect(actionSuccessNotification(tasks, exportAll, base)).toEqual({
      status: 'success',
      title: 'Export: done',
    });
    expect(
      actionSuccessNotification(tasks, exportAll, {
        ...base,
        notification: { status: 'info', title: 'Server says' },
      }),
    ).toEqual({ status: 'info', title: 'Server says' });
    expect(actionSuccessNotification(tasks, archive, { count: 0, skipped: 2 })).toEqual({
      status: 'warning',
      title: 'Archive: nothing to do',
      body: '2 tasks skipped: the action does not apply to them.',
    });
  });

  it('redirects only to panel pages with a valid id for the target codec', () => {
    const urls = {
      home: () => '/admin',
      list: (r: unknown) => `/admin/${typeof r === 'string' ? r : (r as { name: string }).name}`,
      create: () => '/admin/tasks/create',
      show: (_r: unknown, id: unknown) => `/admin/tasks/${String(id)}`,
      edit: (_r: unknown, id: unknown) => `/admin/tasks/${String(id)}/edit`,
    };
    const panel = { resourcesByName: new Map([['tasks', tasks]]), urls } as never;
    expect(redirectHref({ resource: 'tasks', view: 'list' }, panel)).toBe('/admin/tasks');
    expect(redirectHref({ resource: 'tasks', view: 'view', id: 7 }, panel)).toBe('/admin/tasks/7');
    expect(redirectHref({ resource: 'tasks', view: 'edit', id: 'abc' }, panel)).toBeUndefined();
    expect(redirectHref({ resource: 'nope', view: 'list' }, panel)).toBeUndefined();
  });
});

describe('record page header (edit wrapper, ResourceEditPage)', () => {
  function renderEdit(gets: { count: number }) {
    server.use(
      http.get(`${API}/tasks/1`, () => {
        gets.count += 1;
        return HttpResponse.json(rows[0] as never);
      }),
    );
    window.history.replaceState(null, '', '/admin/tasks/1/edit');
    return render(
      <ThemeProvider attribute="class">
        <FilaPanel resources={[tasks]} apiUrl={API}>
          <FilaView slug={['tasks', '1', 'edit']} />
        </FilaPanel>
      </ThemeProvider>,
    );
  }

  it('shows View, Delete and the row action from the form record, without another GET', async () => {
    const gets = { count: 0 };
    renderEdit(gets);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View' }).getAttribute('href')).toBe('/admin/tasks/1');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(gets.count).toBe(1);

    actionReply = () => ({
      status: 200,
      body: { count: 1, skipped: 0, record: { id: 1, name: 'Alpha', status: 'done' } },
    });
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve task' });
    await u.click(within(dialog).getByRole('button', { name: 'Approve' }));
    // The action invalidates the resource: the form's record reads again (Refine's cache).
    await waitFor(() => expect(gets.count).toBe(2));
    expect(navigation.to).toEqual([]);
  });

  it('goes back to the list when the record left the scope (record: undefined)', async () => {
    const gets = { count: 0 };
    renderEdit(gets);
    actionReply = () => ({ status: 200, body: { count: 1, skipped: 0 } });
    const u = user();
    await u.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve task' });
    await u.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(navigation.to).toContain('/admin/tasks'));
  });

  it('follows a redirect to a panel page', async () => {
    const gets = { count: 0 };
    renderEdit(gets);
    actionReply = () => ({
      status: 200,
      body: { count: 1, skipped: 0, redirect: { resource: 'tasks', view: 'view', id: 1 } },
    });
    const u = user();
    await u.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve task' });
    await u.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(navigation.to).toEqual(['/admin/tasks/1']));
  });
});
