import { FilaService } from '@fila-ts/nest';
import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

export interface HealthResponse {
  status: 'ok';
  // Public endpoint: connectivity only, never row counts (Gate F1 N2).
  database: { connected: boolean };
  fila: { version: string; path: string };
}

@Controller('health')
export class HealthController {
  // Implicit DI through `design:paramtypes` on purpose: smoke-tests SWC/oxc decorator metadata.
  constructor(
    private readonly prisma: PrismaService,
    private readonly fila: FilaService,
  ) {}

  @Get()
  async check(): Promise<HealthResponse> {
    const [ping] = await this.prisma.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`;
    return {
      status: 'ok',
      database: { connected: ping?.ok === 1 },
      fila: { version: this.fila.version, path: this.fila.path },
    };
  }
}
