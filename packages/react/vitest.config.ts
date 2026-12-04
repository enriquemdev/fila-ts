import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Node tests run in Vite's SSR environment (`ssr.resolve`); DOM tests (files with a
  // `@vitest-environment jsdom` docblock) in the client one (`resolve`). Both read the TS sources.
  ssr: { resolve: { conditions: ['@fila-ts/source', ...defaultServerConditions] } },
  resolve: { conditions: ['@fila-ts/source', ...defaultClientConditions] },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./test/setup.ts'],
  },
});
