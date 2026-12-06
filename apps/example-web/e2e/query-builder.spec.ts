import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';

/**
 * Query builder (WP2.8) on `products` against the real API: a nested `and`/`or` tree built in the
 * toolbar, kept in the URL and accepted by the server (`parseListQuery`, docs/protocol.md §4–§5).
 * Like resource-table.spec.ts, it creates its own products tagged with a per-run token and scopes
 * the list to them with the search box.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `Q28${RUN}`;

let browserErrors: string[] = [];
let listStatuses: number[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  listStatuses = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(`console.error: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/admin/products') {
      listStatuses.push(response.status());
    }
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
  // Every list request the builder produced was accepted by the server (no 400 invalid_query).
  expect(listStatuses.filter((status) => status !== 200)).toEqual([]);
});

async function post(request: APIRequestContext, path: string, data: unknown): Promise<void> {
  const response = await request.post(`${API_URL}/${path}`, { data });
  expect(response.status(), `POST ${path}: ${await response.text()}`).toBeLessThan(300);
}

// active AND (stock < 5 OR price >= 20) → 1, 2, 6
// active AND (stock < 5 AND price >= 20) → 6
// active OR (stock < 5 AND price >= 20) → 1, 2, 3, 4, 5, 6 (4 is inactive but cheap on stock and dear)
const PRODUCTS = [
  { price: '5.00', stock: 1, active: true },
  { price: '25.00', stock: 50, active: true },
  { price: '10.00', stock: 50, active: true },
  { price: '30.00', stock: 2, active: false },
  { price: '15.00', stock: 10, active: true },
  { price: '40.00', stock: 3, active: true },
];

test.beforeAll(async ({ request }) => {
  for (const [index, product] of PRODUCTS.entries()) {
    const n = String(index + 1).padStart(2, '0');
    await post(request, 'products', { name: `${TAG} Item ${n}`, sku: `${TAG}-${n}`, ...product });
  }
});

const pagination = (page: Page) => page.getByRole('navigation', { name: 'Pagination' });
const names = (page: Page) =>
  page.getByRole('table', { name: 'Products' }).getByRole('link', { name: new RegExp(`^${TAG}`) });

async function pick(page: Page, scope: Locator, combobox: RegExp, option: string) {
  await scope.getByRole('combobox', { name: combobox }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function openBuilder(page: Page) {
  await page.getByRole('button', { name: /^Filters/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Advanced filters' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('builds a nested and/or filter, keeps it in the URL and changes the group logic', async ({
  page,
}) => {
  await page.goto(`/admin/products?search=${TAG}`);
  await expect(pagination(page)).toContainText('of 6');

  const dialog = await openBuilder(page);

  // Where Active is True
  await dialog.getByRole('button', { name: 'Add condition' }).click();
  const first = dialog.getByRole('listitem').first();
  await pick(page, first, /^Field/, 'Active');
  await pick(page, first, /^Value/, 'True');
  await expect(pagination(page)).toContainText('of 5');

  // AND (Stock < 5 OR Price >= 20)
  await dialog.getByRole('button', { name: 'Add group' }).click();
  const group = dialog.getByRole('group', { name: 'Filter group' });
  const stockRow = group.getByRole('listitem').first();
  await pick(page, stockRow, /^Field/, 'Stock');
  await pick(page, stockRow, /^Operator/, 'is less than');
  await stockRow.getByRole('textbox', { name: 'Value' }).fill('5');
  await stockRow.getByRole('textbox', { name: 'Value' }).press('Enter');
  await group.getByRole('button', { name: 'Add condition' }).click();
  const priceRow = group.getByRole('listitem').nth(1);
  await pick(page, priceRow, /^Operator/, 'is at least');
  await priceRow.getByRole('textbox', { name: 'Value' }).fill('20');
  await priceRow.getByRole('textbox', { name: 'Value' }).press('Enter');

  await expect(pagination(page)).toContainText('Showing 1–3 of 3');
  await expect(names(page)).toHaveText([`${TAG} Item 01`, `${TAG} Item 02`, `${TAG} Item 06`]);

  // The tree is in the URL, in the protocol's shape.
  const filters = JSON.parse(new URL(page.url()).searchParams.get('filters') ?? '[]');
  expect(filters).toEqual([
    {
      operator: 'and',
      value: [
        { field: 'active', operator: 'eq', value: true },
        {
          operator: 'or',
          value: [
            { field: 'stock', operator: 'lt', value: 5 },
            { field: 'price', operator: 'gte', value: '20' },
          ],
        },
      ],
    },
  ]);

  // Reload: the builder comes back from the URL.
  await page.reload();
  await expect(pagination(page)).toContainText('Showing 1–3 of 3');
  await expect(page.getByRole('button', { name: /^Filters\s*3\s*active/ })).toBeVisible();
  const reopened = await openBuilder(page);
  const reopenedGroup = reopened.getByRole('group', { name: 'Filter group' });
  await expect(reopenedGroup.getByRole('combobox', { name: /^Group match/ })).toContainText(
    'Any (OR)',
  );

  // Inner group to AND: active AND stock < 5 AND price >= 20.
  await pick(page, reopenedGroup, /^Group match/, 'All (AND)');
  await expect(pagination(page)).toContainText('Showing 1–1 of 1');
  await expect(names(page)).toHaveText([`${TAG} Item 06`]);

  // Root to OR: active OR (stock < 5 AND price >= 20).
  await pick(page, reopened, /^Match/, 'Any (OR)');
  await expect(pagination(page)).toContainText('of 6');
  await expect(page).toHaveURL(/%22or%22/);

  // The toolbar's Reset clears the builder too.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page).not.toHaveURL(/filters=/);
  await expect(page.getByRole('button', { name: /^Filters$/ })).toBeVisible();
});

test('a hand-written link with an invalid tree falls back to no filter instead of a 400', async ({
  page,
}) => {
  const bad = JSON.stringify([
    { operator: 'and', value: [{ field: 'sku', operator: 'eq', value: 'x' }] },
  ]);
  await page.goto(`/admin/products?search=${TAG}&filters=${encodeURIComponent(bad)}`);
  await expect(pagination(page)).toContainText('of 6');
  await expect(page).not.toHaveURL(/filters=/);
});
