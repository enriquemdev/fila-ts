import { FilaExceptionFilter, FilaModule } from '@fila-ts/nest';
import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { filaOptions } from './fila/fila.config.js';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [PrismaModule, FilaModule.forRootAsync(filaOptions)],
  controllers: [HealthController],
  providers: [
    // Registered as a provider (not in main.ts) so the e2e tests get it through AppModule too.
    // Generated controllers apply FilaExceptionFilter themselves; the global one answers the rest
    // of /api/admin with the protocol body (unknown routes, malformed JSON, 413) and leaves the
    // rest of the app to Nest's default handling.
    { provide: APP_FILTER, useExisting: FilaExceptionFilter },
  ],
})
export class AppModule {}
