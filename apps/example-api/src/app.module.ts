import { FilaModule } from '@fila-ts/nest';
import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [PrismaModule, FilaModule.forRoot({ path: 'admin', isGlobal: true })],
  controllers: [HealthController],
})
export class AppModule {}
