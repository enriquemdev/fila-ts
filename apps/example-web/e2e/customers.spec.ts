import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * Golden path of the customers admin (WP0.2) against fila_test, seeded by
 * apps/example-api/test/playwright-seed.ts: 25 "Customer NN", Ada Lovelace, Alan Turing,
 * Grace Hopper, Taken Email, Bulk Target A–C (all created in June 2025) and Recent One/Two
 * (created at seed time). The tests share that state and run in order.
 *
 * Next keeps previously visited pages mounted but hidden (cacheComponents/Activity), so locators
 * are role-based: hidden elements are not in the accessibility tree.
 */
test.describe.configure({ mode: 'serial' });

// Fail on uncaught page errors and console errors. Failed requests (the expected 422 of the
// duplicate email) are logged by Chrome as "Failed to load resource" and are allowed.
let browserErrors: string[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      browserErrors.push(`console.error: ${message.text()}`);
    }
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
});

const SEEDED = 34;

const table = (page: Page) => page.getByRole('table', { name: 'Customers' });
const bodyRows = (page: Page) => table(page).locator('tbody tr:not([aria-hidden])');
const nameCells = (page: Page) => bodyRows(page).locator('td:nth-child(2)');
const row = (page: Page, name: string) => bodyRows(page).filter({ hasText: name });
const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search' });
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });

async function openList(page: Page, query = '') {
  await page.goto(`/admin/customers${query}`);
  await expect(table(page)).toBeVisible();
  await expect(page.getByTestId('skeleton-row')).toHaveCount(0);
}

async function rowAction(page: Page, name: string, action: 'View' | 'Edit' | 'Delete') {
  await row(page, name)
    .getByRole('button', { name: `Actions for ${name}` })
    .click();
  await page.getByRole('menuitem', { name: action }).click();
}

async function confirm(page: Page, label = 'Delete') {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: label }).click();
  await expect(dialog).toBeHidden();
}

const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });

test('list: paginates, changes the page size and keeps the state in the URL', async ({ page }) => {
  await openList(page);
  await expect(bodyRows(page)).toHaveCount(10);
  await expect(page.getByText(`${SEEDED} rows`)).toBeVisible();
  await expect(page.getByTestId('page-indicator')).toHaveText('Page 1 of 4');
  // Default sort: newest first.
  await expect(nameCells(page).first()).toHaveText(/Recent (One|Two)/);

  await page.getByRole('button', { name: 'Go to next page' }).click();
  await expect(page.getByTestId('page-indicator')).toHaveText('Page 2 of 4');
  await expect(page).toHaveURL(/currentPage=2/);

  await page.getByRole('combobox', { name: 'Rows per page' }).click();
  await page.getByRole('option', { name: '25' }).click();
  await expect(page).toHaveURL(/pageSize=25/);
  await expect(bodyRows(page)).toHaveCount(25);
  await expect(page.getByTestId('page-indicator')).toHaveText(/Page \d of 2/);

  await page.reload();
  await expect(bodyRows(page)).toHaveCount(25);
});

test('list: searches with debounce (synced to the URL, survives a reload)', async ({ page }) => {
  await openList(page);
  await searchBox(page).fill('HOPPER');
  await expect(nameCells(page)).toHaveText(['Grace Hopper']);
  await expect(page).toHaveURL(/filters\[0\]\[field\]=q/);

  await page.reload();
  await expect(searchBox(page)).toHaveValue('HOPPER');
  await expect(nameCells(page)).toHaveText(['Grace Hopper']);

  await searchBox(page).fill('no-such-customer');
  await expect(page.getByText('No customers found')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(searchBox(page)).toHaveValue('');
  await expect(bodyRows(page)).toHaveCount(10);
});

test('list: sorts by column (asc → desc)', async ({ page }) => {
  await openList(page);
  await page.getByRole('button', { name: /^Sort by Name/ }).click();
  await expect(page).toHaveURL(/sorters\[0\]\[field\]=name&sorters\[0\]\[order\]=asc/);
  await expect(nameCells(page).first()).toHaveText('Ada Lovelace');

  await page.getByRole('button', { name: /^Sort by Name/ }).click();
  await expect(page).toHaveURL(/sorters\[0\]\[order\]=desc/);
  await expect(nameCells(page).first()).toHaveText('Taken Email');
  await expect(table(page).getByRole('columnheader', { name: /Name/ })).toHaveAttribute(
    'aria-sort',
    'descending',
  );
});

test('list: filters email (contains) and created date (range)', async ({ page }) => {
  await openList(page);
  await page.getByRole('button', { name: 'Filter by Email' }).click();
  await page.getByRole('textbox', { name: 'Email contains' }).fill('example.net');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(nameCells(page)).toHaveText(['Bulk Target A', 'Bulk Target B', 'Bulk Target C']);
  await expect(page.getByRole('button', { name: 'Filter by Email' })).toHaveAttribute(
    'data-active',
    'true',
  );
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await expect(bodyRows(page)).toHaveCount(10);

  // Only "Recent One/Two" were created today.
  await page.getByRole('button', { name: 'Filter by Created' }).click();
  await page.getByRole('button', { name: /Today/ }).click();
  await expect(page.getByTestId('date-range-label')).not.toHaveText('Pick a start and an end date');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(nameCells(page)).toHaveCount(2);
  await expect(nameCells(page)).toContainText(['Recent', 'Recent']);
  await expect(page).toHaveURL(/filters\[0\]\[field\]=createdAt&filters\[0\]\[operator\]=between/);
});

test('create: validates on the client and shows the server 422 under the field', async ({
  page,
}) => {
  await openList(page);
  await page.getByRole('link', { name: 'New customer' }).click();
  await expect(page).toHaveURL(/\/admin\/customers\/create$/);

  // Client-side (zod, same schema as the API).
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Name must have at least 2 characters')).toBeVisible();
  await expect(page.getByText('Invalid email address')).toBeVisible();

  // Server-side: duplicate email (P2002 → 422 errors.email).
  await field(page, 'Name').fill('Someone Else');
  await field(page, 'Email').fill('TAKEN@example.com');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Has already been taken')).toBeVisible();
  await expect(field(page, 'Email')).toHaveAttribute('aria-invalid', 'true');
  await expect(toast(page, 'Please fix the highlighted fields')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/customers\/create$/);

  await field(page, 'Email').fill('someone.else@example.com');
  await field(page, 'Phone (optional)').fill('+34 600 000 000');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(toast(page, 'Customer created')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/customers(\?|$)/);
  await searchBox(page).fill('someone else');
  await expect(nameCells(page)).toHaveText(['Someone Else']);
});

test('edit: saves changes; warns before leaving with unsaved changes', async ({ page }) => {
  await openList(page, '?pageSize=50');
  await rowAction(page, 'Alan Turing', 'Edit');
  await expect(page).toHaveURL(/\/admin\/customers\/\d+\/edit$/);
  await expect(field(page, 'Email')).toHaveValue('alan@example.com');

  // Unsaved changes: leaving asks first (dismissing keeps the user on the form).
  await field(page, 'Name').fill('Alan M. Turing');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await expect(field(page, 'Name')).toHaveValue('Alan M. Turing');

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(toast(page, 'Customer saved')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/customers(\?|$)/);
  await searchBox(page).fill('turing');
  await expect(nameCells(page)).toHaveText(['Alan M. Turing']);
});

test('edit: discarded changes do not come back when reopening the form', async ({ page }) => {
  await openList(page, '?pageSize=50');
  await rowAction(page, 'Customer 05', 'Edit');
  await expect(field(page, 'Name')).toHaveValue('Customer 05');
  await field(page, 'Name').fill('Discard me');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(table(page)).toBeVisible();

  await rowAction(page, 'Customer 05', 'Edit');
  await expect(field(page, 'Name')).toHaveValue('Customer 05');
  // Leaving a clean form does not ask.
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(table(page)).toBeVisible();
});

test('show: displays the record', async ({ page }) => {
  await openList(page);
  await searchBox(page).fill('lovelace');
  await expect(nameCells(page)).toHaveText(['Ada Lovelace']);
  await table(page).getByRole('link', { name: 'Ada Lovelace' }).click();
  await expect(page).toHaveURL(/\/admin\/customers\/\d+$/);
  await expect(page.getByRole('heading', { name: 'Customer', exact: true })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: 'ada@example.org' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit' })).toBeVisible();
});

test('delete: removes a row after confirmation', async ({ page }) => {
  await openList(page);
  await searchBox(page).fill('grace');
  await expect(nameCells(page)).toHaveText(['Grace Hopper']);
  await rowAction(page, 'Grace Hopper', 'Delete');
  await confirm(page);
  await expect(toast(page, 'Deleted Grace Hopper')).toBeVisible();
  await expect(page.getByText('No customers found')).toBeVisible();
});

test('bulk delete: deletes the selected rows after confirmation', async ({ page }) => {
  await openList(page);
  await searchBox(page).fill('bulk target');
  await expect(nameCells(page)).toHaveCount(3);
  await page.getByRole('checkbox', { name: 'Select all rows on this page' }).click();
  await expect(page.getByText('3 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Delete selected (3)' }).click();
  await confirm(page);
  await expect(toast(page, 'Deleted 3 customers')).toBeVisible();
  await expect(page.getByText('No customers found')).toBeVisible();

  await searchBox(page).fill('');
  await expect(page.getByText(`${SEEDED + 1 - 1 - 3} rows`)).toBeVisible();
});

test('layout: sidebar navigation and dark mode', async ({ page }) => {
  await page.goto('/admin');
  await page
    .getByRole('list', { name: 'Resources' })
    .getByRole('link', { name: 'Customers' })
    .click();
  await expect(page).toHaveURL(/\/admin\/customers/);
  await expect(table(page)).toBeVisible();

  const html = page.locator('html');
  const wasDark = ((await html.getAttribute('class')) ?? '').includes('dark');
  await page.getByRole('button', { name: /Switch to (dark|light) mode/ }).click();
  if (wasDark) await expect(html).not.toHaveClass(/\bdark\b/);
  else await expect(html).toHaveClass(/\bdark\b/);
});
