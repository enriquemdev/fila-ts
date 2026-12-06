import { filaError } from '@fila-ts/core';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ApplicationConfig, HttpAdapterHost } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import type { FilaModuleOptions } from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import { FILA_REGISTRY } from './constants.ts';
import { adminPrefixPattern, decodePath } from './exception.filter.ts';
import type { FilaRegistry } from './registry.ts';
import {
  type FilaRequest,
  markFilaRequest,
  requestPath,
  setPreauthenticatedUser,
} from './request.ts';

type Next = (error?: unknown) => void;

/**
 * Authentication **before the body parser** for everything under the admin prefix (docs/protocol.md
 * §1, §11.1; Gate F1, Gemini I1). Nest parses bodies in an HTTP middleware that `app.init()`
 * registers, before module middleware and guards, so `FilaGuard` alone cannot answer 401 before a
 * malformed or oversized JSON body is rejected (400/413). Installing this handler first closes that:
 *
 * ```ts
 * const app = await NestFactory.create(AppModule);
 * app.use(app.get(FilaAuthMiddleware).handler); // before app.init()/listen()
 * ```
 *
 * Without a user every request under the prefix — known or unknown route, any body — is answered
 * 401 `unauthorized`; with one it continues, and `FilaGuard` reuses the user instead of calling
 * `getUser` again. `getUser` receives an `ExecutionContext` of the HTTP request (no handler or class
 * yet). An error it throws goes to Nest's error handling, as in the guard.
 */
@Injectable()
export class FilaAuthMiddleware {
  constructor(
    @Inject(FILA_MODULE_OPTIONS) private readonly options: FilaModuleOptions,
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    private readonly adapterHost: HttpAdapterHost,
    // The global prefix (`app.setGlobalPrefix`) may be set after the providers exist: read per request.
    @Optional() private readonly config?: ApplicationConfig,
  ) {}

  readonly handler = (request: FilaRequest & object, response: unknown, next: Next): void => {
    const resources = [...this.registry.runtimes.values()]
      .filter((runtime) => runtime.controller)
      .map((runtime) => runtime.name);
    const pattern = adminPrefixPattern(
      this.config?.getGlobalPrefix() ?? '',
      this.registry.path,
      resources,
    );
    if (!pattern.test(decodePath(requestPath(request)))) {
      next();
      return;
    }
    markFilaRequest(request);
    const context = new ExecutionContextHost([request, response, next]);
    void this.authenticate(request, response, context).then(
      (proceed) => (proceed ? next() : undefined),
      next,
    );
  };

  /** `true` when there is a user and the request may continue; otherwise the 401 is already sent. */
  private async authenticate(
    request: FilaRequest & object,
    response: unknown,
    context: ExecutionContextHost,
  ): Promise<boolean> {
    const user = await this.options.getUser(context);
    if (!user) {
      const body = filaError('unauthorized', 'Authentication required');
      this.adapterHost.httpAdapter.reply(response, body, body.statusCode);
      return false;
    }
    setPreauthenticatedUser(request, user);
    return true;
  }
}
