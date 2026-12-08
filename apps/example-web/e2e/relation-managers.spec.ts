import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

/**
 * Relation managers in the panel (WP2.5, docs/protocol.md §16): `customers` → `orders`.
 *
 * Seeds a dedicated customer with 12 orders (enough to paginate past `orders`'s default 10/page)
 * plus a second customer with 1 order to verify parent isolation, then tests:
 * - Customer View: read-only Orders relation manager (lists only this customer's orders, search,
 *   pagination, view link, no write buttons or selection checkboxes);
 * - Customer Edit: editable Orders relation manager ("New order" opens `/admin/orders/create?customerId=<id>`
 *   with the customer prefilled, creating a new order that shows up under that customer).
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `RM25${RUN}`;

interface Created {
  id: number;
}

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${API_URL}/${path}`, { data });
  expect(response.status(), `POST ${path}: ${await response.text()}`).toBeLessThan(300);
  return (await response.json()) as T;
}

let primaryCustomerId: number | undefined;
let otherCustomerId: number | undefined;
const primaryCustomerName = `${TAG} Primary Customer`;
const createdOrderIds: number[] = [];
const orderRef = (n: number) => `${TAG}-${String(n).padStart(2, '0')}`;
const otherOrderRef = `${TAG}-OTHER`;
const newOrderRef = `${TAG}-CREATED`;

test.beforeAll(async ({ request }) => {
  const primary = await post<Created>(request, 'customers', {
    name: primaryCustomerName,
    email: `rm25.primary.${RUN.toLowerCase()}@example.test`,
  });
  primaryCustomerId = primary.id;

  const other = await post<Created>(request, 'customers', {
    name: `${TAG} Other Customer`,
    email: `rm25.other.${RUN.toLowerCase()}@example.test`,
  });
  otherCustomerId = other.id;

  // 12 orders for the primary customer (orders' defaultPerPage is 10 → 2 pages).
  for (let i = 1; i <= 12; i++) {
    const order = await post<Created>(request, 'orders', {
      reference: orderRef(i),
      customerId: primaryCustomerId,
      total: `${i * 10}.00`,
      status: 'pending',
    });
    createdOrderIds.push(order.id);
  }

  // 1 order for the other customer: must never appear in the primary customer's relation manager.
  const otherOrder = await post<Created>(request, 'orders', {
    reference: otherOrderRef,
    customerId: otherCustomerId,
    total: '99.00',
    status: 'pending',
  });
  createdOrderIds.push(otherOrder.id);
});

test.afterAll(async ({ request }) => {
  // Also find and remove the order created via the UI (if any).
  const search = await request.get(`${API_URL}/orders?search=${encodeURIComponent(newOrderRef)}`);
  if (search.ok()) {
    const body = (await search.json()) as { data?: { id: number }[] };
    for (const item of body.data ?? []) createdOrderIds.push(item.id);
  }
  for (const id of createdOrderIds) {
    await request.patch(`${API_URL}/orders/${id}`, { data: { status: 'pending' } });
    await request.delete(`${API_URL}/orders/${id}`);
  }
  if (primaryCustomerId !== undefined) {
    await request.delete(`${API_URL}/customers/${primaryCustomerId}`);
  }
  if (otherCustomerId !== undefined) {
    await request.delete(`${API_URL}/customers/${otherCustomerId}`);
  }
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

const ordersRegion = (page: Page) => page.getByRole('region', { name: 'Orders' });

test('view page lists, searches and paginates only the customer orders in read-only mode', async ({
  page,
}) => {
  expect(primaryCustomerId).toBeDefined();
  await page.goto(`/admin/customers/${primaryCustomerId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(primaryCustomerName);

  const section = ordersRegion(page);
  await expect(section.getByRole('heading', { level: 2, name: 'Orders' })).toBeVisible();
  const table = section.getByRole('table', { name: 'Orders' });
  await expect(table).toBeVisible();

  // Default sort is createdAt desc (12..3 on page 1, 2..1 on page 2).
  await expect(table.getByRole('link', { name: orderRef(12), exact: true })).toBeVisible();
  await expect(table.getByRole('link', { name: otherOrderRef, exact: true })).toHaveCount(0);

  // Read-only on View (`readOnlyOnView: true`): no create, edit, delete, or bulk checkboxes.
  await expect(section.getByRole('link', { name: /New order/i })).toHaveCount(0);
  await expect(section.getByRole('checkbox')).toHaveCount(0);
  await expect(table.getByRole('link', { name: new RegExp(`^Edit ${TAG}`) })).toHaveCount(0);
  await expect(table.getByRole('button', { name: new RegExp(`^Delete ${TAG}`) })).toHaveCount(0);

  // Paginate to page 2 (total 12 → 10 on page 1, 2 on page 2).
  const pagination = section.getByRole('navigation', { name: 'Pagination' });
  await expect(pagination).toContainText('Showing 1–10 of 12');
  await expect(pagination).toContainText('Page 1 of 2');
  await pagination.getByRole('button', { name: 'Next page' }).click();
  await expect(pagination).toContainText('Showing 11–12 of 12');
  await expect(pagination).toContainText('Page 2 of 2');
  await expect(table.getByRole('link', { name: orderRef(1), exact: true })).toBeVisible();

  // Search inside the relation manager (never alters the customer view URL).
  const searchBox = section.getByRole('searchbox', { name: 'Search orders' });
  await searchBox.fill(orderRef(5));
  await searchBox.press('Enter');
  await expect(pagination).toContainText('Showing 1–1 of 1');
  await expect(table.getByRole('link', { name: orderRef(5), exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/admin/customers/${primaryCustomerId}$`));

  // Searching for the other customer's order yields nothing (server FK scope cannot be escaped).
  await searchBox.fill(otherOrderRef);
  await searchBox.press('Enter');
  await expect(section.getByText('No orders found')).toBeVisible();
});

test('edit page opens target create with ?customerId=<id> prefilled, creates an order and returns to the customer', async ({
  page,
}) => {
  expect(primaryCustomerId).toBeDefined();
  await page.goto(`/admin/customers/${primaryCustomerId}/edit`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Edit ${primaryCustomerName}`);

  const section = ordersRegion(page);
  const newOrderLink = section.getByRole('link', { name: /New order/i });
  const returnTo = encodeURIComponent(`/admin/customers/${primaryCustomerId}/edit`);
  await expect(newOrderLink).toHaveAttribute(
    'href',
    `/admin/orders/create?customerId=${primaryCustomerId}&returnTo=${returnTo}`,
  );
  await newOrderLink.click();

  await expect(page).toHaveURL(
    new RegExp(`/admin/orders/create\\?customerId=${primaryCustomerId}&returnTo=`),
  );
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create order');

  // Customer combobox is prefilled with the primary customer's name.
  await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveValue(primaryCustomerName);

  // Complete the order wizard (step 1: Reference + Total → Next → step 2: Create).
  await page.getByLabel('Reference').fill(newOrderRef);
  await page.getByLabel('Total').fill('123.45');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Create' }).click();

  // Back on the customer's edit page (review WP2.5 M1), with the new order in its manager.
  await expect(page).toHaveURL(new RegExp(`/admin/customers/${primaryCustomerId}/edit$`));
  const sectionAfter = ordersRegion(page);
  await expect(
    sectionAfter.getByRole('table', { name: 'Orders' }).getByRole('link', {
      name: newOrderRef,
      exact: true,
    }),
  ).toBeVisible();
  await expect(sectionAfter.getByRole('navigation', { name: 'Pagination' })).toContainText('of 13');
});
