import { defineConfig } from 'tsdown';

export default defineConfig({
  // `prisma-generator` is the Prisma generator process, started by bin/fila-prisma-generator.js.
  entry: { index: 'src/index.ts', 'prisma-generator': 'src/prisma/generator.ts' },
  format: 'esm',
  platform: 'node',
  dts: true,
  sourcemap: true,
  // With platform: 'node' tsdown 0.23 emits .mjs/.d.mts by default; keep .js to match `exports`.
  fixedExtension: false,
});
