import { expect, test } from '@playwright/test';

/**
 * Review WP2.9 (docs/reviews/wp2.9.md) S1: the password form before hydration.
 *
 * The create page is server-rendered with the form visible: `<form novalidate aria-label=…>` with
 * no `method`/`action`, and named inputs (`name`, `email`, `avatar`, `password`,
 * `passwordConfirmation`). Until React hydrates (slow device or network, or chunks that fail to
 * load — e.g. stale chunks right after a deploy), Enter or the submit button does a native GET to
 * the current URL with every input in the query string: the plaintext password lands in the
 * address bar, the browser history, the web server / proxy access logs and the Referer of every
 * resource the next page loads.
 *
 * Reproduced by blocking the app's JS chunks (inline scripts still run): the inputs stay visible
 * and editable, and Enter navigated to `…/create?name=…&password=<plaintext>&…`.
 *
 * Fixed (wp/2.9): the forms are `method="post"`, the submit button is disabled and the password
 * inputs have no `name` until hydration.
 */
const SECRET = 'Rv29-prehydration-secret';

test(
  'S1: before hydration, a native submit never puts the password in the URL',
  async ({ page }) => {
    await page.route(/\/_next\/static\/chunks\/.*\.js$/, (route) => route.abort());
    await page.goto('/admin/users/create', { waitUntil: 'domcontentloaded' });
    const field = page.locator('input[type="password"]').first();
    await expect(field).toBeVisible();
    await field.fill(SECRET);
    await field.press('Enter');
    await page.waitForLoadState('domcontentloaded');
    expect(page.url()).not.toContain(SECRET);
  },
);
