import { type BrowserContext, expect, type Page, test } from '@playwright/test';

/**
 * Policies in the panel (WP2.1): the demo API's synthetic `viewer` role (cookie `fila_demo_role`,
 * see apps/example-api/src/fila/demo-user.ts) is read-only and does not see `users`. The panel
 * reads its abilities from `GET /_me`; the server stays the authority (403). Read-only against
 * fila_test.
 */
const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });

async function asViewer(context: BrowserContext, baseURL: string | undefined) {
  // Cookies are per host, not per port: the API on another port receives it too.
  await context.addCookies([
    { name: 'fila_demo_role', value: 'viewer', url: baseURL ?? 'http://localhost' },
  ]);
}

test('the admin sees every resource', async ({ page }) => {
  await page.goto('/admin');
  await expect(nav(page).getByRole('link')).toHaveText([
    'Dashboard',
    'Customers',
    'Products',
    'Orders',
    'Users',
  ]);
});

test('the viewer does not see resources without viewAny', async ({ page, context, baseURL }) => {
  await asViewer(context, baseURL);
  await page.goto('/admin');
  await expect(nav(page).getByRole('link')).toHaveText([
    'Dashboard',
    'Customers',
    'Products',
    'Orders',
  ]);
  await expect(page.getByRole('main').getByRole('link', { name: 'Users' })).toHaveCount(0);

  await page.goto('/admin/users');
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'You do not have permission to list users.',
  );
});

test('the viewer cannot open create or edit pages', async ({ page, context, baseURL }) => {
  await asViewer(context, baseURL);
  await page.goto('/admin/customers/create');
  const create = page.getByRole('main').getByRole('alert');
  await expect(create).toContainText('You do not have permission to create customers.');
  await expect(page.getByRole('button', { name: 'Create' })).toHaveCount(0);
  await create.getByRole('link', { name: 'Back to customers' }).click();
  await expect(page).toHaveURL(/\/admin\/customers$/);

  const list = await page.request.get(`${API_URL}/customers?search=Ada%20Lovelace`);
  const [ada] = ((await list.json()) as { data: { id: number }[] }).data;
  expect(ada).toBeDefined();
  await page.goto(`/admin/customers/${ada?.id}/edit`);
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'You do not have permission to edit this customer.',
  );
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
});

test('a write forced from the viewer’s browser is 403', async ({ page, context, baseURL }) => {
  await asViewer(context, baseURL);
  await page.goto('/admin/customers');
  const result = await page.evaluate(async (url) => {
    const response = await fetch(`${url}/customers`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      // Invalid on purpose: the policy answers before the body is validated.
      body: JSON.stringify({ name: '' }),
    });
    return { status: response.status, body: await response.json() };
  }, API_URL);
  expect(result).toEqual({
    status: 403,
    body: { statusCode: 403, code: 'forbidden', message: expect.any(String) },
  });
});
