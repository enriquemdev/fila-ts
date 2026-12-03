import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

try {
  process.loadEnvFile(new URL('.env', import.meta.url));
} catch {}

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');

export default defineConfig({
  ssr: { resolve: { conditions: ['@fila-ts/source', ...defaultServerConditions] } },
  test: {
    include: ['test/**/*.e2e-spec.ts'],
    env: { DATABASE_URL: testDatabaseUrl },
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
  },
});
