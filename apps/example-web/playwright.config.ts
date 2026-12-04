import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright e2e for the admin. Starts its own API (port 4100, database fila_test) and a production
 * build of this app (port 3100, built into .next-e2e with the test API URL), so it never touches
 * fila_dev nor a running `pnpm dev`. The database is migrated and seeded in global-setup.ts.
 *
 *   pnpm --filter @fila-ts/example-web test:e2e      (Postgres must be up: `pnpm db:up`)
 *
 * Uses the installed Google Chrome (`channel: 'chrome'`); set PLAYWRIGHT_CHROMIUM=1 to use
 * Playwright's bundled Chromium instead (`pnpm exec playwright install chromium`).
 */
const root = fileURLToPath(new URL('../..', import.meta.url));
try {
  process.loadEnvFile(new URL('../example-api/.env', import.meta.url));
} catch {}

const API_PORT = 4100;
const WEB_PORT = 3100;
const API_URL = `http://localhost:${API_PORT}/api/admin`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://fila:fila@localhost:54320/fila_test';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'line' : [['list'], ['html', { open: 'never' }]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chrome',
      use: {
        ...devices['Desktop Chrome'],
        ...(process.env.PLAYWRIGHT_CHROMIUM ? {} : { channel: 'chrome' }),
      },
    },
  ],
  webServer: [
    {
      name: 'api',
      cwd: root,
      command:
        'pnpm turbo run build --filter=@fila-ts/example-api --output-logs=errors-only && pnpm --filter @fila-ts/example-api start',
      url: `http://localhost:${API_PORT}/api/health`,
      env: {
        PORT: String(API_PORT),
        DATABASE_URL: TEST_DATABASE_URL,
        WEB_ORIGIN: WEB_URL,
      },
      // Never reuse: a server already on this port could be pointing at fila_dev.
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
    },
    {
      name: 'web',
      cwd: root,
      command:
        'pnpm turbo run build --filter=@fila-ts/react --output-logs=errors-only && pnpm --filter @fila-ts/example-web exec next build && pnpm --filter @fila-ts/example-web exec next start --port 3100',
      url: `${WEB_URL}/admin`,
      env: {
        NEXT_DIST_DIR: '.next-e2e',
        NEXT_PUBLIC_API_URL: API_URL,
        NEXT_TELEMETRY_DISABLED: '1',
      },
      reuseExistingServer: false,
      timeout: 300_000,
      stdout: 'ignore',
    },
  ],
});
