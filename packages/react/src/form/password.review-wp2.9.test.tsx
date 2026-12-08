// @vitest-environment jsdom
/**
 * Review WP2.9 (docs/reviews/wp2.9.md): client-side handling of `password` fields.
 * `it.fails` = a finding (the test states the expected behaviour and fails today); plain `it` pins
 * behaviour verified as correct during the review.
 */
import { defineResource } from '@fila-ts/core';
import type { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaQueryClient } from '../data/query-client.ts';
import { FilaPanel, FilaView, MinimalLayout } from '../index.ts';

vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>();
  const noop = () => 1;
  const toast = Object.assign(noop, {
    success: noop,
    info: noop,
    warning: noop,
    error: noop,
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

const API = 'http://password-review.fila.test/api/admin';
const SECRET = 'Rv29-plaintext-7c1e';
const password = z.string({ error: 'Password is required' }).min(8, 'At least 8 characters');

const accounts = defineResource('accounts', {
  model: 'Account',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string().min(2), password: password.optional() }),
  virtual: ['password'],
  table: { columns: [{ type: 'text', field: 'name' }], actions: ['view', 'edit'] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'password', name: 'password', confirm: true },
    ],
  },
  actions: ({ action }) => ({
    setPassword: action({
      kind: 'row',
      label: 'Set password',
      modal: { heading: 'Set password', submitLabel: 'Save password' },
      form: z.object({ password, passwordConfirmation: z.string().optional() }),
      fields: [
        {
          type: 'password',
          name: 'password',
          label: 'New password',
          confirm: { name: 'passwordConfirmation', label: 'Confirm new password' },
        },
      ],
    }),
  }),
});

/** A host that gives the password field a `default` (a field option every field type accepts). */
const defaulted = defineResource('defaulted', {
  model: 'Account',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string().min(2), password: password.optional() }),
  virtual: ['password'],
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'password', name: 'password', default: SECRET },
    ],
  },
});

let posted: unknown[] = [];

const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: {},
      resources: {
        accounts: { viewAny: true, create: true, deleteAny: false, actions: {}, fields: {} },
        defaulted: { viewAny: true, create: true, deleteAny: false, actions: {}, fields: {} },
      },
    }),
  ),
  http.get(`${API}/accounts`, () =>
    HttpResponse.json({
      data: [
        {
          id: 1,
          name: 'Ada',
          $abilities: { view: true, update: true, delete: false, actions: { setPassword: true } },
        },
      ],
      total: 1,
    }),
  ),
  http.post(`${API}/accounts`, async ({ request }) => {
    posted.push(await request.json());
    return HttpResponse.json({ id: 2, name: 'New' }, { status: 201 });
  }),
  http.post(`${API}/accounts/actions/setPassword`, () =>
    HttpResponse.json({ count: 1, skipped: 0 }),
  ),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
beforeEach(() => {
  posted = [];
});
afterEach(() => server.resetHandlers());

function renderAt(slug: string[], queryClient?: QueryClient) {
  window.history.replaceState(null, '', `/admin/${slug.join('/')}`);
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel
        resources={[accounts, defaulted]}
        apiUrl={API}
        layout={MinimalLayout}
        {...(queryClient ? { queryClient } : {})}
      >
        <FilaView slug={slug} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('review WP2.9: password values kept by the client', () => {
  // M2: the resource form saves through Refine's `useCreate`/`useUpdate` (react-query
  // `useMutation`), whose mutation cache keeps `variables` — the plaintext password — for the
  // mutation `gcTime` (5 min by default) after the save, readable by any code holding the
  // QueryClient (and shown by React Query Devtools). The action dialog does not have this problem
  // (`dataProvider.custom`, no mutation cache).
  it.fails('M2: the plaintext password does not stay in the QueryClient mutation cache after a create', async () => {
    const queryClient = createFilaQueryClient();
    renderAt(['accounts', 'create'], queryClient);
    const u = user();
    await u.type(await screen.findByLabelText('Name'), 'Dee');
    await u.type(input('Password'), SECRET);
    await u.type(input('Confirm password'), SECRET);
    await u.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(JSON.stringify(posted[0])).toContain(SECRET);
    // Let the mutation settle, then look at what the cache still holds.
    await waitFor(() =>
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .every((mutation) => mutation.state.status !== 'pending'),
      ).toBe(true),
    );
    const cached = queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => JSON.stringify(mutation.state.variables ?? null))
      .join('\n');
    expect(cached).not.toContain(SECRET);
  });

  // N: `createDefaultValues` applies a field `default` to a `password` field too: §19.2 says a
  // password is "never prefilled". Either reject `default` on password fields at startup or skip it.
  it.fails('N3: a password field is never prefilled, not even by its own `default`', async () => {
    renderAt(['defaulted', 'create']);
    const field = (await screen.findByLabelText('Password')) as HTMLInputElement;
    expect(field.value).toBe('');
  });

  it('pinned: an action dialog closed with Cancel and reopened starts empty', async () => {
    renderAt(['accounts']);
    const u = user();
    await screen.findByRole('table', { name: 'Accounts' });
    await screen.findByRole('button', { name: 'Set password Ada' });
    const open = async () => {
      await waitFor(async () => {
        if (!screen.queryByRole('dialog')) {
          await u.click(screen.getByRole('button', { name: 'Set password Ada' }));
        }
        expect(screen.getByRole('dialog', { name: 'Set password' })).toBeTruthy();
      });
      return screen.getByRole('dialog', { name: 'Set password' });
    };
    let dialog = await open();
    await u.type(within(dialog).getByLabelText('New password'), SECRET);
    await u.type(within(dialog).getByLabelText('Confirm new password'), SECRET);
    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.innerHTML).not.toContain(SECRET);

    dialog = await open();
    expect((within(dialog).getByLabelText('New password') as HTMLInputElement).value).toBe('');
    expect((within(dialog).getByLabelText('Confirm new password') as HTMLInputElement).value).toBe(
      '',
    );
  });
});
