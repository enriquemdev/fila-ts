import { fileURLToPath } from 'node:url';
import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// Integration suite (`pnpm test:e2e`): real Postgres. The URL comes from the environment or from
// the example app's .env (the monorepo's single source of database settings).
try {
  process.loadEnvFile(new URL('../../../../../apps/example-api/.env', import.meta.url));
} catch {}
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL is not set (see apps/example-api/.env.example)');
// For the global setup (main process); `test.env` reaches the test workers.
process.env.FILA_IT_DATABASE_URL = databaseUrl;

export default defineConfig({
  root: fileURLToPath(new URL('../../../', import.meta.url)),
  ssr: { resolve: { conditions: ['@fila-ts/source', ...defaultServerConditions] } },
  test: {
    include: ['src/**/*.e2e-spec.ts'],
    env: { FILA_IT_DATABASE_URL: databaseUrl },
    globalSetup: ['src/query/integration/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 120_000,
  },
});
