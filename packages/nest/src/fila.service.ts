import { FILA_VERSION } from '@fila-ts/core';
import { Inject, Injectable } from '@nestjs/common';
import { FILA_MODULE_OPTIONS, type FilaModuleOptions } from './fila.module-definition.js';

@Injectable()
export class FilaService {
  readonly version = FILA_VERSION;

  constructor(@Inject(FILA_MODULE_OPTIONS) private readonly options: FilaModuleOptions) {}

  get path(): string {
    return this.options.path ?? 'admin';
  }
}
