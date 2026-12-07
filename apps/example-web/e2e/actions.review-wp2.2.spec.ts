import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

/**
 * Independent review of WP2.2 (custom actions) in a real browser, see docs/reviews/wp2.2.md.
 * The M2 and M3 tests reproduced findings as `test.fail(...)`; the fix lane (wp/2.12) flipped both
 * to `test(...)` together (the describe is serial).
 * The suite creates its own orders (tagged per run) and removes them afterwards.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `R22${RUN}`;

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${API_URL}/${path}`, { data });
  expect(response.status(), `POST ${path}: ${await response.text()}`).toBeLessThan(300);
  return (await response.json()) as T;
}

const KEYS = ['A', 'B'] as const;
type Key = (typeof KEYS)[number];
const ref = (key: Key) => `${TAG}-${key}`;
const ids = new Map<Key, number>();
let customerId: number | undefined;

test.beforeAll(async ({ request }) => {
  const customer = await post<{ id: number }>(request, 'customers', {
    name: `${TAG} Buyer`,
    email: `review.${RUN.toLowerCase()}@example.test`,
  });
  customerId = customer.id;
  for (const key of KEYS) {
    const order = await post<{ id: number }>(request, 'orders', {
      reference: ref(key),
      customerId,
      total: '12.00',
      status: 'pending',
    });
    ids.set(key, order.id);
  }
});

test.afterAll(async ({ request }) => {
  for (const id of ids.values()) {
    await request.patch(`${API_URL}/orders/${id}`, { data: { status: 'pending' } });
    await request.delete(`${API_URL}/orders/${id}`);
  }
  if (customerId !== undefined) await request.delete(`${API_URL}/customers/${customerId}`);
});

const ordersTable = (page: Page) => page.getByRole('table', { name: 'Orders' });
const row = (page: Page, key: Key) =>
  ordersTable(page)
    .locator('tbody tr')
    .filter({ has: page.getByRole('link', { name: ref(key), exact: true }) });

async function openList(page: Page) {
  await page.goto(`/admin/orders?search=${TAG}`);
  await expect(ordersTable(page).locator('tbody tr')).toHaveCount(KEYS.length);
}

// M2 (docs/reviews/wp2.2.md): the order is delivered elsewhere while the modal is open; the
// server answers 403 (`visible` is enforced) and the panel shows it, but the list is not
// refreshed, so the stale row keeps offering "Mark delivered".
test('M2: a stale modal that fails refreshes the list', async ({ page, request }) => {
  await openList(page);
  await row(page, 'A')
    .getByRole('button', { name: `Mark delivered ${ref('A')}` })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Mark the order as delivered?' });
  await expect(dialog).toBeVisible();
  // Someone else finishes the order meanwhile.
  const patched = await request.patch(`${API_URL}/orders/${ids.get('A')}`, {
    data: { status: 'delivered' },
  });
  expect(patched.status()).toBe(200);
  await dialog.getByRole('button', { name: 'Mark delivered' }).click();
  await expect(dialog.getByRole('alert')).toContainText('not allowed');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, 'A').getByRole('button', { name: /^Mark delivered/ })).toHaveCount(0, {
    timeout: 3000,
  });
});

// M3 (docs/reviews/wp2.2.md): after a successful row action the trigger button disappears (the
// action no longer applies) and focus falls back to <body>: keyboard users lose their place.
test('M3: focus stays in the table after a row action removes its button', async ({ page }) => {
  await openList(page);
  const button = row(page, 'B').getByRole('button', { name: `Mark delivered ${ref('B')}` });
  await button.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Mark the order as delivered?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Mark delivered' }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, 'B').getByRole('button', { name: /^Mark delivered/ })).toHaveCount(0);
  const focused = await page.evaluate(() => document.activeElement?.tagName ?? 'NONE');
  expect(focused).not.toBe('BODY');
});
