import { expect, type Page, type Request, test } from '@playwright/test';

/**
 * The generic panel at /admin (WP1.3): `FilaPanel` + `FilaPage` with the shared example resources
 * and the default views (the list is `ResourceTable`, WP1.5). It only reads fila_test and only relies
 * on "Ada Lovelace" (never modified by the other suites). Every resource is served by FilaModule's
 * generated controllers; the Playwright seed does not reset products nor users, so their test only
 * checks that the list loads.
 *
 * Next keeps visited pages mounted but hidden (cacheComponents/Activity): locators are role-based,
 * and hidden elements are not in the accessibility tree.
 */
test.describe.configure({ mode: 'serial' });

let browserErrors: string[] = [];
let apiRequests: Request[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  apiRequests = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    // Expected 404s (missing record) are logged as failed resources.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      browserErrors.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    // The panel's one `GET _me` per session (abilities, WP2.1) is not a page's data request.
    const url = request.url();
    if (url.includes('/api/admin/') && !url.includes('/api/admin/_me')) apiRequests.push(request);
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
});

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const customersTable = (page: Page) => page.getByRole('table', { name: 'Customers' });
const apiCalls = (path: RegExp) =>
  apiRequests.filter((request) => path.test(new URL(request.url()).pathname)).length;

test('home lists the resources and the layout links to them', async ({ page }) => {
  await page.goto('/admin');
  await expect(heading(page)).toHaveText('Dashboard');
  const main = page.getByRole('main');
  for (const name of ['Customers', 'Products', 'Orders', 'Users']) {
    await expect(main.getByRole('link', { name })).toBeVisible();
  }
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('link', { name: 'Customers' }).click();
  await expect(page).toHaveURL(/\/admin\/customers$/);
  await expect(nav.getByRole('link', { name: 'Customers' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('list shows real data from the API with one request, and paginates', async ({ page }) => {
  await page.goto('/admin/customers');
  await expect(heading(page)).toHaveText('Customers');
  await expect(
    customersTable(page).getByRole('link', { name: 'Ada Lovelace', exact: true }),
  ).toBeVisible();
  // F0 gate U1: one list request per page load (no duplicate, no retry).
  expect(apiCalls(/\/api\/admin\/customers$/)).toBe(1);
  // The resource's default sort is applied by the server (ResourceTable sends no `sort` for it).
  expect(new URL(apiRequests[0]?.url() ?? '').search).toBe('?page=1&perPage=25');

  const pagination = page.getByRole('navigation', { name: 'Pagination' });
  await expect(pagination).toContainText(/Showing 1–25 of \d+/);
  await expect(pagination).toContainText('Page 1 of 2');
  await pagination.getByRole('button', { name: 'Next page' }).click();
  await expect(pagination).toContainText('Page 2 of 2');
  await expect(pagination.getByRole('button', { name: 'Next page' })).toBeDisabled();
  expect(new URL(apiRequests.at(-1)?.url() ?? '').searchParams.get('page')).toBe('2');
});

test('client-side navigation resolves show, edit and create from the route params', async ({
  page,
}) => {
  await page.goto('/admin/customers');
  await customersTable(page).getByRole('link', { name: 'Ada Lovelace', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/customers\/\d+$/);
  const showUrl = page.url();
  const id = showUrl.split('/').at(-1);
  await expect(heading(page)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('main')).toContainText('ada@example.org');

  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await expect(page).toHaveURL(`${showUrl}/edit`);
  await expect(heading(page)).toHaveText('Edit Ada Lovelace');
  expect(id).toMatch(/^\d+$/);
  await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toHaveValue(
    'ada@example.org',
  );

  // Back to a page Next kept mounted (hidden): it must show its own view, not the current one.
  await page.goBack();
  await expect(page).toHaveURL(showUrl);
  await expect(heading(page)).toHaveText('Ada Lovelace');
  await expect(heading(page)).toHaveCount(1);

  await page.getByRole('link', { name: 'Back to customers' }).click();
  await page.getByRole('link', { name: 'New customer' }).click();
  await expect(page).toHaveURL(/\/admin\/customers\/create$/);
  await expect(heading(page)).toHaveText('Create customer');
});

test('a missing record shows an error state after a single request (no 4xx retries)', async ({
  page,
}) => {
  await page.goto('/admin/customers/999999');
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toContainText('Customer not found');
  await page.waitForTimeout(1500); // a retry would come after ~1 s
  expect(apiCalls(/\/api\/admin\/customers\/999999$/)).toBe(1);

  await page.goto('/admin/customers/999999/edit');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Customer not found');
});

test('unknown routes and malformed ids are not found, without calling the API', async ({
  page,
}) => {
  for (const path of [
    '/admin/nope',
    '/admin/customers/abc',
    '/admin/customers/007',
    '/admin/customers/1/delete',
    '/admin/customers/1/edit/more',
  ]) {
    await page.goto(path);
    await expect(heading(page), path).toHaveText('Page not found');
  }
  expect(apiRequests).toEqual([]);
  await page.getByRole('link', { name: 'Back to customers' }).click();
  await expect(heading(page)).toHaveText('Customers');
});

test('products, orders and users load from the generated FilaModule endpoints', async ({
  page,
}) => {
  for (const [path, name] of [
    ['/admin/products', 'Products'],
    ['/admin/orders', 'Orders'],
    ['/admin/users', 'Users'],
  ] as const) {
    const response = page.waitForResponse(
      (res) => new URL(res.url()).pathname === `/api/admin/${path.split('/').at(-1)}`,
    );
    await page.goto(path);
    await expect(heading(page)).toHaveText(name);
    expect((await response).status()).toBe(200);
    // fila_test may have no products/orders: the table or its empty state, never an error.
    await expect(
      page.getByRole('table', { name }).or(page.getByText(`No ${name.toLowerCase()} yet`)),
    ).toBeVisible();
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  }
});
