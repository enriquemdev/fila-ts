import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

/**
 * ResourceTable (WP1.5), the default list view of the panel at /admin, against the real API.
 *
 * The Playwright seed resets customers and orders only, so this suite creates its own products,
 * customers and orders through the API, all tagged with a per-run token, and scopes every
 * assertion to them with the table's search. It runs in UTC so "today" in the date picker is the
 * UTC day the API stamps on new records.
 */
test.describe.configure({ mode: 'serial' });
test.use({ timezoneId: 'UTC' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `T15${RUN}`;

const axeSource = readFileSync(
  createRequire(new URL('../../../packages/react/package.json', import.meta.url)).resolve(
    'axe-core/axe.min.js',
  ),
  'utf8',
);

let browserErrors: string[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    // 4xx/5xx responses (the 409 and the mocked 500 below) are logged as failed resources.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      browserErrors.push(`console.error: ${message.text()}`);
    }
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
});

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${API_URL}/${path}`, { data });
  expect(response.status(), `POST ${path}: ${await response.text()}`).toBeLessThan(300);
  return (await response.json()) as T;
}

interface Created {
  id: number;
}

let productIds: number[] = [];
let customerIds: number[] = [];

test.beforeAll(async ({ request }) => {
  // 12 products: stock 0…11 (two out of stock is enough for the select filter), every third inactive.
  productIds = [];
  for (let i = 0; i < 12; i++) {
    const n = String(i + 1).padStart(2, '0');
    const product = await post<Created>(request, 'products', {
      name: `${TAG} Widget ${n}`,
      sku: `${TAG}-${n}`,
      price: `${10 + i}.50`,
      stock: i === 0 ? 0 : i * 3,
      active: i % 3 !== 2,
    });
    productIds.push(product.id);
  }
  // Two customers: one with an order (in use), one without.
  customerIds = [];
  for (const who of ['Busy', 'Idle']) {
    const customer = await post<Created>(request, 'customers', {
      name: `${TAG} ${who}`,
      email: `${who.toLowerCase()}.${RUN.toLowerCase()}@example.test`,
    });
    customerIds.push(customer.id);
  }
  await post(request, 'orders', {
    reference: `${TAG}-ORD`,
    customerId: customerIds[0],
    total: '99.90',
    status: 'processing',
  });
});

const table = (page: Page, name: string) => page.getByRole('table', { name });
const pagination = (page: Page) => page.getByRole('navigation', { name: 'Pagination' });
const rows = (page: Page, name: string) => table(page, name).locator('tbody tr');

async function searchFor(page: Page, label: string, text: string) {
  const box = page.getByRole('searchbox', { name: label });
  await box.fill(text);
  return box;
}

test('search is debounced, keeps focus and lands in the URL', async ({ page }) => {
  await page.goto('/admin/products');
  const box = await searchFor(page, 'Search products', TAG);
  await expect(page).toHaveURL(new RegExp(`search=${TAG}`));
  await expect(pagination(page)).toContainText('Showing 1–10 of 12');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(TAG);

  // Reload: the state comes back from the URL.
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Search products' })).toHaveValue(TAG);
  await expect(pagination(page)).toContainText('Showing 1–10 of 12');
});

test('sorts by a column: asc, desc, then back to the default', async ({ page }) => {
  await page.goto(`/admin/products?search=${TAG}`);
  const stockHeader = table(page, 'Products').getByRole('columnheader', { name: 'Stock' });
  const firstName = () => rows(page, 'Products').first().getByRole('link').first();

  await stockHeader.getByRole('button').click();
  await expect(stockHeader).toHaveAttribute('aria-sort', 'ascending');
  await expect(page).toHaveURL(/sort=stock/);
  await expect(firstName()).toHaveText(`${TAG} Widget 01`);

  await stockHeader.getByRole('button').click();
  await expect(stockHeader).toHaveAttribute('aria-sort', 'descending');
  await expect(page).toHaveURL(/sort=-stock/);
  await expect(firstName()).toHaveText(`${TAG} Widget 12`);

  await stockHeader.getByRole('button').click();
  await expect(stockHeader).toHaveAttribute('aria-sort', 'none');
  await expect(page).not.toHaveURL(/sort=/);
  // Default sort (name asc) is shown on its column.
  await expect(table(page, 'Products').getByRole('columnheader', { name: 'Name' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
});

test('a column that sorts descending by default goes asc, then back to the default (WP1.5 review I5)', async ({
  page,
}) => {
  await page.goto('/admin/orders');
  const created = table(page, 'Orders').getByRole('columnheader', { name: 'Created' });
  await expect(created).toHaveAttribute('aria-sort', 'descending');

  await created.getByRole('button').click();
  await expect(created).toHaveAttribute('aria-sort', 'ascending');
  await expect(page).toHaveURL(/sort=createdAt/);

  // Back to the default in one click: no `?sort=-createdAt`, no extra request.
  await created.getByRole('button').click();
  await expect(created).toHaveAttribute('aria-sort', 'descending');
  await expect(page).not.toHaveURL(/sort=/);
});

test('filters: ternary, select and text, then reset', async ({ page }) => {
  await page.goto(`/admin/products?search=${TAG}`);
  await page.getByRole('combobox', { name: 'Active' }).click();
  await page.getByRole('option', { name: 'Inactive' }).click();
  await expect(pagination(page)).toContainText('of 4');
  await expect(page).toHaveURL(/filters=/);

  await page.getByRole('combobox', { name: 'Stock' }).click();
  await page.getByRole('option', { name: 'Out of stock' }).click();
  // Widget 01 is the only one out of stock, and it is active: no inactive product left.
  await expect(page.getByText('No products found')).toBeVisible();

  await page.getByRole('button', { name: 'Reset filters' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search products' })).toHaveValue('');
  await searchFor(page, 'Search products', TAG);
  await page.getByRole('textbox', { name: 'SKU' }).fill(`${TAG}-1`);
  // SKU starts with "<tag>-1": 10, 11, 12.
  await expect(pagination(page)).toContainText('Showing 1–3 of 3');
});

test('paginates, changes the page size and clamps it from the URL', async ({ page }) => {
  await page.goto(`/admin/products?search=${TAG}`);
  await expect(pagination(page)).toContainText('Showing 1–10 of 12');
  const listRequests: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/admin/products') listRequests.push(r.url());
  });
  await pagination(page).getByRole('button', { name: 'Next page' }).click();
  await expect(pagination(page)).toContainText('Showing 11–12 of 12');
  await expect(page).toHaveURL(/page=2/);
  // One request per change: the URL catching up with the state does not refetch.
  await page.waitForTimeout(500);
  expect(listRequests).toHaveLength(1);
  await expect(rows(page, 'Products')).toHaveCount(2);

  // A new page size goes back to page 1.
  await pagination(page).getByRole('combobox', { name: 'Rows per page' }).click();
  await page.getByRole('option', { name: '25' }).click();
  await expect(pagination(page)).toContainText('Showing 1–12 of 12');
  await expect(page).not.toHaveURL(/page=2/);

  // Review WP1.3 I2: perPage above MAX_PER_PAGE is clamped, in the request and in the URL.
  const request = page.waitForRequest((r) => r.url().includes('/api/admin/products?'));
  await page.goto(`/admin/products?perPage=500&search=${TAG}`);
  expect(new URL((await request).url()).searchParams.get('perPage')).toBe('100');
  await expect(page).toHaveURL(/perPage=100/);
  await expect(pagination(page).getByRole('combobox', { name: 'Rows per page' })).toContainText(
    '100',
  );
});

test('selection resets when the query changes', async ({ page }) => {
  await page.goto(`/admin/products?search=${TAG}`);
  await page.getByRole('checkbox', { name: `Select ${TAG} Widget 01` }).click();
  const bar = page.getByRole('region', { name: 'Bulk actions' });
  await expect(bar).toContainText('1 selected');
  await pagination(page).getByRole('button', { name: 'Next page' }).click();
  await expect(bar).toHaveCount(0);
  await pagination(page).getByRole('button', { name: 'Previous page' }).click();
  await expect(page.getByRole('checkbox', { name: `Select ${TAG} Widget 01` })).not.toBeChecked();
});

test('row delete asks for confirmation', async ({ page }) => {
  await page.goto(`/admin/products?search=${TAG}`);
  await page.getByRole('button', { name: `Delete ${TAG} Widget 10` }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(`Delete ${TAG} Widget 10?`);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(pagination(page)).toContainText('of 12');

  await page.getByRole('button', { name: `Delete ${TAG} Widget 10` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Product deleted')).toBeVisible();
  await expect(pagination(page)).toContainText('of 11');
});

test('bulk delete removes the selected rows and reports the count', async ({ page }) => {
  await page.goto(`/admin/products?search=${TAG}`);
  for (const n of ['01', '02']) {
    await page.getByRole('checkbox', { name: `Select ${TAG} Widget ${n}` }).click();
  }
  const bar = page.getByRole('region', { name: 'Bulk actions' });
  await expect(bar).toContainText('2 selected');
  await bar.getByRole('button', { name: 'Delete selected' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete 2 products' }).click();
  await expect(page.getByText('Deleted 2 products')).toBeVisible();
  await expect(pagination(page)).toContainText('of 9');
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole('link', { name: `${TAG} Widget 01` })).toHaveCount(0);
});

test('bulk force delete of a soft-deleted record in use: 409, nothing permanently deleted', async ({
  page,
}) => {
  await page.goto(`/admin/customers?search=${TAG}`);
  await expect(pagination(page)).toContainText('of 2');
  // Soft delete both customers first (succeeds even when orders reference one of them, §18.3).
  await page.getByRole('checkbox', { name: 'Select all rows on this page' }).click();
  await page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: 'Delete selected' })
    .click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete 2 customers' }).click();
  await expect(page.getByText('Deleted 2 customers')).toBeVisible();

  // Switch to Only trashed and try bulk Force delete → 409 (in use), both remain in trash.
  await page.getByRole('combobox', { name: /Trash/i }).click();
  await page.getByRole('option', { name: 'Only trashed' }).click();
  await expect(pagination(page)).toContainText('of 2');
  await page.getByRole('checkbox', { name: 'Select all rows on this page' }).click();
  await page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: 'Force delete' })
    .click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByText(/Could not run "Force delete"/)).toBeVisible();
  await expect(pagination(page)).toContainText('of 2');

  // Restore both so the following filter tests see them active again.
  await page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: 'Restore' })
    .click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Restore: done')).toBeVisible();
});

test('date range and relation filters', async ({ page }) => {
  // Customers created today: the per-run ones and the seed's "Recent" ones, not the old ones.
  await page.goto('/admin/customers');
  await page.getByRole('search').getByRole('button', { name: 'Created' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Today/ })
    .click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/between/);
  const customers = table(page, 'Customers');
  await expect(customers.getByRole('link', { name: `${TAG} Busy`, exact: true })).toBeVisible();
  await expect(customers.getByRole('link', { name: 'Ada Lovelace', exact: true })).toHaveCount(0);

  // Orders by customer (options/:relation search) and by status.
  await page.goto('/admin/orders');
  await page.getByRole('search').getByRole('button', { name: 'Customer' }).click();
  const popup = page.getByRole('dialog', { name: 'Customer' });
  await popup.getByRole('searchbox').fill(`${TAG} Busy`);
  await popup.getByRole('checkbox', { name: `${TAG} Busy` }).click();
  await page.keyboard.press('Escape');
  const orders = table(page, 'Orders');
  await expect(orders.getByRole('link', { name: `${TAG}-ORD`, exact: true })).toBeVisible();
  await expect(pagination(page)).toContainText('Showing 1–1 of 1');

  // From the URL: the label of the selected customer is resolved with `options?ids=`.
  await page.reload();
  await expect(page.getByRole('search').getByRole('button', { name: /Customer/ })).toContainText(
    `${TAG} Busy`,
  );
  await page
    .getByRole('search')
    .getByRole('button', { name: /Status/ })
    .click();
  await page
    .getByRole('dialog', { name: 'Status' })
    .getByRole('checkbox', { name: 'Pending' })
    .click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('No orders found')).toBeVisible();
});

test('bounds relation filter at 100 selections and drops oversized ?filters= URLs without 400 (Gate F1 Gemini I4)', async ({
  page,
}) => {
  // 1. RelationFilter at MAX_IN_VALUES (100): valid 200 GET, shows limit feedback and disables new options.
  const hundredIds = Array.from({ length: 100 }, (_, i) => 900_001 + i);
  const filters = encodeURIComponent(
    JSON.stringify([{ field: 'customerId', operator: 'in', value: hundredIds }]),
  );
  const ordersResPromise = page.waitForResponse(
    (res) => new URL(res.url()).pathname === '/api/admin/orders',
  );
  await page.goto(`/admin/orders?filters=${filters}`);
  expect((await ordersResPromise).status()).toBe(200);

  await page
    .getByRole('search')
    .getByRole('button', { name: /Customer/ })
    .click();
  const popup = page.getByRole('dialog', { name: 'Customer' });
  await expect(popup.getByRole('status')).toContainText('Maximum of 100 selections reached.');
  await popup.getByRole('searchbox').fill(`${TAG} Idle`);
  await expect(popup.getByRole('checkbox', { name: `${TAG} Idle` })).toBeDisabled();
  await page.keyboard.press('Escape');

  // 2. ?filters= exceeding MAX_FILTERS_PARAM_LENGTH (10 000 chars): dropped client-side, API returns 200.
  const oversized = encodeURIComponent(
    JSON.stringify([{ field: 'sku', operator: 'startswith', value: 'a'.repeat(10_001) }]),
  );
  const productsResPromise = page.waitForResponse(
    (res) => new URL(res.url()).pathname === '/api/admin/products',
  );
  await page.goto(`/admin/products?filters=${oversized}`);
  expect((await productsResPromise).status()).toBe(200);
  await expect(page).not.toHaveURL(/filters=/);
  await expect(table(page, 'Products')).toBeVisible();
});

test('a failed list shows an error state (not "no results") and can retry', async ({ page }) => {
  let fail = true;
  await page.route(/\/api\/admin\/products\?/, (route) =>
    fail
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 500,
            message: 'Internal server error',
            code: 'internal',
          }),
        })
      : route.continue(),
  );
  await page.goto(`/admin/products?search=${TAG}`);
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toContainText('Could not load products');
  await expect(page.getByText('No products found')).toHaveCount(0);
  fail = false;
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(table(page, 'Products')).toBeVisible();
});

test('no axe violations on the table, with and without filters, light and dark', async ({
  page,
}) => {
  const dateRange = encodeURIComponent(
    JSON.stringify([
      { field: 'createdAt', operator: 'between', value: ['2026-12-01', '2026-12-04'] },
    ]),
  );
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const url of ['/admin/orders', `/admin/orders?filters=${dateRange}`]) {
      await page.goto(url);
      await expect(page.getByRole('search')).toBeVisible();
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () => {
        // biome-ignore lint/suspicious/noExplicitAny: axe is injected as a global.
        const axe = (window as any).axe;
        const result = await axe.run(document.querySelector('main'), {
          runOnly: {
            type: 'tag',
            values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
          },
          // Experimental in axe's defaults, but WCAG 2.5.3 (Label in Name) is a level A criterion.
          rules: { 'label-content-name-mismatch': { enabled: true } },
        });
        return result.violations.map(
          (v: { id: string; nodes: { target: string[] }[] }) =>
            `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
        );
      });
      expect(violations, `${scheme} ${url}`).toEqual([]);
    }
  }
});

test.afterAll(async ({ request }) => {
  // Leave the shared database as it was: our products, the order and the customers.
  for (const id of productIds) await request.delete(`${API_URL}/products/${id}`);
  const orders = await request.get(`${API_URL}/orders?search=${TAG}`);
  for (const order of ((await orders.json()) as { data: Created[] }).data) {
    await request.delete(`${API_URL}/orders/${order.id}`);
  }
  for (const id of customerIds) await request.delete(`${API_URL}/customers/${id}`);
});
