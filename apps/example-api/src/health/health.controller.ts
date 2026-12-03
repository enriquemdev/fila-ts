import { FilaService } from '@fila-ts/nest';
import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

export interface HealthResponse {
  status: 'ok';
  database: {
    connected: boolean;
    counts: { users: number; customers: number; products: number; orders: number };
  };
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
    const [users, customers, products, orders] = await this.prisma.$transaction([
      this.prisma.user.count(),
      this.prisma.customer.count(),
      this.prisma.product.count(),
      this.prisma.order.count(),
    ]);
    return {
      status: 'ok',
      database: { connected: ping?.ok === 1, counts: { users, customers, products, orders } },
      fila: { version: this.fila.version, path: this.fila.path },
    };
  }
}
