/**
 * `GET /{path}/_me` (docs/protocol.md §12.3): who the user is (as `describeUser` shows it) and their
 * abilities on every resource with a controller. Behind `FilaGuard` like every admin route (no user
 * → 401). `_me` never collides with a resource: a resource name starts with a letter.
 */
import { ME_PATH, type MeResponse } from '@fila-ts/core';
import {
  Controller,
  type ExecutionContext,
  Get,
  Inject,
  Req,
  type Type,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { controllerPath } from './controller.factory.ts';
import { FilaExceptionFilter } from './exception.filter.ts';
import { FilaGuard } from './fila.guard.ts';
import { FilaExecution, type FilaRequest } from './request.ts';
import { FilaResourceService } from './resource.service.ts';

export function createMeController(path: string): Type<unknown> {
  class FilaMeController {
    constructor(readonly service: FilaResourceService) {}

    me(request: FilaRequest & object, execution: ExecutionContext): Promise<MeResponse> {
      return this.service.me({ request, execution });
    }
  }
  Inject(FilaResourceService)(FilaMeController, undefined, 0);
  const proto = FilaMeController.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'me');
  if (!descriptor) throw new Error('No method me');
  Req()(proto, 'me', 0);
  FilaExecution()(proto, 'me', 1);
  Get()(proto, 'me', descriptor);
  UseGuards(FilaGuard)(FilaMeController);
  UseFilters(FilaExceptionFilter)(FilaMeController);
  Controller(controllerPath(path, ME_PATH))(FilaMeController);
  return FilaMeController;
}
