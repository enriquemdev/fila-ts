import { type ConfigurableModuleAsyncOptions, type DynamicModule, Module } from '@nestjs/common';
import { FilaActionsService } from './actions/actions.service.ts';
import type { FilaModuleExtras, FilaModuleOptions } from './contracts.ts';
import { FilaExportService } from './export/export.service.ts';
import { FilaConfigurableModule } from './fila.module-definition.ts';
import { FilaService } from './fila.service.ts';
import { FilaAuthMiddleware } from './module/auth.middleware.ts';
import { FILA_REGISTRY } from './module/constants.ts';
import { createFallbackController, createResourceController } from './module/controller.factory.ts';
import { FilaExceptionFilter } from './module/exception.filter.ts';
import { FilaGuard } from './module/fila.guard.ts';
import { createMeController } from './module/me.controller.ts';
import { buildRegistry } from './module/registry.ts';
import { FilaResourceService } from './module/resource.service.ts';
import { FilaRelationsService } from './relations/relations.service.ts';
import { createSearchController } from './search/search.controller.ts';
import { FilaSearchService } from './search/search.service.ts';
import { FilaUploadService } from './storage/upload.service.ts';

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
  providers: [
    FilaService,
    FilaResourceService,
    FilaActionsService,
    FilaRelationsService,
    FilaSearchService,
    FilaUploadService,
    FilaExportService,
    FilaGuard,
    FilaExceptionFilter,
    FilaAuthMiddleware,
  ],
  exports: [
    FilaService,
    FilaResourceService,
    FilaActionsService,
    FilaRelationsService,
    FilaSearchService,
    FilaUploadService,
    FilaExportService,
    FilaExceptionFilter,
    FilaAuthMiddleware,
    FILA_REGISTRY,
  ],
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
      // `GET _me` (WP2.1) and `GET _search` (WP2.6), also before the fallback.
      createMeController(registry.path),
      createSearchController(registry.path),
      // After the resource controllers, so their routes win: unknown routes get 401, then 404.
      ...fallbackPrefixes(registry).map(createFallbackController),
    ],
    providers: [...(definition.providers ?? []), { provide: FILA_REGISTRY, useValue: registry }],
  };
}

/** Where unmatched routes need the guard: the whole admin path, or each resource with `path: ''`. */
function fallbackPrefixes(registry: ReturnType<typeof buildRegistry>): string[] {
  if (registry.path) return [registry.path];
  return [...registry.runtimes.values()]
    .filter((runtime) => runtime.controller)
    .map((runtime) => runtime.name);
}
