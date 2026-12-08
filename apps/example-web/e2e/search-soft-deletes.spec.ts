import { type APIRequestContext, expect, test } from '@playwright/test';

/**
 * Global search + soft deletes (WP2.6, docs/protocol.md §17, §18):
 * find a customer with Cmd+K / Ctrl+K, open it, delete it, see it in the trash and restore it.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `SD26${RUN}`;
const customerName = `${TAG} Rosalind Franklin`;
const customerEmail = `sd26.${RUN.toLowerCase()}@example.test`;

let customerId: number | undefined;

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${API_URL}/${path}`, { data });
  expect(response.status(), `POST ${path}: ${await response.text()}`).toBeLessThan(300);
  return (await response.json()) as T;
}

test.beforeAll(async ({ request }) => {
  const created = await post<{ id: number }>(request, 'customers', {
    name: customerName,
    email: customerEmail,
    phone: '+1-555-2600',
  });
  customerId = created.id;
});

test.afterAll(async ({ request }) => {
  if (customerId === undefined) return;
  // Soft-delete (if still active) and permanently remove so no test data remains.
  await request.delete(`${API_URL}/customers/${customerId}`);
  await request.post(`${API_URL}/customers/actions/forceDelete`, { data: { id: customerId } });
});

let browserErrors: string[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(`console.error: ${message.text()}`);
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
});

test('find a customer with Cmd+K, delete it, see it in the trash and restore it', async ({
  page,
}) => {
  // 1. Open the panel home and trigger Global Search via Cmd+K / Ctrl+K.
  await page.goto('/admin');
  await expect(page.getByRole('button', { name: 'Search' })).toBeVisible();
  const searchInput = page.getByRole('combobox', { name: 'Global search' });
  // The shortcut listener is attached after hydration; a press that lands earlier is lost, so
  // retry the press until the dialog opens (the shortcut itself is what is under test).
  await expect(async () => {
    if (!(await searchInput.isVisible())) await page.keyboard.press('ControlOrMeta+k');
    await expect(searchInput).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await searchInput.fill(TAG);

  // Result appears in the Customers group with its email detail.
  const option = page.getByRole('option', { name: new RegExp(customerName) });
  await expect(option).toBeVisible();
  await expect(option).toContainText(`Email: ${customerEmail}`);

  // 2. Press Enter to navigate to the customer's View page.
  await searchInput.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/admin/customers/${customerId}$`));
  await expect(page.getByRole('heading', { name: customerName })).toBeVisible();

  // 3. Soft-delete the customer from its View page.
  await page.getByRole('button', { name: 'Delete' }).click();
  const deleteDialog = page.getByRole('alertdialog');
  await expect(deleteDialog).toContainText(/moved to the trash/i);
  await deleteDialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Customer deleted')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/customers$/);

  // 4. Active list no longer shows the customer; switch Trash filter to "Only trashed".
  const tableSearch = page.getByRole('searchbox', { name: 'Search customers' });
  await tableSearch.fill(TAG);
  await expect(page.getByText('No customers found')).toBeVisible();

  await page.getByRole('combobox', { name: /Trash/i }).click();
  await page.getByRole('option', { name: 'Only trashed' }).click();
  await expect(page).toHaveURL(/trashed=only/);

  const table = page.getByRole('table', { name: 'Customers' });
  await expect(table.getByRole('link', { name: customerName, exact: true })).toBeVisible();
  await expect(table.getByRole('button', { name: `Force delete ${customerName}` })).toBeVisible();

  // 5. Restore the customer from the trash.
  await table.getByRole('button', { name: `Restore ${customerName}` }).click();
  const restoreDialog = page.getByRole('alertdialog');
  await restoreDialog.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Restore: done')).toBeVisible();
  await expect(table.getByRole('link', { name: customerName, exact: true })).toHaveCount(0);

  // 6. Switch back to "Without trashed" and confirm the customer is active and searchable via Cmd+K.
  await page.getByRole('combobox', { name: /Trash/i }).click();
  await page.getByRole('option', { name: 'Without trashed' }).click();
  await expect(table.getByRole('link', { name: customerName, exact: true })).toBeVisible();

  await page.keyboard.press('ControlOrMeta+k');
  const searchAgain = page.getByRole('combobox', { name: 'Global search' });
  await searchAgain.fill(TAG);
  await expect(page.getByRole('option', { name: new RegExp(customerName) })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a trashed customer cannot be edited: its Edit page is closed and its View offers only restore', async ({
  page,
  request,
}) => {
  expect(customerId).toBeDefined();
  const trashed = await request.delete(`${API_URL}/customers/${customerId}`);
  expect(trashed.status()).toBe(200);
  try {
    // The record's abilities follow the trash (§12.4): no update, no delete, restore allowed.
    const record = await (await request.get(`${API_URL}/customers/${customerId}`)).json();
    expect(record.$abilities).toMatchObject({ update: false, delete: false, restore: true });

    await page.goto(`/admin/customers/${customerId}/edit`);
    await expect(page.getByRole('heading', { name: 'Not allowed' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);

    await page.goto(`/admin/customers/${customerId}`);
    await expect(page.getByRole('heading', { name: customerName })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);
  } finally {
    await request.post(`${API_URL}/customers/actions/restore`, { data: { id: customerId } });
  }
});
