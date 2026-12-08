import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * Host CSS coexistence (WP2.11). /host-conflict mounts a panel inside a "host app" whose stylesheet
 * (`src/app/host-conflict/hostile.css`) has unlayered global element rules (`a { color }`,
 * `button {}`, `* { box-sizing: content-box }`, `input {}`, `h1 {}`, `table {}`) and its own
 * `--muted`/`--border`/`--radius`/`--primary` with other values; the host maps
 * `--fila-primary: var(--brand)` on a wrapper. Inside the panel fila's values win (computed
 * styles); outside it, the host's elements keep the host's styles. Runs in Chrome and WebKit.
 */

const BRAND = 'rgb(31, 81, 48)';

/** The computed value of a CSS expression (e.g. `var(--fila-popover)`) inside the panel scope. */
async function tokenColor(page: Page, expression: string, property = 'color'): Promise<string> {
  return page.evaluate(
    ([value, prop]) => {
      const scope = document.querySelector('[data-fila-scope]');
      if (!scope) throw new Error('no panel scope');
      const probe = document.createElement('span');
      probe.style.setProperty(prop as string, value as string);
      scope.append(probe);
      const result = getComputedStyle(probe).getPropertyValue(prop as string);
      probe.remove();
      return result;
    },
    [expression, property],
  );
}

const css = (locator: Locator, property: string) =>
  locator.evaluate((el, prop) => getComputedStyle(el).getPropertyValue(prop), property);

test('fila components keep their styles inside a hostile host, and the host keeps its own', async ({
  page,
}) => {
  await page.goto('/host-conflict/customers');
  const main = page.getByRole('main');
  await expect(main.getByRole('table', { name: 'Customers' })).toBeVisible();
  await expect(main.getByRole('cell', { name: /@/ }).first()).toBeVisible(); // rows loaded

  // The link styled as a primary button ("New customer"): the evaluation's green-on-green bug.
  const create = main.getByRole('link', { name: 'New customer' });
  expect(await css(create, 'background-color')).toBe(BRAND); // host mapping on the wrapper
  expect(await css(create, 'color')).toBe(await tokenColor(page, 'var(--fila-primary-foreground)'));
  expect(await css(create, 'color')).not.toBe(BRAND);
  expect(await css(create, 'border-radius')).toBe('10px'); // --fila-radius, not the host's 40px
  expect(await css(create, 'box-sizing')).toBe('border-box');

  // A fila <button>: the host's `button {}` reset does not reach it.
  const sort = main.getByRole('button', { name: 'Name' });
  expect(await css(sort, 'background-color')).not.toBe('rgb(255, 0, 0)');
  expect(await css(sort, 'text-transform')).toBe('none');
  expect(await css(sort, 'font-size')).not.toBe('30px');

  // Inputs, headings, tables, muted text and borders use fila's tokens.
  const search = main.getByRole('searchbox', { name: 'Search customers' });
  expect(Number.parseFloat(await css(search, 'font-size'))).toBeGreaterThanOrEqual(14);
  expect(await css(search, 'border-top-style')).not.toBe('dashed');
  expect(await css(search, 'background-color')).not.toBe('rgb(255, 255, 0)');
  const title = main.getByRole('heading', { level: 1, name: 'Customers' });
  expect(await css(title, 'color')).toBe(await tokenColor(page, 'var(--fila-foreground)'));
  expect(await css(title, 'font-size')).not.toBe('50px');
  const cell = main.getByRole('cell').first();
  expect(await css(cell, 'border-top-width')).not.toBe('2px');
  const header = main.locator('[data-slot="table-header"] tr').first();
  expect(await css(header, 'border-bottom-color')).toBe(
    await tokenColor(page, 'var(--fila-border)'),
  );
  expect(await css(header, 'border-bottom-color')).not.toBe('rgb(255, 0, 0)');
  const muted = main.locator('.text-fila-muted-foreground').first();
  expect(await css(muted, 'color')).toBe(await tokenColor(page, 'var(--fila-muted-foreground)'));
  expect(await css(muted, 'color')).not.toBe('rgb(255, 0, 255)');

  // Portals render inside the panel scope (themed by the wrapper's tokens), not bare in <body>.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => el.closest('[data-testid="host-wrapper"]') !== null)).toBe(
    true,
  );
  expect(
    await dialog.evaluate((el) => {
      // The resolved color (custom properties compute to their raw text in WebKit).
      const probe = document.createElement('span');
      probe.style.color = 'var(--fila-primary)';
      el.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }),
  ).toBe(BRAND);
  expect(await css(dialog, 'background-color')).toBe(
    await tokenColor(page, 'var(--fila-popover)', 'background-color'),
  );
  const searchInput = dialog.getByRole('combobox');
  expect(await css(searchInput, 'border-top-style')).not.toBe('dashed');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Outside the panel nothing of fila's CSS applies: the host's own elements keep the host rules.
  const hostLink = page.getByTestId('host-header').getByRole('link', { name: 'Host link' });
  const hostButton = page.getByTestId('host-header').getByRole('button', { name: 'Host button' });
  expect(await css(hostLink, 'color')).toBe(BRAND);
  expect(await css(hostLink, 'display')).toBe('inline');
  expect(await css(hostButton, 'background-color')).toBe('rgb(255, 0, 0)');
  expect(await css(hostButton, 'text-transform')).toBe('uppercase');
  expect(await css(hostButton, 'font-size')).toBe('30px');
  expect(await css(hostButton, 'box-sizing')).toBe('content-box');
  expect(await css(hostButton, 'min-height')).toMatch(/^(auto|0px)$/);
});
