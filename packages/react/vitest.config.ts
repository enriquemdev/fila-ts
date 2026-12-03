import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests run in Vite's SSR environment: `ssr.resolve`, not `resolve`.
  ssr: { resolve: { conditions: ['@fila-ts/source', ...defaultServerConditions] } },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
});
