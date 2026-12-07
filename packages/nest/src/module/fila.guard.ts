import { filaError } from '@fila-ts/core';
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { FilaModuleOptions } from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import { FILA_MULTIPART, FILA_RESOURCE } from './constants.ts';
import {
  type FilaRequest,
  filaHttpError,
  header,
  markFilaRequest,
  setRequestResource,
  setRequestUser,
  takePreauthenticatedUser,
} from './request.ts';

const METHODS_WITH_BODY = new Set(['POST', 'PUT', 'PATCH']);
const JSON_TYPE = /^application\/json\s*(?:;|$)/i;

/**
 * Runs first on every generated endpoint (docs/protocol.md §1, §11.1):
 * 1. `getUser`: no user (any falsy value) → 401 `unauthorized` before any other work (it fails closed; whatever it
 *    throws propagates);
 * 2. a request with a body must be JSON → 415 `unsupported_media_type`.
 */
@Injectable()
export class FilaGuard implements CanActivate {
  constructor(@Inject(FILA_MODULE_OPTIONS) private readonly options: FilaModuleOptions) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FilaRequest & object>();
    markFilaRequest(request);
    const resource: unknown = Reflect.getMetadata(FILA_RESOURCE, context.getClass());
    if (typeof resource === 'string') setRequestResource(request, resource);
    // `FilaAuthMiddleware` (if installed) already resolved it: `getUser` runs once per request.
    const user = takePreauthenticatedUser(request) ?? (await this.options.getUser(context));
    // Any falsy value fails closed, not only null/undefined: `req.isAuthenticated() && req.user`
    // returns `false` without a session (docs/protocol.md §11.1, Gate F1 I2).
    if (!user) {
      throw filaHttpError(filaError('unauthorized', 'Authentication required'));
    }
    setRequestUser(request, user);
    const method = request.method?.toUpperCase() ?? '';
    const handler = typeof context.getHandler === 'function' ? context.getHandler() : undefined;
    const isMultipart =
      handler !== undefined && Reflect.getMetadata(FILA_MULTIPART, handler) === true;
    if (
      !isMultipart &&
      METHODS_WITH_BODY.has(method) &&
      !JSON_TYPE.test(header(request, 'content-type') ?? '')
    ) {
      throw filaHttpError(
        filaError('unsupported_media_type', 'The request body must be JSON (application/json)'),
      );
    }
    return true;
  }
}
