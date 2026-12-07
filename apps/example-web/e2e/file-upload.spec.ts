import { expect, test } from '@playwright/test';

/**
 * File upload (WP2.7): upload an avatar on `users`, verify preview before and after reload, then
 * remove the avatar and save.
 */
test.describe.configure({ mode: 'serial' });

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '4100'}/api/admin`;
const RUN = Date.now().toString(36).toUpperCase();
const userName = `Avatar User ${RUN}`;
const userEmail = `avatar.${RUN.toLowerCase()}@example.test`;

/** Valid 1x1 transparent PNG (67 bytes). */
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

let createdUserId: number | undefined;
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

test.afterAll(async ({ request }) => {
  if (createdUserId !== undefined) {
    await request.delete(`${API_URL}/users/${createdUserId}`);
  }
});

test('upload an avatar in users, preview after reload, and remove it', async ({
  page,
  request,
}) => {
  // 1. Open Create User form.
  await page.goto('/admin/users/create');
  await expect(page.getByRole('heading', { name: 'Create user' })).toBeVisible();

  await page.getByLabel('Name').fill(userName);
  await page.getByLabel('Email').fill(userEmail);

  // 2. Upload a PNG avatar and verify immediate preview.
  const uploadResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/api/admin/users/uploads/avatar') &&
      response.request().method() === 'POST',
  );
  await page.getByLabel('Avatar').setInputFiles({
    name: 'ada-avatar.png',
    mimeType: 'image/png',
    buffer: VALID_PNG,
  });
  const res = await uploadResponse;
  expect(res.status()).toBe(201);
  const uploaded = (await res.json()) as { key: string; name: string };
  expect(uploaded.name).toBe('ada-avatar.png');

  await expect(page.getByText('ada-avatar.png')).toBeVisible();
  const previewImg = page.getByRole('img', { name: 'ada-avatar.png' });
  await expect(previewImg).toBeVisible();

  // 3. Submit Create and verify the avatar key persisted on the user.
  const createResponse = page.waitForResponse(
    (response) =>
      /\/api\/admin\/users$/.test(response.url()) && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: /create/i }).click();
  const createdRes = await createResponse;
  expect(createdRes.status()).toBe(201);
  const created = (await createdRes.json()) as { id: number; avatar: string | null };
  createdUserId = created.id;
  expect(created.avatar).toBe(uploaded.key);

  await expect(page).toHaveURL(/\/admin\/users$/);

  // 4. Open Edit on the created user and verify the persisted avatar preview loads from the API.
  await page.goto(`/admin/users/${createdUserId}/edit`);
  await expect(page.getByRole('heading', { name: `Edit ${userName}` })).toBeVisible();

  const savedImg = page.getByRole('img', { name: 'Uploaded file' });
  await expect(savedImg).toBeVisible();
  await expect
    .poll(() => savedImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
    .toBe(true);

  // 5. Remove the avatar, save, and confirm it is cleared in the API.
  await page.getByRole('button', { name: 'Remove Uploaded file' }).click();
  await expect(savedImg).toHaveCount(0);

  const patchResponse = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/admin/users/${createdUserId}`) &&
      response.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: /save/i }).click();
  const patched = await patchResponse;
  expect(patched.status()).toBe(200);

  const fetched = await request.get(`${API_URL}/users/${createdUserId}`);
  expect(fetched.status()).toBe(200);
  expect((await fetched.json()).avatar).toBeNull();
});
