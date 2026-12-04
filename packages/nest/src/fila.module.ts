import { type ConfigurableModuleAsyncOptions, type DynamicModule, Module } from '@nestjs/common';
import type { FilaModuleExtras, FilaModuleOptions } from './contracts.ts';
import { FilaConfigurableModule } from './fila.module-definition.ts';
import { FilaService } from './fila.service.ts';
import { FILA_REGISTRY } from './module/constants.ts';
import { createResourceController } from './module/controller.factory.ts';
import { FilaExceptionFilter } from './module/exception.filter.ts';
import { FilaGuard } from './module/fila.guard.ts';
import { buildRegistry } from './module/registry.ts';
import { FilaResourceService } from './module/resource.service.ts';

export type FilaModuleForRootOptions = FilaModuleOptions & FilaModuleExtras;
export type FilaModuleForRootAsyncOptions = ConfigurableModuleAsyncOptions<FilaModuleOptions> &
  FilaModuleExtras;

/**
 * Entry point of fila-ts on the server (docs/protocol.md §2, §11).
 *
 * ```ts
 * FilaModule.forRootAsync({
 *   resources: [customers, products, orderServer],
 *   metadata: filaMetadata,
 *   path: 'admin',
 *   inject: [PrismaService],
 *   useFactory: (prisma: PrismaService) => ({ prisma, getUser: (ctx) => ctx.switchToHttp().getRequest().user }),
 * })
 * ```
 *
 * The static part (`resources`, `metadata`, `path`, `isGlobal`) is checked when the module is
 * defined: every problem is thrown at once as a `ResourceDefinitionError`. One controller is
 * generated per resource (`controller: false` skips it).
 *
 * It does not `extend` the builder's class, whose static signatures make every extra optional:
 * `resources` and `metadata` are required here. It delegates to the builder's class and returns
 * the dynamic module as `FilaModule`, with the providers below.
 */
@Module({
  providers: [FilaService, FilaResourceService, FilaGuard, FilaExceptionFilter],
  exports: [FilaService, FilaResourceService, FilaExceptionFilter, FILA_REGISTRY],
})
// biome-ignore lint/complexity/noStaticOnlyClass: a Nest module is a class with static factories.
export class FilaModule {
  static forRoot(options: FilaModuleForRootOptions): DynamicModule {
    return withResources(FilaModuleBuilder.forRoot(options), options);
  }

  static forRootAsync(options: FilaModuleForRootAsyncOptions): DynamicModule {
    return withResources(FilaModuleBuilder.forRootAsync(options), options);
  }
}

/** The builder's class (its static methods call each other through `this`). Never imported. */
class FilaModuleBuilder extends FilaConfigurableModule {}

function withResources(
  definition: DynamicModule,
  extras: Partial<FilaModuleExtras>,
): DynamicModule {
  const registry = buildRegistry(extras);
  return {
    ...definition,
    module: FilaModule,
    controllers: [
      ...(definition.controllers ?? []),
      ...[...registry.runtimes.values()]
        .filter((runtime) => runtime.controller)
        .map((runtime) => createResourceController(runtime, registry.path)),
    ],
    providers: [...(definition.providers ?? []), { provide: FILA_REGISTRY, useValue: registry }],
  };
}
