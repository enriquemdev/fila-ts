import { FilaModule } from '@fila-ts/nest';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { PrismaExceptionFilter } from './common/prisma-exception.filter.js';
import { SchemaValidationPipe } from './common/validation.pipe.js';
import { CustomersModule } from './customers/customers.module.js';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [PrismaModule, FilaModule.forRoot({ path: 'admin', isGlobal: true }), CustomersModule],
  controllers: [HealthController],
  providers: [
    // Registered as providers (not in main.ts) so the e2e tests get them through AppModule too.
    { provide: APP_PIPE, useClass: SchemaValidationPipe },
    { provide: APP_FILTER, useClass: PrismaExceptionFilter },
  ],
})
export class AppModule {}
