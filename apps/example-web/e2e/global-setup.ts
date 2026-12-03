import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEST_DATABASE_URL } from '../playwright.config';

/** Migrates fila_test and loads the Playwright fixtures (apps/example-api/test/playwright-seed.ts). */
export default function globalSetup(): void {
  execFileSync('pnpm', ['--filter', '@fila-ts/example-api', 'db:prepare:e2e'], {
    cwd: fileURLToPath(new URL('../../..', import.meta.url)),
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    stdio: 'inherit',
  });
}
