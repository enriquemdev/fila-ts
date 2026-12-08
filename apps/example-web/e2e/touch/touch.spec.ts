import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { auditTouch } from './audit';

/**
 * The panel in `touch` density on WebKit at iPad portrait (820×1180), iPad landscape (1180×820)
 * and phone (390×844) sizes (WP2.11; projects in playwright.config.ts). Each page and overlay the
 * consumer uses is audited: no page-level horizontal scroll, every target ≥ 44×44, form controls
 * ≥ 16px, and no serious/critical axe violation.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const TAG = `T211${RUN}`;

interface Created {
  id: number;
}

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${API_URL}/${path}`, { data });
  expect(response.status(), `POST ${path}: ${await response.text()}`).toBeLessThan(300);
  return (await response.json()) as T;
}

let customerId = 0;
const orderIds: number[] = [];
const reference = (n: number) => `${TAG}-${n}`;

test.beforeAll(async ({ request }) => {
  customerId = (
    await post<Created>(request, 'customers', {
      name: `${TAG} Touch Customer`,
      email: `t211.${RUN.toLowerCase()}@example.test`,
    })
  ).id;
  for (const n of [1, 2, 3]) {
    const order = await post<Created>(request, 'orders', {
      reference: reference(n),
      customerId,
      total: '12.50',
      status: 'pending',
    });
    orderIds.push(order.id);
  }
});

test.afterAll(async ({ request }) => {
  for (const id of orderIds) await request.delete(`${API_URL}/orders/${id}`);
  if (customerId) await request.delete(`${API_URL}/customers/${customerId}`);
});

const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 1024;
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator('[data-fila-density="touch"]')).toBeVisible();
}

test('list page, and the navigation drawer below lg', async ({ page }) => {
  await open(page, '/admin/customers');
  await expect(page.getByRole('table', { name: 'Customers' }).getByRole('row')).not.toHaveCount(1);
  await auditTouch(page, 'customers list');

  const toggle = page.getByRole('button', { name: 'Toggle sidebar' });
  if (isNarrow(page)) {
    // No sidebar beside the content: a menu button opens it as a modal drawer.
    await expect(page.locator('aside[data-slot="sidebar"]')).toBeHidden();
    await toggle.click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByRole('link', { name: 'Orders' })).toBeVisible();
    await auditTouch(page, 'navigation drawer');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(toggle).toBeFocused();
  } else {
    await expect(page.locator('aside[data-slot="sidebar"]')).toBeVisible();
  }
});

test('filters: in a bottom sheet on phones, inline otherwise', async ({ page }) => {
  await open(page, `/admin/orders?search=${TAG}`);
  await expect(page.getByRole('link', { name: reference(1) })).toBeVisible();
  const search = page.getByRole('search');
  if (isPhone(page)) {
    await search.getByRole('button', { name: 'Filters' }).click();
    const sheet = page.getByRole('dialog', { name: 'Filter orders' });
    await expect(sheet).toBeVisible();
    await auditTouch(page, 'filters sheet');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  } else {
    await expect(search.getByRole('button', { name: 'Filters' })).toHaveCount(0);
    await auditTouch(page, 'orders list with inline filters');
  }
});

test('row actions collapse into a menu; the action modal fits', async ({ page }) => {
  await open(page, `/admin/orders?search=${TAG}`);
  const row = page.getByRole('row', { name: new RegExp(reference(2)) });
  await row.getByRole('button', { name: `Actions for ${reference(2)}` }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Mark delivered' })).toBeVisible();
  await auditTouch(page, 'row actions menu');

  await menu.getByRole('menuitem', { name: 'Mark delivered' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark the order as delivered?' });
  await expect(dialog.getByRole('textbox', { name: 'Delivery note' })).toBeVisible();
  await auditTouch(page, 'action modal');
  // The dialog fits the viewport (it scrolls inside when taller).
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport && box.y >= 0 && box.y + box.height <= viewport.height).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('create form', async ({ page }) => {
  await open(page, '/admin/customers/create');
  await expect(page.getByRole('textbox', { name: /Name/ })).toBeVisible();
  await auditTouch(page, 'customer create form');
});

test('wizard (create) and edit form', async ({ page }) => {
  await open(page, '/admin/orders/create');
  await expect(page.locator('[data-slot="schema-wizard"]')).toBeVisible();
  await auditTouch(page, 'order wizard');

  await open(page, `/admin/orders/${orderIds[0]}/edit`);
  await expect(page.locator('[data-slot="schema-wizard"]')).toBeVisible();
  await auditTouch(page, 'order edit form');
});

test('view page: infolist and relation manager', async ({ page }) => {
  await open(page, `/admin/customers/${customerId}`);
  const manager = page.locator('[data-slot="relation-manager"]');
  await expect(manager.getByRole('link', { name: reference(1), exact: true })).toBeVisible();
  await auditTouch(page, 'customer view');
});
