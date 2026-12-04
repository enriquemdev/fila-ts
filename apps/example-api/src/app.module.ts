import { FilaExceptionFilter, FilaModule } from '@fila-ts/nest';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { PrismaExceptionFilter } from './common/prisma-exception.filter.js';
import { SchemaValidationPipe } from './common/validation.pipe.js';
import { CustomersModule } from './customers/customers.module.js';
import { filaOptions } from './fila/fila.config.js';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [PrismaModule, FilaModule.forRootAsync(filaOptions), CustomersModule],
  controllers: [HealthController],
  providers: [
    // Registered as providers (not in main.ts) so the e2e tests get them through AppModule too.
    { provide: APP_PIPE, useClass: SchemaValidationPipe },
    // Global filters are tried in reverse order: the Prisma filter of the hand-made customers
    // controller wins for Prisma errors; FilaExceptionFilter answers everything else under
    // /api/admin with the protocol body (unknown routes, malformed JSON) and leaves the rest of
    // the app to Nest's default handling. Generated controllers apply it themselves.
    { provide: APP_FILTER, useExisting: FilaExceptionFilter },
    { provide: APP_FILTER, useClass: PrismaExceptionFilter },
  ],
})
export class AppModule {}
