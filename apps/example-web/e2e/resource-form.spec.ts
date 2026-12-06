import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * End-to-end tests for ResourceForm (WP1.6) at /admin against the real FilaModule API
 * (`products` and `orders`, with `belongsTo` customer).
 */
test.describe.configure({ mode: 'serial' });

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

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const breadcrumbs = (page: Page) =>
  page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem');
const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });

// Orders use a wizard: Order (reference, customer, total) → Details (tabs Status | Notes).
const nextStep = (page: Page) => page.getByRole('button', { name: 'Next' }).click();
async function openNotes(page: Page): Promise<Locator> {
  await page
    .getByRole('navigation', { name: 'Steps' })
    .getByRole('button', { name: /Details/ })
    .click();
  await page.getByRole('tab', { name: 'Notes' }).click();
  return page.getByRole('textbox', { name: 'Notes' });
}

const uniqueSuffix = Date.now().toString(36).toUpperCase().slice(-6);
const productSku = `SKU-WP16-${uniqueSuffix}`;
const productName = `Widget ${uniqueSuffix}`;
let createdProductId = '';
let createdOrderId = '';

test('products: create, server 422 unique SKU under field, and partial PATCH edit', async ({
  page,
}) => {
  await page.goto('/admin/products/create');
  await expect(heading(page)).toHaveText('Create product');

  // Client-side Zod validation
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Name must have at least 2 characters')).toBeVisible();
  await expect(page.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true');

  // Create product
  await page.getByLabel('Name').fill(productName);
  await page.getByLabel('SKU').fill(productSku.toLowerCase());
  await page.getByLabel('Price').fill('49.95');
  await page.getByLabel('Stock').fill('12');

  const createResPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/admin/products' && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create' }).click();
  const createRes = await createResPromise;
  expect(createRes.status()).toBe(201);
  const created = (await createRes.json()) as { id: number; sku: string };
  createdProductId = String(created.id);
  expect(created.sku).toBe(productSku);

  await expect(toast(page, 'Product created')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/products(\?|$)/);

  // Server-side 422 unique error mapped under SKU and focused (I3)
  await page.goto('/admin/products/create');
  await page.getByLabel('Name').fill('Duplicate SKU Product');
  await page.getByLabel('SKU').fill(productSku);
  await page.getByLabel('Price').fill('10.00');
  await page.getByLabel('Stock').fill('1');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Has already been taken')).toBeVisible();
  await expect(page.getByLabel('SKU')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('SKU')).toBeFocused();
  await expect(page).toHaveURL(/\/admin\/products\/create$/);

  // Edit product: partial PATCH sends only the modified field (`price`)
  await page.goto(`/admin/products/${createdProductId}/edit`);
  await expect(heading(page)).toHaveText(`Edit ${productName}`);
  await expect(breadcrumbs(page)).toHaveText(['Products', productName, 'Edit']);
  await expect(page.getByLabel('SKU')).toHaveValue(productSku);
  await expect(page.getByLabel('Price')).toHaveValue('49.95');
  await expect(page.getByLabel('Stock')).toHaveValue('12');

  await page.getByLabel('Price').fill('59.99');
  const patchPromise = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === `/api/admin/products/${createdProductId}` &&
      req.method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save' }).click();
  const patchReq = await patchPromise;
  expect(patchReq.postDataJSON()).toEqual({ price: '59.99' });
  await expect(toast(page, 'Product saved')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/products(\?|$)/);

  // Reload edit page confirms persisted change
  await page.goto(`/admin/products/${createdProductId}/edit`);
  await expect(page.getByLabel('Price')).toHaveValue('59.99');
});

test('orders: create with searchable belongsTo customer, server 422 under field, and edit with ?ids= resolution', async ({
  page,
}) => {
  await page.goto('/admin/orders/create');
  await expect(heading(page)).toHaveText('Create order');

  await page.getByLabel('Reference').fill('ORD-E2E-001');
  await page.getByLabel('Total').fill('240.50');

  // Client validation error only on belongsTo focuses the Customer combobox (I3); the wizard stays
  // on its first step.
  await nextStep(page);
  const customerBox = page.getByRole('combobox', { name: 'Customer' });
  await expect(customerBox).toHaveAttribute('aria-invalid', 'true');
  await expect(customerBox).toBeFocused();

  // Search belongsTo customer combobox by email (server-side search, not client label filter)
  await customerBox.click();
  const searchPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/admin/orders/options/customer' &&
      new URL(res.url()).searchParams.get('search') === 'ada@example.org',
  );
  await customerBox.fill('ada@example.org');
  expect((await searchPromise).status()).toBe(200);
  await page.getByRole('option', { name: 'Ada Lovelace' }).click();
  await expect(customerBox).toHaveValue('Ada Lovelace');

  await nextStep(page);

  // Select enum status (Details step, Status tab)
  await page.getByRole('combobox', { name: 'Status' }).click();
  await page.getByRole('option', { name: 'Processing' }).click();

  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByRole('textbox', { name: 'Notes' }).fill('Express shipment');

  const createResPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/admin/orders' && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create' }).click();
  const createRes = await createResPromise;
  expect(createRes.status()).toBe(201);
  const created = (await createRes.json()) as { id: number };
  createdOrderId = String(created.id);

  await expect(toast(page, 'Order created')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/orders(\?|$)/);
  await expect(page.getByRole('table', { name: 'Orders' })).toContainText('ORD-E2E-001');
  await expect(page.getByRole('table', { name: 'Orders' })).toContainText('Ada Lovelace');

  // Duplicate reference → server 422 unique under Reference field
  await page.goto('/admin/orders/create');
  await page.getByLabel('Reference').fill('ORD-E2E-001');
  const dupCustomer = page.getByRole('combobox', { name: 'Customer' });
  await dupCustomer.click();
  await dupCustomer.fill('customer01@example.com');
  await page.getByRole('option', { name: 'Customer 01' }).click();
  await page.getByLabel('Total').fill('15.00');
  await nextStep(page);
  await page.getByRole('button', { name: 'Create' }).click();
  // The 422 brings the wizard back to the step of the errored field.
  await expect(page.getByText('Has already been taken')).toBeVisible();
  await expect(page.getByLabel('Reference')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Reference')).toBeFocused();

  // Edit order: initial label resolved via ?ids= and header/breadcrumbs updated
  const idsPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/admin/orders/options/customer' &&
      new URL(res.url()).searchParams.getAll('ids').length === 1,
  );
  await page.goto(`/admin/orders/${createdOrderId}/edit`);
  expect((await idsPromise).status()).toBe(200);
  await expect(heading(page)).toHaveText('Edit ORD-E2E-001');
  await expect(breadcrumbs(page)).toHaveText(['Orders', 'ORD-E2E-001', 'Edit']);
  await expect(page.getByRole('banner').getByRole('link', { name: 'View' })).toHaveAttribute(
    'href',
    `/admin/orders/${createdOrderId}`,
  );
  const editCustomer = page.getByRole('combobox', { name: 'Customer' });
  await expect(editCustomer).toHaveValue('Ada Lovelace');

  // Switch customer via combobox search and verify partial PATCH
  await editCustomer.click();
  await editCustomer.fill('Customer 01');
  await page.getByRole('option', { name: 'Customer 01' }).click();
  await expect(editCustomer).toHaveValue('Customer 01');

  const patchPromise = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === `/api/admin/orders/${createdOrderId}` &&
      req.method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save' }).click();
  const patchBody = (await patchPromise).postDataJSON() as Record<string, unknown>;
  expect(Object.keys(patchBody)).toEqual(['customerId']);
  expect(typeof patchBody.customerId).toBe('number');
  await expect(toast(page, 'Order saved')).toBeVisible();

  await page.goto(`/admin/orders/${createdOrderId}/edit`);
  await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveValue('Customer 01');
});

test('unsaved changes warning blocks leaving when dismissed and resets discarded edits', async ({
  page,
}) => {
  await page.goto(`/admin/orders/${createdOrderId}/edit`);
  await expect(await openNotes(page)).toHaveValue('Express shipment');

  await (await openNotes(page)).fill('Unsaved draft');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}/edit$`));
  await expect(await openNotes(page)).toHaveValue('Unsaved draft');

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/admin\/orders$/);

  // Reopening does not bring back discarded edits; clean form leaves without prompting.
  await page.goto(`/admin/orders/${createdOrderId}/edit`);
  await expect(await openNotes(page)).toHaveValue('Express shipment');
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/admin\/orders$/);

  // Browser Back/Forward while dirty prompts, restores the draft if dismissed, and discards if accepted (I1).
  // Reproduces the exact review probe: edit → Cancel → Back (returns to edit) → edit Notes → Forward.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}/edit$`));
  await expect(await openNotes(page)).toHaveValue('Express shipment');

  await (await openNotes(page)).fill('Forward draft');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}/edit$`));
  await expect(await openNotes(page)).toHaveValue('Forward draft');

  page.once('dialog', (dialog) => dialog.accept());
  await page.goForward();
  await expect(page).toHaveURL(/\/admin\/orders$/);

  // Returning to edit via Back shows the clean saved value (discarded draft did not survive).
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}/edit$`));
  await expect(await openNotes(page)).toHaveValue('Express shipment');

  // Now test browser Back within the SPA (edit → View → Edit → dirty → Back).
  await page.getByRole('banner').getByRole('link', { name: 'View' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}$`));
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}/edit$`));

  await (await openNotes(page)).fill('Back draft');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}/edit$`));
  await expect(await openNotes(page)).toHaveValue('Back draft');

  page.once('dialog', (dialog) => dialog.accept());
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}$`));
});

test('edit of a non-existent id renders a not-found state after one request (F0 gate N1)', async ({
  page,
}) => {
  let calls = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/admin/orders/999999') calls++;
  });

  await page.goto('/admin/orders/999999/edit');
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toContainText('Order not found');
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await page.waitForTimeout(1200);
  expect(calls).toBe(1);

  await page.getByRole('link', { name: 'Back to orders' }).click();
  await expect(page).toHaveURL(/\/admin\/orders$/);
});

test('form-only 422 shows _form alert banner without "highlighted fields" toast (Gate F1 Gemini I6)', async ({
  page,
}) => {
  await page.route('**/api/admin/products', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 422,
        code: 'validation',
        message: 'Validation failed',
        errors: { _form: ['Cannot create right now'] },
      }),
    });
  });

  await page.goto('/admin/products/create');
  await page.getByLabel('Name').fill('Form Only 422');
  await page.getByLabel('SKU').fill(`SKU-I6-${uniqueSuffix}`);
  await page.getByLabel('Price').fill('19.99');
  await page.getByLabel('Stock').fill('1');
  await page.getByRole('button', { name: 'Create' }).click();

  const banner = page.locator('[data-slot="form-errors"]');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Cannot create right now');
  await expect(banner).toBeFocused();
  await expect(toast(page, 'Could not save')).toBeVisible();
  await expect(toast(page, 'Cannot create right now')).toBeVisible();
  await expect(toast(page, /highlighted/i)).toHaveCount(0);
});

test('non-decimal number input preserves typed decimals and intermediate values in real Chrome (B1)', async ({
  page,
}) => {
  await page.goto('/admin/products/create');
  await page.getByLabel('Name').fill('Number Probe');
  await page.getByLabel('SKU').fill(`SKU-B1-${uniqueSuffix}`);
  await page.getByLabel('Price').fill('19.99');

  const stock = page.getByLabel('Stock');

  // Typing `1.05` keystroke-by-keystroke must keep `1.05` (not rewrite to `15`) and fail int validation.
  await stock.fill('');
  await stock.pressSequentially('1.05');
  await expect(stock).toHaveValue('1.05');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Stock must be a whole number')).toBeVisible();
  await expect(stock).toHaveValue('1.05');

  // Intermediate `-` stays visible and fails validation; continuing with `5` parses `-5`.
  await stock.fill('');
  await stock.pressSequentially('-');
  await expect(stock).toHaveValue('-');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Stock must be a number')).toBeVisible();
  await expect(stock).toBeFocused();
  await stock.press('End');
  await stock.pressSequentially('5');
  await expect(stock).toHaveValue('-5');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Stock cannot be negative')).toBeVisible();

  // Intermediate trailing dot `1.` stays visible and fails validation until completed.
  await stock.fill('');
  await stock.pressSequentially('1.');
  await expect(stock).toHaveValue('1.');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Stock must be a number')).toBeVisible();
  await expect(stock).toHaveValue('1.');
});

test('customers: client validation, 422 unique email under the field, and clearing phone sends null (WP1.7 review I1)', async ({
  page,
  request,
}) => {
  const suffix = uniqueSuffix.toLowerCase();
  const form = page.getByRole('form');
  let createdId: number | undefined;
  try {
    await page.goto('/admin/customers/create');
    await expect(heading(page)).toHaveText('Create customer');

    // Client-side (zod, same schema as the API).
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText('Name must have at least 2 characters')).toBeVisible();
    await expect(page.getByText('Invalid email address')).toBeVisible();

    // Server-side: the seed's "Taken Email" row owns taken@example.com (P2002 → 422 errors.email).
    await form.getByLabel('Name').fill(`WP17 Dup ${suffix}`);
    await form.getByLabel('Email').fill('TAKEN@example.com');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText('Has already been taken')).toBeVisible();
    await expect(form.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL(/\/admin\/customers\/create$/);

    // A free email with a phone creates the record.
    await form.getByLabel('Email').fill(`wp17.${suffix}@example.test`);
    await form.getByLabel('Phone').fill('+34 600 000 000');
    const createdRes = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/admin/customers'),
    );
    await page.getByRole('button', { name: 'Create' }).click();
    createdId = ((await (await createdRes).json()) as { id: number }).id;
    await expect(toast(page, 'Customer created')).toBeVisible();

    // Edit: emptying the optional phone is sent as `phone: null` (and nothing else changed).
    await page.goto(`/admin/customers/${createdId}/edit`);
    await expect(form.getByLabel('Phone')).toHaveValue('+34 600 000 000');
    await form.getByLabel('Phone').fill('');
    const patch = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().endsWith(`/api/admin/customers/${createdId}`),
    );
    await page.getByRole('button', { name: 'Save' }).click();
    expect((await patch).postDataJSON()).toEqual({ phone: null });
    await expect(toast(page, 'Customer saved')).toBeVisible();
    const saved = await request.get(
      `http://localhost:${process.env.E2E_API_PORT}/api/admin/customers/${createdId}`,
    );
    expect((await saved.json()).phone).toBeNull();
  } finally {
    if (createdId !== undefined) {
      await request.delete(
        `http://localhost:${process.env.E2E_API_PORT}/api/admin/customers/${createdId}`,
      );
    }
  }
});
