// @vitest-environment jsdom
import { defineResource } from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { renderToString } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, FilaView, MinimalLayout } from '../index.ts';
import { PasswordInput } from './password-input.tsx';

/**
 * `password` fields (WP2.9, docs/protocol.md §19.2) in a real `<FilaPanel>` against an MSW API:
 * masking and the show/hide toggle, never prefilled, empty means "not sent", the confirmation
 * checked in the browser and sent only when the schema declares it (resource form and action).
 */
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

const API = 'http://password.fila.test/api/admin';
const password = z.string({ error: 'Password is required' }).min(8, 'At least 8 characters');

const accounts = defineResource('accounts', {
  model: 'Account',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string().min(2), password: password.optional() }),
  virtual: ['password'],
  table: {
    columns: [{ type: 'text', field: 'name' }],
    actions: ['view', 'edit'],
  },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'password', name: 'password', confirm: true, helperText: 'At least 8 characters' },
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
      // A password is never prefilled, whatever `fillForm` says.
      fillForm: () => ({ password: 'prefilled-secret' }),
    }),
  }),
});

let posted: unknown[] = [];
let patched: unknown[] = [];
let actionBodies: unknown[] = [];
let actionReply: () => { status: number; body: unknown } = () => ({
  status: 200,
  body: { count: 1, skipped: 0 },
});

const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: {},
      resources: {
        accounts: { viewAny: true, create: true, deleteAny: false, actions: {}, fields: {} },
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
  // A misbehaving API that echoes a password: the form must still not show it.
  http.get(`${API}/accounts/1`, () =>
    HttpResponse.json({ id: 1, name: 'Ada', password: 'echoed-secret' }),
  ),
  http.post(`${API}/accounts`, async ({ request }) => {
    const body = await request.json();
    posted.push(body);
    return HttpResponse.json({ id: 2, name: 'New' }, { status: 201 });
  }),
  http.patch(`${API}/accounts/1`, async ({ request }) => {
    const body = await request.json();
    patched.push(body);
    return HttpResponse.json({ id: 1, name: 'Ada' });
  }),
  http.post(`${API}/accounts/actions/setPassword`, async ({ request }) => {
    actionBodies.push(await request.json());
    const reply = actionReply();
    return HttpResponse.json(reply.body as never, { status: reply.status });
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
beforeEach(() => {
  posted = [];
  patched = [];
  actionBodies = [];
  actionReply = () => ({ status: 200, body: { count: 1, skipped: 0 } });
});
afterEach(() => server.resetHandlers());

function renderAt(slug: string[]) {
  window.history.replaceState(null, '', `/admin/${slug.join('/')}`);
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel resources={[accounts]} apiUrl={API} layout={MinimalLayout}>
        <FilaView slug={slug} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('password field in a resource form', () => {
  it('is masked, with an accessible toggle that never submits', async () => {
    const { container } = renderAt(['accounts', 'create']);
    const u = user();
    const field = await screen.findByLabelText('Password');
    expect(field.getAttribute('type')).toBe('password');
    expect(field.getAttribute('autocomplete')).toBe('new-password');
    expect(input('Confirm password').getAttribute('type')).toBe('password');

    const [toggle] = screen.getAllByRole('button', { name: 'Show password' });
    expect(toggle?.getAttribute('type')).toBe('button');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    expect(toggle?.getAttribute('aria-controls')).toBe(field.id);
    await u.type(field, 'abc');
    await u.click(toggle as HTMLElement);
    expect(field.getAttribute('type')).toBe('text');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
    // The confirmation has its own toggle, still masked.
    expect(input('Confirm password').getAttribute('type')).toBe('password');
    expect(screen.getByRole('button', { name: 'Show confirm password' })).toBeTruthy();
    expect(posted).toEqual([]);

    const results = await axe.run(container as unknown as axe.ElementContext, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it('checks the confirmation in the browser and never sends a client-only one', async () => {
    renderAt(['accounts', 'create']);
    const u = user();
    await u.type(await screen.findByLabelText('Name'), 'Dee');
    await u.type(input('Password'), 'correct horse');
    await u.type(input('Confirm password'), 'correct hose');
    await u.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Passwords do not match')).toBeTruthy();
    expect(input('Confirm password').getAttribute('aria-invalid')).toBe('true');
    expect(posted).toEqual([]);

    await u.clear(input('Confirm password'));
    await u.type(input('Confirm password'), 'correct horse');
    await u.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ name: 'Dee', password: 'correct horse' });
  });

  it('an empty password is not sent (and its schema rules still apply when typed)', async () => {
    renderAt(['accounts', 'create']);
    const u = user();
    await u.type(await screen.findByLabelText('Name'), 'Dee');
    await u.type(input('Password'), 'short');
    await u.type(input('Confirm password'), 'short');
    await u.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(input('Password').getAttribute('aria-invalid')).toBe('true'));
    expect(posted).toEqual([]);
    await u.clear(input('Password'));
    await u.clear(input('Confirm password'));
    await u.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ name: 'Dee' });
  });

  it('edit: never prefilled, even if the API echoes it; empty means unchanged', async () => {
    renderAt(['accounts', '1', 'edit']);
    const u = user();
    const name = await screen.findByLabelText('Name');
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('Ada'));
    expect(input('Password').value).toBe('');
    expect(input('Confirm password').value).toBe('');

    await u.type(name, ' L');
    await u.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({ name: 'Ada L' });

    await u.type(input('Password'), 'brand new pass');
    await u.type(input('Confirm password'), 'brand new pass');
    await u.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toHaveLength(2));
    expect(patched[1]).toEqual({ password: 'brand new pass' });
    // Cleared again after the save.
    await waitFor(() => expect(input('Password').value).toBe(''));
  });
});

describe('password field in an action form', () => {
  async function openDialog() {
    renderAt(['accounts']);
    const u = user();
    await screen.findByRole('table', { name: 'Accounts' });
    await screen.findByRole('button', { name: 'Set password Ada' });
    // Rows re-render when `_me` arrives: click the current button until the dialog opens.
    await waitFor(async () => {
      if (!screen.queryByRole('dialog')) {
        await u.click(screen.getByRole('button', { name: 'Set password Ada' }));
      }
      expect(screen.getByRole('dialog', { name: 'Set password' })).toBeTruthy();
    });
    const dialog = screen.getByRole('dialog', { name: 'Set password' });
    return { u, dialog };
  }

  it('is not prefilled by fillForm; a mismatch blocks; a server-checked confirmation is sent', async () => {
    const { u, dialog } = await openDialog();
    const field = within(dialog).getByLabelText('New password') as HTMLInputElement;
    const confirm = within(dialog).getByLabelText('Confirm new password') as HTMLInputElement;
    expect(field.value).toBe('');
    expect(field.getAttribute('type')).toBe('password');
    expect(confirm.value).toBe('');

    await u.click(within(dialog).getByRole('button', { name: 'Save password' }));
    expect(await within(dialog).findByText('Password is required')).toBeTruthy();

    await u.type(field, 'new secret 1');
    await u.type(confirm, 'new secret 2');
    await u.click(within(dialog).getByRole('button', { name: 'Save password' }));
    expect(await within(dialog).findByText('Passwords do not match')).toBeTruthy();
    expect(actionBodies).toEqual([]);

    await u.clear(confirm);
    await u.type(confirm, 'new secret 1');
    await u.click(within(dialog).getByRole('button', { name: 'Save password' }));
    await waitFor(() => expect(actionBodies).toHaveLength(1));
    expect(actionBodies[0]).toEqual({
      id: 1,
      data: { password: 'new secret 1', passwordConfirmation: 'new secret 1' },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a 422 on the confirmation goes under its input', async () => {
    actionReply = () => ({
      status: 422,
      body: {
        statusCode: 422,
        code: 'validation',
        message: 'Validation failed',
        errors: { 'data.passwordConfirmation': ['Passwords do not match (server)'] },
      },
    });
    const { u, dialog } = await openDialog();
    await u.type(within(dialog).getByLabelText('New password'), 'new secret 1');
    await u.type(within(dialog).getByLabelText('Confirm new password'), 'new secret 1');
    await u.click(within(dialog).getByRole('button', { name: 'Save password' }));
    expect(await within(dialog).findByText('Passwords do not match (server)')).toBeTruthy();
    expect(within(dialog).getByLabelText('Confirm new password').getAttribute('aria-invalid')).toBe(
      'true',
    );
  });
});

describe('before hydration (review WP2.9 S1)', () => {
  it('the server HTML has a POST form, a disabled submit and unnamed password inputs', () => {
    window.history.replaceState(null, '', '/admin/accounts/create');
    const html = renderToString(
      <ThemeProvider attribute="class">
        <FilaPanel resources={[accounts]} apiUrl={API} layout={MinimalLayout}>
          <FilaView slug={['accounts', 'create']} />
        </FilaPanel>
      </ThemeProvider>,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const form = doc.querySelector('form');
    expect(form?.getAttribute('method')).toBe('post');
    const submit = doc.querySelector('button[type="submit"]');
    expect(submit?.hasAttribute('disabled')).toBe(true);
    const passwords = [...doc.querySelectorAll('input[type="password"]')];
    expect(passwords).toHaveLength(2);
    for (const input of passwords) expect(input.hasAttribute('name')).toBe(false);
    // The text inputs keep their names (only the secret ones are withheld).
    expect(doc.querySelector('input[name="name"]')).not.toBeNull();
  });

  it('the password input gets its name once hydrated', async () => {
    const props = {
      id: 'pw',
      name: 'password',
      value: '',
      onChange: () => undefined,
      autoComplete: 'new-password' as const,
    };
    expect(renderToString(<PasswordInput {...props} />)).not.toContain('name="password"');
    render(<PasswordInput {...props} />);
    await waitFor(() => expect(screen.getByLabelText('Show password')).toBeTruthy());
    expect(document.getElementById('pw')?.getAttribute('name')).toBe('password');
  });
});
