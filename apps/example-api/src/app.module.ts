import { FilaExceptionFilter, FilaModule } from '@fila-ts/nest';
import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { filaOptions } from './fila/fila.config.js';
import { LocalFilaStorage } from './fila/local-storage.js';
import { UploadsController } from './fila/uploads.controller.js';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Global()
@Module({
  providers: [LocalFilaStorage],
  exports: [LocalFilaStorage],
})
class LocalStorageModule {}

@Module({
  imports: [PrismaModule, LocalStorageModule, FilaModule.forRootAsync(filaOptions)],
  controllers: [HealthController, UploadsController],
  providers: [
    // Registered as a provider (not in main.ts) so the e2e tests get it through AppModule too.
    // Generated controllers apply FilaExceptionFilter themselves; the global one answers the rest
    // of /api/admin with the protocol body (unknown routes, malformed JSON, 413) and leaves the
    // rest of the app to Nest's default handling.
    { provide: APP_FILTER, useExisting: FilaExceptionFilter },
  ],
})
export class AppModule {}
