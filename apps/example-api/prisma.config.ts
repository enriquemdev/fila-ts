import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

// Prisma 7 no longer loads .env by itself. Load it explicitly (missing file is fine: e.g. CI sets
// the variables, and `prisma generate` needs no database).
try {
  process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url)));
} catch {}
// `latest` on npm is Prisma 8 (RC); we pin 7.10.x, so hide the upgrade banner.
process.env.PRISMA_HIDE_UPDATE_MESSAGE ??= '1';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? '',
  },
});
