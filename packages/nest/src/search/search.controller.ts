/**
 * `GET /{path}/_search?q=…` (WP2.6, docs/protocol.md §17): global search across participating
 * resources. Behind `FilaGuard` like every admin route (no user → 401). `_search` never collides
 * with a resource: a resource name starts with a letter.
 */
import { GLOBAL_SEARCH_PATH, type GlobalSearchResponse } from '@fila-ts/core';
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
import { controllerPath } from '../module/controller.factory.ts';
import { FilaExceptionFilter } from '../module/exception.filter.ts';
import { FilaGuard } from '../module/fila.guard.ts';
import { FilaExecution, type FilaRequest } from '../module/request.ts';
import { FilaSearchService } from './search.service.ts';

export function createSearchController(path: string): Type<unknown> {
  class FilaSearchController {
    constructor(readonly service: FilaSearchService) {}

    search(
      request: FilaRequest & object,
      execution: ExecutionContext,
    ): Promise<GlobalSearchResponse> {
      return this.service.search({ request, execution });
    }
  }
  Inject(FilaSearchService)(FilaSearchController, undefined, 0);
  const proto = FilaSearchController.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'search');
  if (!descriptor) throw new Error('No method search');
  Req()(proto, 'search', 0);
  FilaExecution()(proto, 'search', 1);
  Get()(proto, 'search', descriptor);
  UseGuards(FilaGuard)(FilaSearchController);
  UseFilters(FilaExceptionFilter)(FilaSearchController);
  Controller(controllerPath(path, GLOBAL_SEARCH_PATH))(FilaSearchController);
  return FilaSearchController;
}
