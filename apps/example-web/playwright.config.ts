import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright e2e for the admin. Starts its own API (port 4100, database fila_test) and a production
 * build of this app (port 3100, built into .next-e2e with the test API URL; ports and dir are
 * overridable, see below), so it never touches
 * fila_dev nor a running `pnpm dev`. The database is migrated and seeded in global-setup.ts.
 *
 *   pnpm --filter @fila-ts/example-web test:e2e      (Postgres must be up: `pnpm db:up`)
 *
 * Uses the installed Google Chrome (`channel: 'chrome'`); set PLAYWRIGHT_CHROMIUM=1 to use
 * Playwright's bundled Chromium instead (`pnpm exec playwright install chromium`), and
 * PLAYWRIGHT_WEBKIT=1 to also run the CSV export in WebKit (iPad).
 */
const root = fileURLToPath(new URL('../..', import.meta.url));
try {
  process.loadEnvFile(new URL('../example-api/.env', import.meta.url));
} catch {}

// Lanes and busy machines override the ports and the build dir: E2E_API_PORT, E2E_WEB_PORT,
// E2E_NEXT_DIST_DIR. Specs read E2E_API_PORT too, so it is written back for them.
const API_PORT = Number(process.env.E2E_API_PORT ?? 4100);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
const NEXT_DIST_DIR = process.env.E2E_NEXT_DIST_DIR ?? '.next-e2e';
process.env.E2E_API_PORT = String(API_PORT);
const API_URL = `http://localhost:${API_PORT}/api/admin`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://fila:fila@localhost:54320/fila_test';

const TOUCH_VIEWPORTS = [
  ['webkit-ipad-portrait', 820, 1180],
  ['webkit-ipad-landscape', 1180, 820],
  ['webkit-phone', 390, 844],
] as const;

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
      testIgnore: ['touch/**'],
      use: {
        ...devices['Desktop Chrome'],
        ...(process.env.PLAYWRIGHT_CHROMIUM ? {} : { channel: 'chrome' }),
      },
    },
    // Touch (WP2.11): WebKit at iPad portrait/landscape and phone sizes, with the panel in `touch`
    // density (cookie read by example-panel.tsx). `pnpm exec playwright install webkit` once.
    ...TOUCH_VIEWPORTS.map(([name, width, height]) => ({
      name,
      testMatch: ['touch/**/*.spec.ts', 'host-conflict.spec.ts'],
      use: {
        browserName: 'webkit' as const,
        viewport: { width, height },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
        storageState: {
          cookies: [
            {
              name: 'fila_density',
              value: 'touch',
              domain: 'localhost',
              path: '/',
              expires: -1,
              httpOnly: false,
              secure: false,
              sameSite: 'Lax' as const,
            },
          ],
          origins: [],
        },
      },
    })),
    // Opt-in (PLAYWRIGHT_WEBKIT=1, after `pnpm exec playwright install webkit`): the CSV download
    // on an iPad in WebKit (WP2.10; Safari is the browser of the iPad consumers).
    ...(process.env.PLAYWRIGHT_WEBKIT
      ? [
          {
            name: 'webkit-ipad',
            testMatch: /export\.spec\.ts$/,
            use: devices['iPad Pro 11 landscape'],
          },
        ]
      : []),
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
        'pnpm turbo run build --filter=@fila-ts/react --output-logs=errors-only && pnpm --filter @fila-ts/example-web exec next build && pnpm --filter @fila-ts/example-web exec next start --port ' +
        WEB_PORT,
      url: `${WEB_URL}/admin`,
      env: {
        NEXT_DIST_DIR,
        NEXT_PUBLIC_API_URL: API_URL,
        NEXT_TELEMETRY_DISABLED: '1',
      },
      reuseExistingServer: false,
      timeout: 300_000,
      stdout: 'ignore',
    },
  ],
});
