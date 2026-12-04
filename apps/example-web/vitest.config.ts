import { defineConfig } from 'vitest/config';

// Unit tests only (pure modules such as the data provider); the UI is covered by Playwright (e2e/).
export default defineConfig({
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
