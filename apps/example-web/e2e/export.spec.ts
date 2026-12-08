import { readFile } from 'node:fs/promises';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';

/**
 * CSV export (WP2.10, docs/protocol.md §20): the list's "Export CSV" downloads exactly what the
 * table shows (search, sort, filters; every page), and the demo `viewer` does not get it. The
 * default mode navigates to the export after a HEAD preflight (no `window.open`), the path iPad
 * Safari needs: the `webkit` project (PLAYWRIGHT_WEBKIT=1) runs this file in WebKit too. Read-only
 * against fila_test.
 */
test.use({ timezoneId: 'UTC' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;

async function asViewer(context: BrowserContext, baseURL: string | undefined) {
  await context.addCookies([
    { name: 'fila_demo_role', value: 'viewer', url: baseURL ?? 'http://localhost' },
  ]);
}

/** RFC 4180 rows (quotes, doubled quotes, CRLF), without the BOM. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += char;
  }
  return rows;
}

async function download(page: Page): Promise<{ filename: string; bytes: Buffer }> {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  const path = await file.path();
  return { filename: file.suggestedFilename(), bytes: await readFile(path) };
}

test('Export CSV downloads the filtered, sorted table (every page) and stays on the page', async ({
  page,
}) => {
  const filters = encodeURIComponent(
    JSON.stringify([{ field: 'email', operator: 'contains', value: 'example.org' }]),
  );
  const query = `search=Customer&sort=-name&filters=${filters}`;
  await page.goto(`/admin/customers?${query}&perPage=5`);
  const table = page.getByRole('table', { name: 'Customers' });
  await expect(table.getByRole('link', { name: 'Customer 24', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Email' })).toHaveValue('example.org');

  const { filename, bytes } = await download(page);
  expect(filename).toMatch(/^customers-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.csv$/);
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const rows = parseCsv(bytes.subarray(3).toString('utf8'));
  expect(rows[0]).toEqual(['Name', 'Email', 'Phone', 'Created']);

  // The same rows, in the same order, as the list with the table's query (all pages).
  const list = await page.request.get(`${API_URL}/customers?${query}&perPage=100`);
  const expected = ((await list.json()) as { data: { name: string; email: string }[] }).data;
  expect(expected.length).toBeGreaterThan(5);
  expect(rows.slice(1).map((row) => [row[0], row[1]])).toEqual(
    expected.map((customer) => [customer.name, customer.email]),
  );
  // …and the first page of the table is its head.
  const visible = await table.locator('tbody tr').count();
  expect(visible).toBe(5);
  for (const row of rows.slice(1, 6)) {
    await expect(table.getByRole('link', { name: row[0], exact: true })).toBeVisible();
  }
  expect(rows[1]?.[0]).toBe('Customer 24');
  expect(rows.slice(1).every((row) => row[1]?.endsWith('@example.org'))).toBe(true);
  // Dates are ISO UTC; an empty phone is an empty cell.
  expect(rows[1]?.[3]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  expect(rows.slice(1).some((row) => row[2] === '')).toBe(true);
  expect(rows.slice(1).some((row) => row[2]?.startsWith("'+1 555"))).toBe(true);

  // Still on the list (the download never navigated the page away).
  expect(new URL(page.url()).pathname).toBe('/admin/customers');
  await expect(page.getByText('Export started')).toBeVisible();
});

test('Export CSV follows a filter changed in the UI', async ({ page }) => {
  await page.goto('/admin/customers?sort=name');
  const table = page.getByRole('table', { name: 'Customers' });
  await expect(table.getByRole('link', { name: 'Customer 02', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Email' }).fill('customer01@');
  await expect(table.getByRole('link', { name: 'Customer 02', exact: true })).toHaveCount(0);
  const { bytes } = await download(page);
  const rows = parseCsv(bytes.subarray(3).toString('utf8'));
  expect(rows.slice(1).map((row) => row[0])).toEqual(['Customer 01']);
});

test('the viewer gets no Export button, and the API refuses the export (403)', async ({
  page,
  context,
  baseURL,
}) => {
  await asViewer(context, baseURL);
  await page.goto('/admin/customers');
  const table = page.getByRole('table', { name: 'Customers' });
  await expect(table.getByRole('link').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
  const denied = await page.request.get(`${API_URL}/customers/export/csv`);
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ code: 'forbidden' });
});

test('resources without export have no button (products)', async ({ page }) => {
  await page.goto('/admin/products');
  await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Products' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
});

test('a navigated export that fails downloads the error as a text file; the panel stays (review WP2.10 M3)', async ({
  page,
}) => {
  await page.goto('/admin/customers');
  await expect(page.getByRole('table', { name: 'Customers' })).toBeVisible();
  // What `exportMode: 'navigate'` does after its HEAD, with a GET that fails anyway (400 here: an
  // export has no pages): a same-tab link to the export. Chrome and WebKit both download it (a
  // non-2xx attachment would replace the tab in Chrome, hence the 200).
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate((url) => {
      const anchor = document.createElement('a');
      anchor.href = url;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    }, `${API_URL}/customers/export/csv?page=1`),
  ]);
  expect(file.suggestedFilename()).toBe('customers-export-error.txt');
  const text = await readFile(await file.path(), 'utf8');
  expect(text).toMatch(/^Invalid query: An export has no pagination\r\n$/);
  expect(new URL(page.url()).pathname).toBe('/admin/customers');
  await expect(page.getByRole('table', { name: 'Customers' })).toBeVisible();
});
