import { ConfigurableModuleBuilder } from '@nestjs/common';

/** Runtime options; may be provided asynchronously via `forRootAsync`. */
export interface FilaModuleOptions {
  /** Route prefix for the generated admin endpoints (Fase 1). */
  path?: string;
}

/** Static options, known when the module is defined (also in `forRootAsync`). */
export interface FilaModuleExtras {
  isGlobal?: boolean;
}

export const {
  ConfigurableModuleClass: FilaConfigurableModule,
  MODULE_OPTIONS_TOKEN: FILA_MODULE_OPTIONS,
  OPTIONS_TYPE: FILA_OPTIONS_TYPE,
  ASYNC_OPTIONS_TYPE: FILA_ASYNC_OPTIONS_TYPE,
} = new ConfigurableModuleBuilder<FilaModuleOptions>()
  .setClassMethodName('forRoot')
  .setExtras<FilaModuleExtras>({ isGlobal: false }, (definition, extras) => ({
    ...definition,
    global: extras.isGlobal ?? false,
  }))
  .build();
