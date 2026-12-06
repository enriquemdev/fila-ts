import { expect, type Page, test } from '@playwright/test';

/**
 * The panel shell at /admin (WP1.3b): `FilaPanel`'s default layout (`PanelLayout` on `AdminShell`),
 * navigation from the resources' `navigation` metadata, the sidebar state read from its cookie on
 * the server, and breadcrumbs published by the visible page. Read-only against fila_test; relies on
 * "Ada Lovelace" only.
 */
test.describe.configure({ mode: 'serial' });

let browserErrors: string[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    // Expected 4xx responses are logged by Chrome as failed resources.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      browserErrors.push(`console.error: ${message.text()}`);
    }
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
});

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });
const breadcrumbs = (page: Page) =>
  page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem');
const sidebar = (page: Page) => page.locator('[data-slot="sidebar"][data-state]');
const current = (page: Page) => nav(page).locator('a[aria-current="page"]');

test('the shell shows the resources navigation, grouped, sorted and with icons', async ({
  page,
}) => {
  await page.goto('/admin');
  await expect(page.getByRole('link', { name: /fila-ts/ }).first()).toHaveAttribute(
    'href',
    '/admin',
  );
  const links = nav(page).getByRole('link');
  await expect(links).toHaveText(['Dashboard', 'Customers', 'Products', 'Orders', 'Users']);
  await expect(nav(page).getByRole('button', { name: 'Shop' })).toBeVisible();
  await expect(nav(page).getByRole('button', { name: 'Settings' })).toBeVisible();
  for (const [name, icon] of [
    ['Customers', 'lucide-users'],
    ['Products', 'lucide-package'],
    ['Orders', 'lucide-shopping-cart'],
    ['Users', 'lucide-user'],
  ]) {
    await expect(nav(page).getByRole('link', { name }).locator(`svg.${icon}`)).toHaveCount(1);
  }
  // No authProvider in the example: no user menu. The theme menu is there.
  await expect(page.getByRole('button', { name: /Open user menu/ })).toHaveCount(0);
  await expect(page.getByRole('banner').getByRole('button', { name: /theme/i })).toBeVisible();
});

test('the theme menu switches the page to dark and back (WP1.7 review I1)', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/admin');
  const html = page.locator('html');
  const menu = page.getByRole('banner').getByRole('button', { name: 'Change theme' });
  await expect(html).not.toHaveClass(/\bdark\b/);
  await menu.click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(html).toHaveClass(/\bdark\b/);
  // A radio item keeps the menu open: pick Light from the same menu.
  await page.getByRole('menuitemradio', { name: 'Light' }).click();
  await expect(html).not.toHaveClass(/\bdark\b/);
});

test('a record that does not exist shows not-found with no Edit action (WP1.7 review I1)', async ({
  page,
}) => {
  await page.goto('/admin/customers/999999');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Customer not found');
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);

  // The same view shows Edit once the record exists.
  await page.goto('/admin/customers');
  await page
    .getByRole('table', { name: 'Customers' })
    .getByRole('link', { name: 'Ada Lovelace', exact: true })
    .click();
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(1);
});

test('the active item follows client-side navigation', async ({ page }) => {
  await page.goto('/admin');
  await expect(current(page)).toHaveText('Dashboard');
  await nav(page).getByRole('link', { name: 'Customers' }).click();
  await expect(page).toHaveURL(/\/admin\/customers$/);
  await expect(current(page)).toHaveText('Customers');
  await expect(breadcrumbs(page)).toHaveText(['Customers']);

  // A record page keeps its resource active.
  await page
    .getByRole('table', { name: 'Customers' })
    .getByRole('link', { name: 'Ada Lovelace', exact: true })
    .click();
  await expect(page).toHaveURL(/\/admin\/customers\/\d+$/);
  await expect(current(page)).toHaveText('Customers');

  await nav(page).getByRole('link', { name: 'Orders' }).click();
  await expect(page).toHaveURL(/\/admin\/orders$/);
  await expect(current(page)).toHaveText('Orders');
  await expect(breadcrumbs(page)).toHaveText(['Orders']);
});

test('a collapsed sidebar stays collapsed after a reload, from the first paint', async ({
  page,
}) => {
  // Records the sidebar's data-state as the HTML parser inserts it, before any script runs.
  await page.addInitScript(() => {
    const record = window as unknown as { __firstSidebarState?: string | null };
    new MutationObserver((_, observer) => {
      const element = document.querySelector('[data-slot="sidebar"][data-state]');
      if (element && record.__firstSidebarState === undefined) {
        record.__firstSidebarState = element.getAttribute('data-state');
        observer.disconnect();
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const firstPaintState = () =>
    page.evaluate(
      () => (window as unknown as { __firstSidebarState?: string }).__firstSidebarState,
    );

  await page.goto('/admin/customers');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  await page.getByRole('banner').getByRole('button', { name: 'Toggle sidebar' }).click();
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
  expect((await page.context().cookies()).find((c) => c.name === 'fila_sidebar_state')?.value).toBe(
    'false',
  );

  await page.reload();
  expect(await firstPaintState()).toBe('collapsed');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
  // The server HTML itself is collapsed (no client-side correction).
  const html = await (await page.request.get('/admin/customers')).text();
  expect(html).toMatch(
    /data-state="collapsed"[^>]*data-slot="sidebar"|data-slot="sidebar"[^>]*data-state="collapsed"/,
  );

  // Expand again: the next reload is expanded from the first paint.
  await page.getByRole('banner').getByRole('button', { name: 'Toggle sidebar' }).click();
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  await page.reload();
  expect(await firstPaintState()).toBe('expanded');

  // A hostile/malformed cookie value falls back to expanded without crashing.
  await page.context().addCookies([
    {
      name: 'fila_sidebar_state',
      value: '"><script>alert(1)</script>',
      url: page.url(),
    },
  ]);
  await page.reload();
  expect(await firstPaintState()).toBe('expanded');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
});

test('the edit page breadcrumb names the record, and back/forward keep the right one', async ({
  page,
}) => {
  await page.goto('/admin/customers');
  await page
    .getByRole('table', { name: 'Customers' })
    .getByRole('link', { name: 'Ada Lovelace', exact: true })
    .click();
  await expect(page).toHaveURL(/\/admin\/customers\/\d+$/);
  const showUrl = page.url();
  await expect(breadcrumbs(page)).toHaveText(['Customers', 'Ada Lovelace']);

  await page.getByRole('main').getByRole('link', { name: 'Edit', exact: true }).click();
  await expect(page).toHaveURL(`${showUrl}/edit`);
  await expect(breadcrumbs(page)).toHaveText(['Customers', 'Ada Lovelace', 'Edit']);
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs.getByRole('link', { name: 'Ada Lovelace' })).toHaveAttribute(
    'href',
    new URL(showUrl).pathname,
  );

  // Back to the show page Next kept mounted (hidden): its breadcrumbs, not the edit page's.
  await page.goBack();
  await expect(page).toHaveURL(showUrl);
  await expect(breadcrumbs(page)).toHaveText(['Customers', 'Ada Lovelace']);
  await page.goForward();
  await expect(page).toHaveURL(`${showUrl}/edit`);
  await expect(breadcrumbs(page)).toHaveText(['Customers', 'Ada Lovelace', 'Edit']);
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/customers$/);
  await expect(breadcrumbs(page)).toHaveText(['Customers']);

  // A full load of the edit page: server HTML already has breadcrumbs with the id, then client loads the title.
  const id = new URL(showUrl).pathname.split('/').at(-1) ?? '';
  const editHtml = await (await page.request.get(`${showUrl}/edit`)).text();
  const ssrNav =
    /<nav[^>]*aria-label="Breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(editHtml)?.[1] ?? '';
  const ssrCrumbs = [
    ...ssrNav.matchAll(/<li[^>]*data-slot="breadcrumb-item"[^>]*>([\s\S]*?)<\/li>/g),
  ].map((match) => (match[1] ?? '').replace(/<[^>]+>/g, ''));
  expect(ssrCrumbs).toEqual(['Customers', id, 'Edit']);

  await page.goto(`${showUrl}/edit`);
  await expect(breadcrumbs(page)).toHaveText(['Customers', 'Ada Lovelace', 'Edit']);

  // Breadcrumb links navigate.
  await crumbs.getByRole('link', { name: 'Customers' }).click();
  await expect(page).toHaveURL(/\/admin\/customers$/);
  await expect(breadcrumbs(page)).toHaveText(['Customers']);

  // A 404 route never highlights Dashboard as current, and still shows its "Not found" breadcrumb.
  await page.goto('/admin/nope');
  await expect(current(page)).toHaveCount(0);
  await expect(breadcrumbs(page)).toHaveText(['Not found']);
});
