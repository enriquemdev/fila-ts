/**
 * The `ConfigurableModuleBuilder` of `FilaModule`. Kept free of runtime imports from `module/`, so
 * the services that inject `FILA_MODULE_OPTIONS` never import this file in a cycle.
 */
import { ConfigurableModuleBuilder } from '@nestjs/common';
import type { FilaModuleExtras, FilaModuleOptions } from './contracts.ts';

export type { FilaModuleExtras, FilaModuleOptions } from './contracts.ts';

/**
 * Every extra is listed in the defaults: the builder strips exactly those keys from the runtime
 * options (`FILA_MODULE_OPTIONS` holds only `prisma`, `getUser`, `transaction`) and, in
 * `forRootAsync`, only passes those keys on.
 */
const EXTRAS_DEFAULTS: Partial<FilaModuleExtras> = {
  resources: [],
  metadata: undefined,
  path: 'admin',
  isGlobal: false,
};

export const {
  ConfigurableModuleClass: FilaConfigurableModule,
  MODULE_OPTIONS_TOKEN: FILA_MODULE_OPTIONS,
  OPTIONS_TYPE: FILA_OPTIONS_TYPE,
  ASYNC_OPTIONS_TYPE: FILA_ASYNC_OPTIONS_TYPE,
} = new ConfigurableModuleBuilder<FilaModuleOptions>()
  .setClassMethodName('forRoot')
  .setExtras<Partial<FilaModuleExtras>>(EXTRAS_DEFAULTS, (definition, extras) => ({
    ...definition,
    global: extras.isGlobal ?? false,
  }))
  .build();
