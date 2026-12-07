import { expect, type Page, test } from '@playwright/test';

/**
 * Reactive forms in the panel (WP2.4, docs/protocol.md §14) against the real API, using the
 * shared `products` resource:
 * - `name` suggests a SKU on create until the user edits SKU (UI-only `afterStateUpdated`);
 * - a free item (`price` 0) hides `stock`, switches `status` to Hidden (`afterStateUpdated`), and
 *   narrows `status` options to Hidden only;
 * - hidden fields are omitted from `POST` and `PATCH` payloads (even when modified before hiding)
 *   and enforced by the server.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `R24${RUN}`;

const createdIds: number[] = [];

let browserErrors: string[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      browserErrors.push(`console.error: ${message.text()}`);
    }
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
});

test.afterAll(async ({ request }) => {
  for (const id of createdIds) {
    await request.delete(`${API_URL}/products/${id}`);
  }
});

const field = (page: Page, label: string) =>
  page.getByRole('form').getByLabel(label, { exact: true });

const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });

test('create: suggests SKU, hides stock and narrows status options for a free product', async ({
  page,
}) => {
  await page.goto('/admin/products/create');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create product');

  // Name suggests SKU while creating (`afterStateUpdated`).
  await field(page, 'Name').fill(`${TAG} Free Sample`);
  await expect(field(page, 'SKU')).toHaveValue(`${TAG}-FREE-SAMPLE`);

  // Once the user edits SKU, further Name edits leave the custom SKU intact.
  await field(page, 'SKU').fill(`${TAG}-CUSTOM-SKU`);
  await field(page, 'Name').fill(`${TAG} Gift Sample`);
  await expect(field(page, 'SKU')).toHaveValue(`${TAG}-CUSTOM-SKU`);

  // Non-free price shows Stock and both Status options.
  await field(page, 'Price').fill('12.50');
  await expect(field(page, 'Stock')).toBeVisible();
  await field(page, 'Stock').fill('15');
  const statusBox = page.getByRole('form').getByRole('combobox', { name: 'Status' });
  await expect(statusBox).toContainText('On sale');
  await statusBox.click();
  await expect(page.getByRole('option')).toHaveText(['On sale', 'Hidden']);
  await page.keyboard.press('Escape');

  // Price 0.00 hides Stock, switches Status to Hidden, and leaves only Hidden in the dropdown.
  await field(page, 'Price').fill('0.00');
  await expect(field(page, 'Stock')).toBeHidden();
  await expect(statusBox).toContainText('Hidden');
  await statusBox.click();
  await expect(page.getByRole('option')).toHaveText(['Hidden']);
  await page.keyboard.press('Escape');

  const postPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/admin/products' && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create' }).click();
  const postRes = await postPromise;
  expect(postRes.status()).toBe(201);
  const postedBody = postRes.request().postDataJSON() as Record<string, unknown>;
  expect(postedBody).not.toHaveProperty('stock');
  expect(postedBody).toMatchObject({
    name: `${TAG} Gift Sample`,
    sku: `${TAG}-CUSTOM-SKU`,
    price: '0.00',
    active: false,
  });

  const created = (await postRes.json()) as { id: number; active: boolean; stock: number };
  createdIds.push(created.id);
  expect(created.active).toBe(false);
  expect(created.stock).toBe(0);
  await expect(toast(page, 'Product created')).toBeVisible();
});

test('edit: switching a paid product to free hides stock and omits dirty stock from PATCH', async ({
  page,
  request,
}) => {
  const createRes = await request.post(`${API_URL}/products`, {
    data: {
      name: `${TAG} Paid Mug`,
      sku: `${TAG}-PAID-MUG`,
      price: '14.00',
      stock: 7,
      active: true,
    },
  });
  expect(createRes.status()).toBe(201);
  const product = (await createRes.json()) as { id: number };
  createdIds.push(product.id);

  await page.goto(`/admin/products/${product.id}/edit`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Edit ${TAG} Paid Mug`);

  // Editing Name on an existing record never overwrites SKU (`operation !== 'create'`).
  await field(page, 'Name').fill(`${TAG} Promo Mug`);
  await expect(field(page, 'SKU')).toHaveValue(`${TAG}-PAID-MUG`);

  // Dirty Stock, then switch Price to 0: Stock hides, Status flips to Hidden, PATCH drops stock.
  await expect(field(page, 'Stock')).toHaveValue('7');
  await field(page, 'Stock').fill('99');
  await field(page, 'Price').fill('0');
  await expect(field(page, 'Stock')).toBeHidden();
  const statusBox = page.getByRole('form').getByRole('combobox', { name: 'Status' });
  await expect(statusBox).toContainText('Hidden');

  const patchPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === `/api/admin/products/${product.id}` &&
      res.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save' }).click();
  const patchRes = await patchPromise;
  expect(patchRes.status()).toBe(200);
  const patchBody = patchRes.request().postDataJSON() as Record<string, unknown>;
  expect(patchBody).not.toHaveProperty('stock');
  expect(patchBody).toEqual({
    name: `${TAG} Promo Mug`,
    price: '0',
    active: false,
  });

  const saved = (await patchRes.json()) as { active: boolean; stock: number; price: string };
  expect(saved.active).toBe(false);
  expect(saved.stock).toBe(7);
  await expect(toast(page, 'Product saved')).toBeVisible();
});
