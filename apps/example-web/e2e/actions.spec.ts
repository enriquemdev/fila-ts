import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

/**
 * Custom actions in the panel (WP2.2, docs/protocol.md §13) against the real API: the three
 * `orders` actions (row `markDelivered` with a form, header `exportSummary`, bulk `cancel` with a
 * confirmation form) and the read-only `viewer`, who sees no write buttons. The suite creates its
 * own orders, tagged with a per-run token, scopes the list to them with the search, and removes
 * them afterwards.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `A22${RUN}`;

interface Created {
  id: number;
}

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${API_URL}/${path}`, { data });
  expect(response.status(), `POST ${path}: ${await response.text()}`).toBeLessThan(300);
  return (await response.json()) as T;
}

async function getOrder(request: APIRequestContext, id: number) {
  const response = await request.get(`${API_URL}/orders/${id}`);
  expect(response.status()).toBe(200);
  type Order = { status: string; notes: string | null };
  const body = (await response.json()) as Order | { data: Order };
  return 'data' in body ? body.data : body;
}

/** pending / processing / pending / shipped / delivered. */
const ORDERS = [
  ['A', 'pending'],
  ['B', 'processing'],
  ['C', 'pending'],
  ['D', 'shipped'],
  ['E', 'delivered'],
] as const;
type Key = (typeof ORDERS)[number][0];
const ref = (key: Key) => `${TAG}-${key}`;
const ids = new Map<Key, number>();
let customerId: number | undefined;

test.beforeAll(async ({ request }) => {
  const customer = await post<Created>(request, 'customers', {
    name: `${TAG} Buyer`,
    email: `buyer.${RUN.toLowerCase()}@example.test`,
  });
  customerId = customer.id;
  for (const [key, status] of ORDERS) {
    const order = await post<Created>(request, 'orders', {
      reference: ref(key),
      customerId,
      total: '25.00',
      status,
    });
    ids.set(key, order.id);
  }
});

test.afterAll(async ({ request }) => {
  // Shipped and delivered orders cannot be deleted (policy): back to pending first.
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
const toast = (page: Page, text: string | RegExp) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });

async function openList(page: Page) {
  await page.goto(`/admin/orders?search=${TAG}`);
  await expect(ordersTable(page).locator('tbody tr')).toHaveCount(ORDERS.length);
}

test('row action: mark delivered from the table, with its form', async ({ page, request }) => {
  await openList(page);
  // Shown only where it applies: not on finished orders (`visible`).
  await expect(
    row(page, 'D').getByRole('button', { name: `Mark delivered ${ref('D')}` }),
  ).toBeVisible();
  await expect(row(page, 'E').getByRole('button', { name: /^Mark delivered/ })).toHaveCount(0);

  await row(page, 'A')
    .getByRole('button', { name: `Mark delivered ${ref('A')}` })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Mark the order as delivered?' });
  await dialog.getByRole('textbox', { name: 'Delivery note' }).fill('Left with the neighbour');
  await dialog.getByRole('button', { name: 'Mark delivered' }).click();

  await expect(dialog).toBeHidden();
  await expect(toast(page, 'Order delivered')).toBeVisible();
  // Refine's cache is refreshed: the row reads again and the action is gone.
  await expect(row(page, 'A')).toContainText('Delivered');
  await expect(row(page, 'A').getByRole('button', { name: /^Mark delivered/ })).toHaveCount(0);

  const order = await getOrder(request, ids.get('A') as number);
  expect(order.status).toBe('delivered');
  expect(order.notes).toContain('Delivered: Left with the neighbour');
});

test('row action from the view header', async ({ page, request }) => {
  await page.goto(`/admin/orders/${ids.get('B')}`);
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Mark delivered' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark the order as delivered?' });
  await dialog.getByRole('button', { name: 'Mark delivered' }).click();

  await expect(toast(page, 'Order delivered')).toBeVisible();
  await expect(main.getByRole('button', { name: 'Mark delivered' })).toHaveCount(0);
  expect((await getOrder(request, ids.get('B') as number)).status).toBe('delivered');
});

test('header action: export summary answers with its own notification', async ({ page }) => {
  await openList(page);
  await page.getByRole('button', { name: 'Export summary' }).click();
  await expect(toast(page, /^\d+ orders?/)).toBeVisible();
});

test('bulk action: cancel with a reason, skipping the orders it does not apply to', async ({
  page,
  request,
}) => {
  await openList(page);
  const grid = ordersTable(page);
  for (const key of ['C', 'D', 'E'] as const) {
    await grid.getByRole('checkbox', { name: `Select ${ref(key)}` }).check();
  }
  await page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: 'Cancel orders' })
    .click();

  const dialog = page.getByRole('dialog', { name: 'Cancel the selected orders?' });
  const reason = dialog.getByRole('textbox', { name: /^Reason/ });
  await reason.fill('no');
  await dialog.getByRole('button', { name: 'Cancel orders' }).click();
  await expect(dialog).toContainText('Enter a reason (3 characters or more)');
  await expect(dialog).toBeVisible();

  await reason.fill('Customer request');
  await dialog.getByRole('button', { name: 'Cancel orders' }).click();
  await expect(dialog).toBeHidden();
  // C cancelled; D (shipped: policy) and E (delivered: not visible) skipped.
  const notice = toast(page, 'Cancelled 1 order');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('2 orders skipped');
  await expect(row(page, 'C')).toContainText('Cancelled');
  await expect(row(page, 'D')).toContainText('Shipped');
  await expect(page.getByRole('region', { name: 'Bulk actions' })).toHaveCount(0);

  expect((await getOrder(request, ids.get('C') as number)).notes).toContain(
    'Cancelled: Customer request',
  );
  expect((await getOrder(request, ids.get('D') as number)).status).toBe('shipped');
});

test('the viewer sees no write buttons, only the actions it may run', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: 'fila_demo_role', value: 'viewer', url: baseURL ?? 'http://localhost' },
  ]);
  await openList(page);
  const main = page.getByRole('main');
  await expect(main.getByRole('button', { name: 'Export summary' })).toBeVisible();
  await expect(main.getByRole('link', { name: /^New order/ })).toHaveCount(0);
  await expect(main.getByRole('button', { name: /^Mark delivered/ })).toHaveCount(0);
  await expect(main.getByRole('link', { name: /^Edit / })).toHaveCount(0);
  await expect(main.getByRole('button', { name: /^Delete / })).toHaveCount(0);
  await expect(ordersTable(page).getByRole('checkbox')).toHaveCount(0);
  await expect(row(page, 'D').getByRole('link', { name: `View ${ref('D')}` })).toBeVisible();

  // The view page of an order the action applies to (shipped): read-only header.
  await page.goto(`/admin/orders/${ids.get('D')}`);
  await expect(main.getByRole('heading', { name: ref('D') })).toBeVisible();
  for (const name of ['Edit', 'Delete', 'Mark delivered']) {
    await expect(main.getByRole('link', { name, exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
});
