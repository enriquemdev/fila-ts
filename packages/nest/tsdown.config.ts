import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  platform: 'node',
  dts: true,
  sourcemap: true,
  // With platform: 'node' tsdown 0.23 emits .mjs/.d.mts by default; keep .js to match `exports`.
  fixedExtension: false,
});
