// @vitest-environment jsdom
import { defineResource, type MeResponse, type RecordAbilities } from '@fila-ts/core';
import type { BaseRecord, DataProvider } from '@refinedev/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, type FilaPanelProps, FilaView, useAbilities } from '../index.ts';

// Refine's Next router reads Next's app router; a minimal router with a settable pathname.
const router = vi.hoisted(() => ({ pathname: '/admin' }));
vi.mock('@refinedev/nextjs-router/app', () => ({
  default: {
    parse: () => () => ({ pathname: router.pathname, params: {} }),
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
}));

const resource = (name: string, model: string, sort: number) =>
  defineResource(name, {
    model,
    recordTitle: 'name',
    schema: z.object({ id: z.number().int(), name: z.string() }),
    input: z.object({ name: z.string() }),
    table: { columns: [{ type: 'text', field: 'name' }] },
    form: { fields: [{ type: 'text', name: 'name' }] },
    navigation: { sort },
  });
const customers = resource('customers', 'Customer', 1);
const users = resource('users', 'User', 2);
const resources = [customers, users];

const abilities = (overrides: Partial<MeResponse['resources'][string]> = {}) => ({
  viewAny: true,
  create: true,
  deleteAny: true,
  actions: {},
  fields: {},
  ...overrides,
});

const VIEWER: MeResponse = {
  user: { id: 'demo', name: 'Viewer' },
  resources: {
    customers: abilities({ create: false, deleteAny: false }),
    users: abilities({ viewAny: false, create: false, deleteAny: false }),
  },
};

const recordAbilities = (update: boolean): RecordAbilities => ({
  view: true,
  update,
  delete: update,
  actions: {},
  fields: {},
});

/** A data provider whose `_me` is `me` (or rejects); `getOne` answers with `update`. */
function dataProvider(me: MeResponse | Error | 'pending' | unknown, update = true) {
  const custom = vi.fn(async ({ url }: { url: string }) => {
    expect(url).toBe('_me');
    if (me === 'pending') return new Promise<never>(() => {});
    if (me instanceof Error) throw me;
    return { data: me };
  });
  const provider: DataProvider = {
    getApiUrl: () => '/api',
    getList: async () => ({ data: [], total: 0 }),
    getOne: async <T extends BaseRecord>({ id }: { id: string | number }) => ({
      data: { id, name: 'Ada', $abilities: recordAbilities(update) } as unknown as T,
    }),
    create: async () => {
      throw new Error('not used');
    },
    update: async () => {
      throw new Error('not used');
    },
    deleteOne: async () => {
      throw new Error('not used');
    },
    custom: custom as unknown as DataProvider['custom'],
  };
  return { provider, custom };
}

function renderPanel(slug: string[], provider: DataProvider, props: Partial<FilaPanelProps> = {}) {
  router.pathname = `/admin${slug.length ? `/${slug.join('/')}` : ''}`;
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel
        {...({ resources, dataProvider: provider, ...props } as FilaPanelProps)}
        views={{
          list: ({ resource: r }) => <h1>List of {r.name}</h1>,
          create: ({ resource: r }) => <h1>Create {r.name}</h1>,
        }}
      >
        <FilaView slug={slug} />
        <AbilitiesProbe />
      </FilaPanel>
    </ThemeProvider>,
  );
}

function AbilitiesProbe() {
  const { status } = useAbilities();
  return <output data-testid="abilities">{status}</output>;
}

const nav = () => screen.getByRole('navigation', { name: 'Main navigation' });
const navLinks = () =>
  within(nav())
    .getAllByRole('link')
    .map((link) => link.textContent);
const status = () => screen.getByTestId('abilities').textContent;

describe('abilities in the panel (GET /_me, WP2.1)', () => {
  it('hides from the navigation and the home the resources without viewAny', async () => {
    const { provider, custom } = dataProvider(VIEWER);
    renderPanel([], provider);
    await waitFor(() => expect(status()).toBe('ready'));
    expect(navLinks()).toEqual(['Dashboard', 'Customers']);
    const home = screen.getByRole('main');
    expect(within(home).queryByRole('link', { name: 'Users' })).toBeNull();
    expect(within(home).getByRole('link', { name: 'Customers' })).toBeTruthy();
    expect(custom).toHaveBeenCalledTimes(1);
  });

  it('is optimistic while loading and when _me cannot be loaded', async () => {
    renderPanel([], dataProvider('pending').provider);
    expect(status()).toBe('loading');
    expect(navLinks()).toEqual(['Dashboard', 'Customers', 'Users']);

    const failing = dataProvider(new Error('network'));
    renderPanel(['users', 'create'], failing.provider);
    await waitFor(() =>
      expect(screen.getAllByTestId('abilities')[1]?.textContent).toBe('unavailable'),
    );
    expect(screen.getByRole('heading', { name: 'Create users' })).toBeTruthy();
  });

  it('treats a body that is not a _me response as unavailable', async () => {
    renderPanel(['users'], dataProvider({ resources: { users: { viewAny: 'no' } } }).provider);
    await waitFor(() => expect(status()).toBe('unavailable'));
    expect(screen.getByRole('heading', { name: 'List of users' })).toBeTruthy();
  });

  it('abilities={false} never asks for _me', () => {
    const { provider, custom } = dataProvider(VIEWER);
    renderPanel(['users'], provider, { abilities: false });
    expect(status()).toBe('unavailable');
    expect(custom).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'List of users' })).toBeTruthy();
  });

  it('blocks the list without viewAny and create without create', async () => {
    const list = renderPanel(['users'], dataProvider(VIEWER).provider);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('You do not have permission to list users.');
    expect(screen.queryByRole('heading', { name: 'List of users' })).toBeNull();
    expect(within(alert).getByRole('link').getAttribute('href')).toBe('/admin');
    list.unmount();

    renderPanel(['customers', 'create'], dataProvider(VIEWER).provider);
    const denied = await screen.findByRole('alert');
    expect(denied.textContent).toContain('You do not have permission to create customers.');
    expect(within(denied).getByRole('link', { name: 'Back to customers' })).toBeTruthy();
  });

  it('blocks edit when the record says update: false, with the default edit view', async () => {
    const denied = renderPanel(['customers', '7', 'edit'], dataProvider(VIEWER, false).provider);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('You do not have permission to edit this customer.');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    denied.unmount();

    renderPanel(['customers', '7', 'edit'], dataProvider(VIEWER, true).provider);
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
