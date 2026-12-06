import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * Smoke test of the admin (WP1.7): every resource goes through the generic panel (FilaPanel +
 * ResourceTable + ResourceForm) and FilaModule's generated endpoints with no code of its own —
 * list, create, search, edit and delete. Records carry a per-run token so the suite does not depend
 * on (nor leave behind) other data; orders pick "Ada Lovelace" from the Playwright seed.
 */
test.describe.configure({ mode: 'serial' });

const RUN = Date.now().toString(36).toUpperCase();
const TAG = `S17${RUN}`;
const tag = TAG.toLowerCase();

let browserErrors: string[] = [];
test.beforeEach(({ page }) => {
  browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    // No 4xx/5xx is expected in this happy path: a failed request must fail the test too.
    if (message.type() === 'error') {
      browserErrors.push(`console.error: ${message.text()}`);
    }
  });
});
test.afterEach(() => {
  expect(browserErrors).toEqual([]);
});

interface Smoke {
  /** Resource name (URL segment). */
  name: string;
  label: string;
  pluralLabel: string;
  /** Record title after create and after edit. */
  title: string;
  edited: string;
  fill: (page: Page) => Promise<void>;
  edit: (page: Page) => Promise<void>;
}

// Scoped to the visible form: the list's hidden filter inputs (kept by Activity) share labels.
const field = (page: Page, label: string): Locator =>
  page.getByRole('form').getByLabel(label, { exact: true });

async function pick(page: Page, label: string, option: string, search?: string) {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  if (search) await box.fill(search);
  await page.getByRole('option', { name: option, exact: true }).click();
}

const resources: Smoke[] = [
  {
    name: 'customers',
    label: 'Customer',
    pluralLabel: 'Customers',
    title: `${TAG} Customer`,
    edited: `${TAG} Customer (edited)`,
    fill: async (page) => {
      await field(page, 'Name').fill(`${TAG} Customer`);
      await field(page, 'Email').fill(`${tag}@example.test`);
      await field(page, 'Phone').fill('+1 555 0100');
    },
    edit: (page) => field(page, 'Name').fill(`${TAG} Customer (edited)`),
  },
  {
    name: 'products',
    label: 'Product',
    pluralLabel: 'Products',
    title: `${TAG} Mug`,
    edited: `${TAG} Big mug`,
    fill: async (page) => {
      await field(page, 'Name').fill(`${TAG} Mug`);
      await field(page, 'SKU').fill(`${TAG}-MUG`);
      await field(page, 'Price').fill('9.90');
      await field(page, 'Stock').fill('3');
    },
    edit: (page) => field(page, 'Name').fill(`${TAG} Big mug`),
  },
  {
    name: 'orders',
    label: 'Order',
    pluralLabel: 'Orders',
    title: `${TAG}-ORD`,
    edited: `${TAG}-ORD-2`,
    fill: async (page) => {
      await field(page, 'Reference').fill(`${TAG}-ORD`);
      await pick(page, 'Customer', 'Ada Lovelace', 'Ada Lovelace');
      await field(page, 'Total').fill('42.00');
      // A wizard: the status and notes step comes next (its defaults are fine).
      await page.getByRole('button', { name: 'Next' }).click();
    },
    edit: async (page) => {
      await field(page, 'Reference').fill(`${TAG}-ORD-2`);
      // Edit reaches any wizard step directly.
      await page
        .getByRole('navigation', { name: 'Steps' })
        .getByRole('button', { name: /Details/ })
        .click();
      // Not shipped/delivered: those orders cannot be deleted (example policy, WP2.1).
      await pick(page, 'Status', 'Processing');
    },
  },
  {
    name: 'users',
    label: 'User',
    pluralLabel: 'Users',
    title: `${TAG} User`,
    edited: `${TAG} Admin`,
    fill: async (page) => {
      await field(page, 'Name').fill(`${TAG} User`);
      await field(page, 'Email').fill(`${tag}.user@example.test`);
    },
    edit: async (page) => {
      await field(page, 'Name').fill(`${TAG} Admin`);
      await pick(page, 'Role', 'Admin');
    },
  },
];

const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });

for (const r of resources) {
  test(`${r.name}: list, create, search, edit and delete`, async ({ page }) => {
    const table = page.getByRole('table', { name: r.pluralLabel });
    const heading = page.getByRole('heading', { level: 1 });

    // List
    await page.goto(`/admin/${r.name}`);
    await expect(heading).toHaveText(r.pluralLabel);

    // Create
    // `.first()`: with an empty list the empty state adds a second "New …" link (WP2.1 review N6).
    await page
      .getByRole('link', { name: `New ${r.label.toLowerCase()}` })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/admin/${r.name}/create$`));
    await expect(heading).toHaveText(`Create ${r.label.toLowerCase()}`);
    await r.fill(page);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(toast(page, `${r.label} created`)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/admin/${r.name}(\\?|$)`));

    // Search
    await page.getByRole('searchbox', { name: `Search ${r.pluralLabel.toLowerCase()}` }).fill(TAG);
    await expect(page).toHaveURL(new RegExp(`search=${TAG}`));
    await expect(table.getByRole('link', { name: r.title, exact: true })).toBeVisible();
    await expect(table.locator('tbody tr')).toHaveCount(1);

    // Edit
    await table.getByRole('link', { name: `Edit ${r.title}` }).click();
    await expect(heading).toHaveText(`Edit ${r.title}`);
    await r.edit(page);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(toast(page, `${r.label} saved`)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/admin/${r.name}(\\?|$)`));

    // Delete
    await page.goto(`/admin/${r.name}?search=${TAG}`);
    await expect(table.getByRole('link', { name: r.edited, exact: true })).toBeVisible();
    await page.getByRole('button', { name: `Delete ${r.edited}` }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await expect(toast(page, `${r.label} deleted`)).toBeVisible();
    await expect(page.getByText(`No ${r.pluralLabel.toLowerCase()} found`)).toBeVisible();
  });
}
