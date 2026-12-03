import type { INestApplication } from '@nestjs/common';

/** Shared by main.ts and the e2e tests so both run the same HTTP setup. */
export function configureApp<T extends INestApplication>(app: T): T {
  app.setGlobalPrefix('api');
  app.enableCors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000', credentials: true });
  app.enableShutdownHooks();
  return app;
}
