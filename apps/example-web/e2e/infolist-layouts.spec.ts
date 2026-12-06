import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

/**
 * Infolist, view page and schema layouts (WP2.3) on `orders`, against the real API: the view page
 * (sections, `copyable`, `link` to the customer), a form in tabs that saves a field of an inactive
 * tab, and a create wizard that does not advance past an invalid step. Records carry a per-run tag
 * and are removed afterwards.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `W23${RUN}`;
const BUYER = `${TAG} Buyer`;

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

let customerId = 0;
let orderId = 0;

test.beforeAll(async ({ request }) => {
  customerId = (
    await post<{ id: number }>(request, 'customers', {
      name: BUYER,
      email: `buyer.${RUN.toLowerCase()}@example.test`,
    })
  ).id;
  orderId = (
    await post<{ id: number }>(request, 'orders', {
      reference: `${TAG}-ORD`,
      customerId,
      total: '120.50',
      status: 'shipped',
      notes: 'Leave at the door',
    })
  ).id;
});

test.afterAll(async ({ request }) => {
  const orders = await request.get(`${API_URL}/orders?search=${TAG}`);
  for (const order of ((await orders.json()) as { data: { id: number }[] }).data) {
    await request.delete(`${API_URL}/orders/${order.id}`);
  }
  await request.delete(`${API_URL}/customers/${customerId}`);
});

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });
const steps = (page: Page) => page.getByRole('navigation', { name: 'Steps' });

async function expectNoAxeViolations(page: Page, label: string) {
  await page.addScriptTag({ content: axeSource });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const violations = await page.evaluate(async () => {
      // biome-ignore lint/suspicious/noExplicitAny: axe is injected as a global.
      const axe = (window as any).axe;
      const result = await axe.run(document.querySelector('main'), {
        runOnly: {
          type: 'tag',
          values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
        },
        rules: { 'label-content-name-mismatch': { enabled: true } },
      });
      return result.violations.map(
        (v: { id: string; nodes: { target: string[] }[] }) =>
          `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
      );
    });
    expect(violations, `${label} (${scheme})`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('view of an order: sections, copyable reference and a link to the customer', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`/admin/orders?search=${TAG}`);
  await page
    .getByRole('table', { name: 'Orders' })
    .getByRole('link', { name: `${TAG}-ORD`, exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${orderId}$`));
  await expect(heading(page)).toHaveText(`${TAG}-ORD`);

  const summary = page.getByRole('region', { name: 'Order' });
  await expect(summary).toContainText('Shipped');
  await expect(summary).toContainText('120.50');
  await expect(page.getByRole('region', { name: 'Notes' })).toContainText('Leave at the door');

  // A collapsed section opens on demand.
  const history = page.getByRole('button', { name: 'History' });
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Updated', { exact: true })).toBeHidden();
  await history.click();
  await expect(page.getByText('Updated', { exact: true })).toBeVisible();

  await expectNoAxeViolations(page, 'order view');

  // `copyable` copies the plain value.
  await summary.getByRole('button', { name: 'Copy Reference' }).click();
  await expect(summary.getByRole('button', { name: 'Copied Reference' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${TAG}-ORD`);

  // `link` opens the related customer's view page.
  await page.getByRole('link', { name: BUYER, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/customers/${customerId}$`));
  await expect(heading(page)).toHaveText(BUYER);
});

test('form in tabs saves a field of a tab that is not active', async ({ page }) => {
  await page.goto(`/admin/orders/${orderId}/edit`);
  await expect(heading(page)).toHaveText(`Edit ${TAG}-ORD`);
  // Edit: every wizard step is reachable and Save is available on each one.
  await steps(page)
    .getByRole('button', { name: /Details/ })
    .click();

  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByRole('textbox', { name: 'Notes' }).fill('Ring twice');
  await page.getByRole('tab', { name: 'Status' }).click();
  await expect(page.getByRole('textbox', { name: 'Notes' })).toBeHidden();
  await page.getByRole('combobox', { name: 'Status' }).click();
  await page.getByRole('option', { name: 'Delivered' }).click();

  const patch = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === `/api/admin/orders/${orderId}` && req.method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save' }).click();
  expect((await patch).postDataJSON()).toEqual({ status: 'delivered', notes: 'Ring twice' });
  await expect(toast(page, 'Order saved')).toBeVisible();

  await page.goto(`/admin/orders/${orderId}`);
  await expect(page.getByRole('region', { name: 'Notes' })).toContainText('Ring twice');
  await expect(page.getByRole('region', { name: 'Order' })).toContainText('Delivered');
});

test('the create wizard does not advance past an invalid step', async ({ page }) => {
  await page.goto('/admin/orders/create');
  await expect(heading(page)).toHaveText('Create order');
  const orderStep = steps(page).getByRole('button', { name: /Order/ });
  const detailsStep = steps(page).getByRole('button', { name: /Details/ });
  await expect(orderStep).toHaveAttribute('aria-current', 'step');
  await expect(page.getByRole('button', { name: 'Create' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Reference must have at least 3 characters')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Reference' })).toBeFocused();
  await expect(orderStep).toHaveAttribute('aria-current', 'step');
  await expect(page.getByRole('combobox', { name: 'Status' })).toBeHidden();
  // A later step cannot be reached from the step list either.
  await detailsStep.click();
  await expect(orderStep).toHaveAttribute('aria-current', 'step');

  await page.getByRole('textbox', { name: 'Reference' }).fill(`${TAG}-WIZ`);
  const customer = page.getByRole('combobox', { name: 'Customer' });
  await customer.click();
  await customer.fill(BUYER);
  await page.getByRole('option', { name: BUYER, exact: true }).click();
  await page.getByRole('textbox', { name: 'Total' }).fill('10.00');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(detailsStep).toHaveAttribute('aria-current', 'step');
  await expectNoAxeViolations(page, 'create wizard, step 2');

  // Back keeps the values of the first step; the whole form is sent at the end.
  await page.getByRole('button', { name: 'Previous' }).click();
  await expect(page.getByRole('textbox', { name: 'Reference' })).toHaveValue(`${TAG}-WIZ`);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByRole('textbox', { name: 'Notes' }).fill('Wizard order');

  const created = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/admin/orders' && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({
    reference: `${TAG}-WIZ`,
    customerId,
    total: '10.00',
    status: 'pending',
    notes: 'Wizard order',
  });
  await expect(toast(page, 'Order created')).toBeVisible();
});
