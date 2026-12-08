// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Sidebar,
  SidebarContent,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '../index.ts';

// useIsMobile() reads window.innerWidth (< 1024 → mobile, WP2.11) after mount.
function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
}

function CloseOnNavigate({ href, children }: { href: string; children: string }) {
  const { setOpenMobile } = useSidebar();
  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        setOpenMobile(false);
      }}
    >
      {children}
    </a>
  );
}

function Shell({
  onOpenChange,
  defaultOpen,
  mobileTitle,
  children,
}: {
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  mobileTitle?: string;
  children?: React.ReactNode;
}) {
  return (
    <SidebarProvider defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      <Sidebar collapsible="icon" mobileTitle={mobileTitle}>
        <SidebarContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                render={<CloseOnNavigate href="/orders">Orders</CloseOnNavigate>}
              />
            </SidebarMenuItem>
            {children}
          </SidebarMenu>
        </SidebarContent>
      </Sidebar>
      <SidebarInset>
        <SidebarTrigger label="Toggle navigation" />
        <textarea aria-label="Notes" />
      </SidebarInset>
    </SidebarProvider>
  );
}

const desktopSidebar = (container: HTMLElement) =>
  container.querySelector('aside[data-slot="sidebar"]') as HTMLElement;

let cookieWrites: string[];
beforeEach(() => {
  setViewport(1024);
  cookieWrites = [];
  const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  vi.spyOn(document, 'cookie', 'set').mockImplementation((value: string) => {
    cookieWrites.push(value);
    descriptor?.set?.call(document, value);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  setViewport(1024);
});

describe('Sidebar on mobile (sheet)', () => {
  it('opens as a named dialog, moves focus into it, closes on Escape and returns focus', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Shell mobileTitle="Navigation" />);
    const trigger = await screen.findByRole('button', { name: 'Toggle navigation' });
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(within(dialog).getByRole('link', { name: 'Orders' })).toBeTruthy();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('closes when a link calls setOpenMobile(false) (navigation)', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Shell />);
    await user.click(await screen.findByRole('button', { name: 'Toggle navigation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sidebar' });
    await user.click(within(dialog).getByRole('link', { name: 'Orders' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Ctrl+B toggles the sheet, not the desktop state', async () => {
    setViewport(390);
    const onOpenChange = vi.fn();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Shell onOpenChange={onOpenChange} />);
    await screen.findByRole('button', { name: 'Toggle navigation' });
    await user.keyboard('{Control>}b{/Control}');
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('Sidebar keyboard shortcut (Ctrl/⌘+B)', () => {
  it('toggles the desktop sidebar with Ctrl+B and ⌘+B, and prevents the default', async () => {
    const user = userEvent.setup();
    const { container } = render(<Shell />);
    const aside = desktopSidebar(container);
    expect(aside.dataset.state).toBe('expanded');

    await user.keyboard('{Control>}b{/Control}');
    expect(aside.dataset.state).toBe('collapsed');
    expect(aside.dataset.collapsible).toBe('icon');
    await user.keyboard('{Meta>}b{/Meta}');
    expect(aside.dataset.state).toBe('expanded');

    const event = new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
  });

  it('works with CapsLock (key "B") and ignores Ctrl+Alt+B and Ctrl+Shift+B (review N2)', () => {
    const { container } = render(<Shell />);
    const aside = desktopSidebar(container);
    const press = (init: KeyboardEventInit) =>
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, ...init }));
      });
    press({ key: 'b', altKey: true });
    press({ key: 'B', shiftKey: true });
    expect(aside.dataset.state).toBe('expanded');
    press({ key: 'B' });
    expect(aside.dataset.state).toBe('collapsed');
  });

  it('is ignored while typing in a field and when another handler already took the key', async () => {
    const user = userEvent.setup();
    const { container } = render(<Shell />);
    const aside = desktopSidebar(container);
    await user.click(screen.getByRole('textbox', { name: 'Notes' }));
    await user.keyboard('{Control>}b{/Control}');
    expect(aside.dataset.state).toBe('expanded');

    const handled = new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, cancelable: true });
    handled.preventDefault();
    act(() => {
      window.dispatchEvent(handled);
    });
    expect(aside.dataset.state).toBe('expanded');
  });

  it('removes its listener on unmount', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const onOpenChange = vi.fn();
    const { unmount } = render(<Shell onOpenChange={onOpenChange} />);
    const keydown = add.mock.calls.filter(([type]) => type === 'keydown').map(([, fn]) => fn);
    expect(keydown.length).toBeGreaterThan(0);

    unmount();
    const removed = remove.mock.calls.filter(([type]) => type === 'keydown').map(([, fn]) => fn);
    for (const listener of keydown) expect(removed).toContain(listener);
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('Sidebar state cookie', () => {
  it('writes fila_sidebar_state (path=/, 7 days) on every desktop toggle', async () => {
    const user = userEvent.setup();
    render(<Shell />);
    expect(cookieWrites).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Toggle navigation' }));
    await user.click(screen.getByRole('button', { name: 'Toggle navigation' }));
    expect(cookieWrites).toEqual([
      `fila_sidebar_state=false; path=/; max-age=${60 * 60 * 24 * 7}`,
      `fila_sidebar_state=true; path=/; max-age=${60 * 60 * 24 * 7}`,
    ]);
    expect(document.cookie).toContain('fila_sidebar_state=true');
  });

  it('does not write it for the mobile sheet', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Shell />);
    await user.click(await screen.findByRole('button', { name: 'Toggle navigation' }));
    await screen.findByRole('dialog');
    expect(cookieWrites).toEqual([]);
  });
});

describe('Sidebar collapsed to icons', () => {
  // The pattern AdminNav uses for an item with children when the sidebar is an icon rail.
  const catalog = (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger render={<SidebarMenuButton tooltip="Catalog" />}>
          <span>Catalog</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start">
          <DropdownMenuItem>Products</DropdownMenuItem>
          <DropdownMenuItem>Categories</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );

  it('opens the children in a dropdown next to the icon, navigable by keyboard', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { container } = render(<Shell defaultOpen={false}>{catalog}</Shell>);
    expect(desktopSidebar(container).dataset.collapsible).toBe('icon');

    const trigger = screen.getByRole('button', { name: 'Catalog' });
    expect(trigger.dataset.sidebar).toBe('menu-button');
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    await user.click(trigger);
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Products', 'Categories']);

    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/Products|Categories/));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('SidebarMenuSkeleton', () => {
  it('hydrates without a mismatch (deterministic width, not Math.random)', async () => {
    const ui = (
      <div>
        <SidebarMenuSkeleton showIcon />
        <SidebarMenuSkeleton />
      </div>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(ui);
    document.body.append(container);
    const errors: unknown[] = [];
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = await act(async () =>
      hydrateRoot(container, ui, { onRecoverableError: (error) => errors.push(error) }),
    );
    expect(errors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    const widths = [
      ...container.querySelectorAll<HTMLElement>('[data-sidebar="menu-skeleton-text"]'),
    ].map((el) => el.style.getPropertyValue('--skeleton-width'));
    for (const width of widths) expect(width).toMatch(/^(5\d|6\d|7\d|8\d)%$/);
    act(() => root.unmount());
    container.remove();
  });
});
