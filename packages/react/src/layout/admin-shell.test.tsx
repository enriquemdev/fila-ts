// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { ThemeProvider } from 'next-themes';
import { describe, expect, it, vi } from 'vitest';
import { AdminShell, type AdminShellProps, type ShellLinkProps } from '../index.ts';

const navigation: AdminShellProps['navigation'] = [
  { items: [{ label: 'Dashboard', href: '/admin', icon: <svg aria-hidden /> }] },
  {
    label: 'Shop',
    items: [
      { label: 'Orders', href: '/admin/orders', badge: { content: 12, label: '12 pending' } },
      { label: 'Customers', href: '/admin/customers' },
    ],
  },
  { label: 'Settings', defaultOpen: false, items: [{ label: 'Users', href: '/admin/users' }] },
];

function TestLink({ href, children, ...props }: ShellLinkProps) {
  return (
    <a href={href} data-test-link {...props}>
      {children}
    </a>
  );
}

function renderShell(props: Partial<AdminShellProps> = {}) {
  return render(
    <ThemeProvider attribute="class">
      <AdminShell
        brand={{ name: 'Acme', description: 'Admin', href: '/admin' }}
        navigation={navigation}
        currentPath="/admin/orders/3/edit"
        breadcrumbs={[
          { label: 'Orders', href: '/admin/orders' },
          { label: '#3', href: '/admin/orders/3' },
          { label: 'Edit' },
        ]}
        user={{ name: 'Ada Lovelace', email: 'ada@example.com' }}
        {...props}
      >
        <h1>Edit order</h1>
      </AdminShell>
    </ThemeProvider>,
  );
}

describe('AdminShell', () => {
  it('renders brand, grouped navigation and marks the best-matching item as current', () => {
    renderShell();
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    const orders = within(nav).getByRole('link', { name: /Orders/ });
    expect(orders.getAttribute('aria-current')).toBe('page');
    expect(orders.getAttribute('data-active')).not.toBeNull();
    expect(within(nav).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBe(
      null,
    );
    // The badge is announced through the link name, the visual badge is hidden from AT.
    expect(orders.textContent).toContain('(12 pending)');
    expect(screen.getByRole('link', { name: /Acme/ }).getAttribute('href')).toBe('/admin');
  });

  it('collapses labeled groups and honours defaultOpen', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderShell();
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(nav).queryByRole('link', { name: 'Users' })).toBeNull();

    const shop = within(nav).getByRole('button', { name: 'Shop' });
    expect(shop.getAttribute('aria-expanded')).toBe('true');
    await user.click(shop);
    expect(shop.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(within(nav).queryByRole('link', { name: 'Customers' })).toBeNull());

    await user.click(within(nav).getByRole('button', { name: 'Settings' }));
    expect(within(nav).getByRole('link', { name: 'Users' })).toBeTruthy();
  });

  it('toggles the desktop sidebar from the header trigger', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSidebarOpenChange = vi.fn();
    const { container } = renderShell({ onSidebarOpenChange });
    const sidebar = container.querySelector('[data-slot="sidebar"][data-state]');
    expect(sidebar?.getAttribute('data-state')).toBe('expanded');

    await user.click(screen.getAllByRole('button', { name: 'Toggle sidebar' })[0] as HTMLElement);
    expect(onSidebarOpenChange).toHaveBeenCalledWith(false);
    // A listener alone does not make it controlled: the sidebar really collapses (review B1).
    expect(sidebar?.getAttribute('data-state')).toBe('collapsed');
    await user.click(screen.getAllByRole('button', { name: 'Toggle sidebar' })[0] as HTMLElement);
    expect(sidebar?.getAttribute('data-state')).toBe('expanded');
  });

  it('stays where the host puts it when controlled with sidebarOpen', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSidebarOpenChange = vi.fn();
    const { container } = renderShell({ sidebarOpen: true, onSidebarOpenChange });
    const sidebar = container.querySelector('[data-slot="sidebar"][data-state]');
    await user.click(screen.getAllByRole('button', { name: 'Toggle sidebar' })[0] as HTMLElement);
    expect(onSidebarOpenChange).toHaveBeenCalledWith(false);
    expect(sidebar?.getAttribute('data-state')).toBe('expanded');
  });

  it('keeps every group open when collapsed to icons (labels are hidden)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderShell();
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(nav).queryByRole('link', { name: 'Users' })).toBeNull();
    await user.click(screen.getAllByRole('button', { name: 'Toggle sidebar' })[0] as HTMLElement);
    expect(within(nav).getByRole('link', { name: 'Users' })).toBeTruthy();
  });

  it('renders breadcrumbs with the injected link component, the last one as current page', () => {
    renderShell({ linkComponent: TestLink });
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    const links = within(crumbs).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Orders', '#3']);
    expect(links.every((link) => link.hasAttribute('data-test-link'))).toBe(true);
    expect(within(crumbs).getByText('Edit').getAttribute('aria-current')).toBe('page');
  });

  it('opens the user menu and signs out', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSignOut = vi.fn();
    const onSelect = vi.fn();
    renderShell({
      onSignOut,
      userMenuItems: [
        { label: 'Profile', href: '/admin/profile' },
        { label: 'Audit log', onSelect },
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Open user menu (Ada Lovelace)' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('ada@example.com')).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Profile' }).getAttribute('href')).toBe(
      '/admin/profile',
    );
    await user.click(within(menu).getByRole('menuitem', { name: 'Audit log' }));
    expect(onSelect).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'Open user menu (Ada Lovelace)' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('has a skip link to the main landmark and custom labels', () => {
    renderShell({ labels: { skipToContent: 'Saltar al contenido', navigation: 'Navegación' } });
    const skip = screen.getByRole('link', { name: 'Saltar al contenido' });
    const main = screen.getByRole('main');
    expect(skip.getAttribute('href')).toBe(`#${main.id}`);
    expect(within(main).getByRole('heading', { name: 'Edit order' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Navegación' })).toBeTruthy();
    // The header (breadcrumbs, menus) is outside <main>.
    expect(within(main).queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  });

  it('hides the theme toggle and the user menu when asked', () => {
    renderShell({ themeToggle: false, user: undefined });
    expect(screen.queryByRole('button', { name: /Switch to/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /user menu/ })).toBeNull();
  });

  it('has no axe violations', async () => {
    const { container } = renderShell();
    const results = await axe.run(container as unknown as axe.ElementContext, {
      // Colors are not computed by jsdom; contrast is checked in the Playwright run.
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
