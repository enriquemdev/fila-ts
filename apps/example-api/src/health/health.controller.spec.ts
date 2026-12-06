import { exampleResources } from '@fila-ts/example-resources';
import { FilaModule, type PrismaClientLike } from '@fila-ts/nest';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_USER } from '../fila/fila.config.js';
import { filaMetadata } from '../generated/fila/metadata.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  it('reports connectivity and fila info, never row counts (DI through decorator metadata)', async () => {
    const prisma = { $queryRaw: vi.fn().mockResolvedValue([{ ok: 1 }]) };
    const ref = await Test.createTestingModule({
      imports: [
        FilaModule.forRoot({
          // The health check only uses the provider below; fila is never called here.
          prisma: prisma as unknown as PrismaClientLike,
          getUser: () => DEMO_USER,
          resources: exampleResources,
          metadata: filaMetadata,
          path: 'admin',
        }),
      ],
      controllers: [HealthController],
      providers: [{ provide: PrismaService, useValue: prisma }],
    }).compile();

    await expect(ref.get(HealthController).check()).resolves.toEqual({
      status: 'ok',
      database: { connected: true },
      fila: { version: expect.any(String), path: 'admin' },
    });
    await ref.close();
  });
});
