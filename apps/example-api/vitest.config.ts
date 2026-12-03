import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests run in Vite's SSR environment: `ssr.resolve`, not `resolve`. Workspace packages resolve
  // to their source, so tests never depend on a stale dist/.
  ssr: { resolve: { conditions: ['@fila-ts/source', ...defaultServerConditions] } },
  test: { include: ['src/**/*.spec.ts'] },
});
