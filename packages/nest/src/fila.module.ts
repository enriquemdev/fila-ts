import { Module } from '@nestjs/common';
import { FilaConfigurableModule } from './fila.module-definition.ts';
import { FilaService } from './fila.service.ts';

/**
 * Entry point of fila-ts on the server. Placeholder for now: Fase 1 adds the generated
 * per-resource controllers (see docs/spikes/S2-nest.md §6).
 */
@Module({
  providers: [FilaService],
  exports: [FilaService],
})
export class FilaModule extends FilaConfigurableModule {}
