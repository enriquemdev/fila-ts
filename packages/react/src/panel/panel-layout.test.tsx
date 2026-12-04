// @vitest-environment jsdom
import { defineResource } from '@fila-ts/core';
import type { AuthProvider, BaseRecord, DataProvider } from '@refinedev/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, ReactNode, Ref } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  FilaPageHeaderActions,
  FilaPanel,
  type FilaPanelProps,
  type FilaRecordViewProps,
  FilaView,
  MinimalLayout,
  useFilaRoute,
} from '../index.ts';
import { FilaSidebarState, readSidebarState } from './sidebar-state.tsx';
import { FilaSidebarStateProvider } from './sidebar-state-provider.tsx';

// Refine's Next router reads Next's app router, which jsdom tests do not have: a minimal router
// with a settable pathname stands in.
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
      <a href={to} ref={ref} data-router-link {...props} />
    ),
  },
}));

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: [{ type: 'text', name: 'name' }] },
  navigation: { group: 'Shop', sort: 1, icon: 'users' },
});
const orders = defineResource('orders', {
  model: 'Order',
  schema: z.object({ id: z.number().int(), reference: z.string() }),
  input: z.object({ reference: z.string() }),
  table: { columns: [{ type: 'text', field: 'reference' }] },
  form: { fields: [{ type: 'text', name: 'reference' }] },
  navigation: { group: 'Shop', sort: 2, icon: 'shopping-cart' },
});
const secrets = defineResource('secrets', {
  model: 'Secret',
  schema: z.object({ id: z.number().int(), key: z.string() }),
  input: z.object({ key: z.string() }),
  table: { columns: [{ type: 'text', field: 'key' }] },
  form: { fields: [{ type: 'text', name: 'key' }] },
  navigation: { hidden: true },
});
const resources = [orders, customers, secrets];

const dataProvider: DataProvider = {
  getApiUrl: () => '/api',
  getList: async () => ({ data: [], total: 0 }),
  getOne: async <T extends BaseRecord>({ id }: { id: string | number }) => ({
    data: { id, name: 'Ada Lovelace' } as unknown as T,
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
};

function renderPanel(
  slug: string[],
  props: Partial<FilaPanelProps> = {},
  wrap: (node: ReactNode) => ReactNode = (node) => node,
) {
  router.pathname = `/admin${slug.length ? `/${slug.join('/')}` : ''}`;
  const panelProps = { resources, dataProvider, ...props } as FilaPanelProps;
  return render(
    <ThemeProvider attribute="class">
      {wrap(
        <FilaPanel {...panelProps}>
          <FilaView slug={slug} />
        </FilaPanel>,
      )}
    </ThemeProvider>,
  );
}

/** An action component that reads the page's route context (`useFilaRoute`). */
function RouteAwareArchiveAction() {
  const route = useFilaRoute();
  if (route.page !== 'edit') return null;
  return (
    <button type="button">
      Archive {route.resource.name} {String(route.id)}
    </button>
  );
}

/** An edit view that puts a route-aware action in the top bar via portal. */
function EditWithAction(_props: FilaRecordViewProps) {
  return (
    <>
      <FilaPageHeaderActions>
        <RouteAwareArchiveAction />
      </FilaPageHeaderActions>
      <h1>Edit</h1>
    </>
  );
}

const nav = () => screen.getByRole('navigation', { name: 'Main navigation' });
const breadcrumbs = () =>
  within(screen.getByRole('navigation', { name: 'Breadcrumb' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);
const sidebarState = (container: HTMLElement) =>
  container.querySelector('[data-slot=sidebar][data-state]')?.getAttribute('data-state');

describe('PanelLayout (FilaPanel default layout)', () => {
  it('renders the shell with the resources navigation and the active item', async () => {
    renderPanel(['orders']);
    const links = within(nav()).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Dashboard', 'Customers', 'Orders']);
    expect(within(nav()).getByText('Shop')).toBeTruthy();
    // Default link component: PanelLink (Refine's router link).
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/admin',
      '/admin/customers',
      '/admin/orders',
    ]);
    expect(links.every((link) => link.hasAttribute('data-router-link'))).toBe(true);
    expect(within(nav()).getByRole('link', { name: 'Orders' }).getAttribute('aria-current')).toBe(
      'page',
    );
    // Brand: the panel home.
    expect(screen.getByRole('link', { name: /Admin/ }).getAttribute('href')).toBe('/admin');
    expect(breadcrumbs()).toEqual(['Orders']);
  });

  it('marks the home item current on the home page only', () => {
    const dashboard = () => within(nav()).getByRole('link', { name: 'Dashboard' });
    const currentLinks = () =>
      within(nav())
        .getAllByRole('link')
        .filter((link) => link.getAttribute('aria-current') === 'page')
        .map((link) => link.textContent);

    const home = renderPanel([]);
    expect(dashboard().getAttribute('aria-current')).toBe('page');
    home.unmount();

    // A 404 and a hidden resource (its pages work, it has no item): nothing is current.
    for (const slug of [['nope'], ['secrets'], ['secrets', '3']]) {
      const view = renderPanel(slug);
      expect(currentLinks()).toEqual([]);
      view.unmount();
    }
  });

  it('a custom route under basePath gets no "Not found" breadcrumb and no current item', () => {
    router.pathname = '/admin/settings';
    render(
      <ThemeProvider attribute="class">
        <FilaPanel resources={resources} dataProvider={dataProvider}>
          <h1>Settings</h1>
        </FilaPanel>
      </ThemeProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    expect(screen.queryByText('Not found')).toBeNull();
    expect(within(nav()).queryAllByRole('link', { current: 'page' })).toEqual([]);
  });

  it('a catch-all 404 still shows its "Not found" breadcrumb', () => {
    const resourceNotFound = renderPanel(['customers', 'x', 'y', 'z']);
    expect(breadcrumbs()).toEqual(['Customers', 'Not found']);
    resourceNotFound.unmount();
    renderPanel(['nope']);
    expect(breadcrumbs()).toEqual(['Not found']);
  });

  it('names the record in the breadcrumbs once the view loads it', async () => {
    renderPanel(['customers', '7', 'edit'], {
      brand: { name: 'Acme', description: 'Back office' },
    });
    // Before the record arrives the id stands in.
    expect(breadcrumbs()).toEqual(['Customers', '7', 'Edit']);
    await waitFor(() => expect(breadcrumbs()).toEqual(['Customers', 'Ada Lovelace', 'Edit']));
    const crumb = within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', {
      name: 'Ada Lovelace',
    });
    expect(crumb.getAttribute('href')).toBe('/admin/customers/7');
    expect(screen.getByRole('link', { name: /Acme/ }).textContent).toContain('Back office');
  });

  it('portals header actions from the page subtree with useFilaRoute() intact', async () => {
    renderPanel(['customers', '7', 'edit'], {
      resourceViews: { customers: { edit: EditWithAction } },
      shell: { headerActions: <span>Global</span> },
    });
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('button', { name: 'Archive customers 7' })).toBeTruthy();
    expect(within(header).getByText('Global')).toBeTruthy();
  });

  it('has no user menu without an authProvider', async () => {
    renderPanel(['customers']);
    await screen.findByRole('navigation', { name: 'Main navigation' });
    expect(screen.queryByRole('button', { name: /Open user menu/ })).toBeNull();
  });

  it('shows the authProvider identity in the user menu, with sign out', async () => {
    const logout = vi.fn(async () => ({ success: true }));
    const authProvider: AuthProvider = {
      login: async () => ({ success: true }),
      logout,
      check: async () => ({ authenticated: true }),
      onError: async () => ({}),
      getIdentity: async () => ({ id: 1, name: 'Grace Hopper', email: 'grace@example.com' }),
    };
    renderPanel(['customers'], { authProvider });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(await screen.findByRole('button', { name: 'Open user menu (Grace Hopper)' }));
    expect(await screen.findByText('grace@example.com')).toBeTruthy();
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
  });

  it('maps the identity with identityToUser', async () => {
    const authProvider: AuthProvider = {
      login: async () => ({ success: true }),
      logout: async () => ({ success: true }),
      check: async () => ({ authenticated: true }),
      onError: async () => ({}),
      getIdentity: async () => ({ login: 'ghopper' }),
    };
    renderPanel(['customers'], {
      authProvider,
      shell: { identityToUser: (identity) => ({ name: (identity as { login: string }).login }) },
    });
    expect(await screen.findByRole('button', { name: 'Open user menu (ghopper)' })).toBeTruthy();
  });

  it('extends and overrides the icon registry with the icons prop', () => {
    renderPanel(['customers'], {
      icons: { users: () => <svg data-testid="custom-users" /> },
    });
    const customersLink = within(nav()).getByRole('link', { name: 'Customers' });
    expect(within(customersLink).getByTestId('custom-users')).toBeTruthy();
    // Keys the override does not touch keep the default lucide icon.
    const ordersLink = within(nav()).getByRole('link', { name: 'Orders' });
    expect(ordersLink.querySelector('svg.lucide-shopping-cart')).not.toBeNull();
  });

  it('starts collapsed from the server-read cookie, and the prop wins over it', () => {
    const collapsedFromCookie = renderPanel(['customers'], {}, (node) => (
      <FilaSidebarStateProvider open={false}>{node}</FilaSidebarStateProvider>
    ));
    expect(sidebarState(collapsedFromCookie.container)).toBe('collapsed');
    collapsedFromCookie.unmount();

    const prop = renderPanel(['customers'], { defaultSidebarOpen: true }, (node) => (
      <FilaSidebarStateProvider open={false}>{node}</FilaSidebarStateProvider>
    ));
    expect(sidebarState(prop.container)).toBe('expanded');
    prop.unmount();

    expect(sidebarState(renderPanel(['customers']).container)).toBe('expanded');
  });

  it('keeps MinimalLayout available', () => {
    renderPanel(['customers'], { layout: MinimalLayout });
    expect(screen.getByRole('navigation', { name: 'Panel' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
  });

  it('applies shell options: homeLabel false, navigationGroups, navigation customizer, breadcrumbLabels', () => {
    const reports = defineResource('reports', {
      model: 'Report',
      schema: z.object({ id: z.number().int(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: { fields: [{ type: 'text', name: 'name' }] },
      navigation: { group: 'Analytics' },
    });
    renderPanel(['customers', '7', 'edit'], {
      resources: [orders, customers, reports],
      shell: {
        homeLabel: false,
        navigationGroups: ['Analytics', 'Shop'],
        navigation: (groups) => [
          ...groups,
          { label: 'Help', items: [{ label: 'Docs', href: '/docs' }] },
        ],
        breadcrumbLabels: { edit: 'Editar' },
      },
    });
    const links = within(nav()).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'Reports',
      'Customers',
      'Orders',
      'Docs',
    ]);
    expect(within(nav()).queryByRole('link', { name: 'Dashboard' })).toBeNull();
    expect(breadcrumbs()).toEqual(['Customers', '7', 'Editar']);
  });

  it('has no axe violations with authProvider, breadcrumbs, and portaled header actions', async () => {
    const authProvider: AuthProvider = {
      login: async () => ({ success: true }),
      logout: async () => ({ success: true }),
      check: async () => ({ authenticated: true }),
      onError: async () => ({}),
      getIdentity: async () => ({ id: 1, name: 'Grace Hopper', email: 'grace@example.com' }),
    };
    const { container } = renderPanel(['customers', '7', 'edit'], {
      authProvider,
      resourceViews: { customers: { edit: EditWithAction } },
    });
    await screen.findByRole('button', { name: 'Open user menu (Grace Hopper)' });
    const results = await axe.run(container as unknown as axe.ElementContext, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe('FilaSidebarState', () => {
  it('reads the cookie (true/false; anything else is unknown)', () => {
    const store = (value?: string) => ({
      get: (name: string) =>
        name === 'fila_sidebar_state' && value !== undefined ? { value } : undefined,
    });
    expect(readSidebarState(store('false'))).toBe(false);
    expect(readSidebarState(store('true'))).toBe(true);
    expect(readSidebarState(store('yes'))).toBeUndefined();
    expect(readSidebarState(store())).toBeUndefined();
  });

  it('reads cookies inside its own Suspense boundary and provides the state', async () => {
    const cookies = vi.fn(async () => ({ get: () => ({ value: 'false' }) }));
    const element = FilaSidebarState({ cookies, children: 'panel' });
    // The boundary cacheComponents needs: cookies() is never awaited outside it.
    expect(String(element.type)).toBe('Symbol(react.suspense)');
    expect(cookies).not.toHaveBeenCalled();
    const inner = element.props.children as {
      type: (props: unknown) => Promise<{ type: unknown; props: { open: unknown } }>;
      props: unknown;
    };
    const provided = await inner.type(inner.props);
    expect(provided.type).toBe(FilaSidebarStateProvider);
    expect(provided.props.open).toBe(false);
  });

  it('uses the same cookie name as the sidebar primitive', async () => {
    const { SIDEBAR_COOKIE_NAME } = await import('../ui/sidebar-context.ts');
    const { FILA_SIDEBAR_COOKIE } = await import('./sidebar-state.tsx');
    expect(FILA_SIDEBAR_COOKIE).toBe(SIDEBAR_COOKIE_NAME);
  });
});
