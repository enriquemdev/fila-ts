import { FILA_VERSION, type ModelMetadata } from '@fila-ts/core';
import { Inject, Injectable } from '@nestjs/common';
import { FILA_REGISTRY } from './module/constants.ts';
import type { FilaRegistry } from './module/registry.ts';

/** Read-only facts about the mounted admin API (health checks, diagnostics). */
@Injectable()
export class FilaService {
  readonly version = FILA_VERSION;

  constructor(@Inject(FILA_REGISTRY) private readonly registry: FilaRegistry) {}

  /** Route prefix under the global prefix (`admin`). */
  get path(): string {
    return this.registry.path;
  }

  get metadata(): ModelMetadata {
    return this.registry.metadata;
  }

  /** Registered resource names, and whether each has a generated controller. */
  get resources(): readonly { readonly name: string; readonly controller: boolean }[] {
    return [...this.registry.runtimes.values()].map(({ name, controller }) => ({
      name,
      controller,
    }));
  }
}
