import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * WP2.9 (docs/protocol.md §19): the virtual `password` of `users` (masked input with a show/hide
 * toggle, client-checked confirmation, never prefilled, never returned), the "Set password" row
 * action (server-checked confirmation), and the options scope of `orders.customer` (undeliverable
 * `.invalid` customers are never offered).
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const SECRET = `Pw-${RUN}-secret`;
const createdUsers: number[] = [];
let undeliverableId: number | undefined;
let browserErrors: string[] = [];

const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });
const passwordInput = (scope: Page | Locator, label: string) =>
  scope.getByLabel(label, { exact: true });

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
  for (const id of createdUsers) await request.delete(`${API_URL}/users/${id}`);
  if (undeliverableId !== undefined) {
    await request.delete(`${API_URL}/customers/${undeliverableId}`);
    await request.post(`${API_URL}/customers/actions/forceDelete`, {
      data: { id: undeliverableId },
    });
  }
});

test('create a user with a password: masked, toggle, confirmation, never sent back', async ({
  page,
}) => {
  await page.goto('/admin/users/create');
  await expect(page.getByRole('heading', { name: 'Create user' })).toBeVisible();
  await page.getByLabel('Name').fill(`Password User ${RUN}`);
  await page.getByLabel('Email').fill(`password.${RUN.toLowerCase()}@example.test`);

  const password = passwordInput(page, 'Password');
  const confirmation = passwordInput(page, 'Confirm password');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveAttribute('autocomplete', 'new-password');
  await expect(confirmation).toHaveAttribute('type', 'password');

  // The toggle shows the text and never submits the form.
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/admin\/users$/.test(request.url())) {
      posts.push(request.postData() ?? '');
    }
  });
  await password.fill(SECRET);
  const toggle = page.getByRole('button', { name: 'Show password', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(password).toHaveAttribute('type', 'password');
  expect(posts).toEqual([]);

  // A mismatch is caught in the browser: nothing is sent.
  await confirmation.fill(`${SECRET}-typo`);
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Passwords do not match')).toBeVisible();
  await expect(confirmation).toHaveAttribute('aria-invalid', 'true');
  expect(posts).toEqual([]);

  await confirmation.fill(SECRET);
  const created = page.waitForResponse(
    (response) =>
      /\/api\/admin\/users$/.test(response.url()) && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  // Sent: the password; never the client-only confirmation. Returned: neither, nor the hash.
  const sent = response.request().postDataJSON() as Record<string, unknown>;
  expect(sent.password).toBe(SECRET);
  expect(sent).not.toHaveProperty('passwordConfirmation');
  const text = await response.text();
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain('passwordHash');
  createdUsers.push((JSON.parse(text) as { id: number }).id);
  await expect(toast(page, 'User created')).toBeVisible();
});

test('edit: the password is never prefilled and an untouched one is not sent', async ({ page }) => {
  const id = createdUsers[0];
  expect(id).toBeDefined();
  await page.goto(`/admin/users/${id}/edit`);
  const name = page.getByLabel('Name');
  await expect(name).toHaveValue(`Password User ${RUN}`);
  await expect(passwordInput(page, 'Password')).toHaveValue('');
  await expect(passwordInput(page, 'Confirm password')).toHaveValue('');

  await name.fill(`Password User ${RUN} 2`);
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/admin/users/${id}`) && response.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save' }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ name: `Password User ${RUN} 2` });
  expect(await response.text()).not.toContain(SECRET);
});

test('Set password row action: confirmation checked, sent and never echoed', async ({ page }) => {
  await page.goto('/admin/users');
  const row = page.getByRole('row').filter({ hasText: `Password User ${RUN} 2` });
  await row.getByRole('button', { name: `Set password Password User ${RUN} 2` }).click();
  const dialog = page.getByRole('dialog', { name: 'Set a new password' });
  await expect(dialog).toBeVisible();
  const password = passwordInput(dialog, 'New password');
  const confirmation = passwordInput(dialog, 'Confirm new password');
  await expect(password).toHaveValue('');
  await expect(password).toHaveAttribute('type', 'password');

  await password.fill(`${SECRET}-2`);
  await confirmation.fill(`${SECRET}-3`);
  await dialog.getByRole('button', { name: 'Set password' }).click();
  await expect(dialog.getByText('Passwords do not match')).toBeVisible();

  await confirmation.fill(`${SECRET}-2`);
  const ran = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/admin/users/actions/setPassword') &&
      response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Set password' }).click();
  const response = await ran;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({
    id: createdUsers[0],
    data: { password: `${SECRET}-2`, passwordConfirmation: `${SECRET}-2` },
  });
  expect(await response.text()).not.toContain(SECRET);
  await expect(dialog).toBeHidden();
  await expect(toast(page, 'Password updated')).toBeVisible();
});

test('the order customer picker never offers an undeliverable customer', async ({
  page,
  request,
}) => {
  const created = await request.post(`${API_URL}/customers`, {
    data: {
      name: `Undeliverable ${RUN}`,
      email: `undeliverable.${RUN.toLowerCase()}@example.invalid`,
    },
  });
  expect(created.status()).toBe(201);
  undeliverableId = ((await created.json()) as { id: number }).id;

  await page.goto('/admin/orders/create');
  const customer = page.getByRole('combobox', { name: 'Customer' });
  await customer.click();
  await customer.fill('Ada');
  await expect(page.getByRole('option', { name: 'Ada Lovelace' })).toBeVisible();

  const searched = page.waitForResponse(
    (response) =>
      response.url().includes('/api/admin/orders/options/customer') &&
      response.url().includes('Undeliverable'),
  );
  await customer.fill(`Undeliverable ${RUN}`);
  const response = await searched;
  expect(((await response.json()) as { data: unknown[] }).data).toEqual([]);
  await expect(page.getByRole('option', { name: `Undeliverable ${RUN}` })).toHaveCount(0);
});
