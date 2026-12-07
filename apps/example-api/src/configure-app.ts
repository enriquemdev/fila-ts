import { FilaAuthMiddleware } from '@fila-ts/nest';
import type { INestApplication } from '@nestjs/common';

/** Shared by main.ts and the e2e tests so both run the same HTTP setup. */
export function configureApp<T extends INestApplication>(app: T): T {
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
    credentials: true,
    // The CSV export's file name, row count and cap (docs/protocol.md §20.7).
    exposedHeaders: ['Content-Disposition', 'X-Fila-Export-Rows', 'X-Fila-Export-Limit'],
  });
  // After CORS (preflights and CORS headers on the 401) and before `app.init()` registers the body
  // parser: no user → 401 before any body is read or route matched (docs/protocol.md §1, §11.1).
  app.use(app.get(FilaAuthMiddleware, { strict: false }).handler);
  app.enableShutdownHooks();
  return app;
}
