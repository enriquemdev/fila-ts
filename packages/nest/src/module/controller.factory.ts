/**
 * One generated controller per resource (spike S2 §6, option b): real per-resource routes, so Nest's
 * logs, guards, `Reflector` metadata and Swagger see `/admin/orders` and not a generic `/:resource`.
 * Decorators are applied as functions; the constructor injection is explicit (`@Inject`), because a
 * class built at runtime has no `design:paramtypes`.
 */
import { EXPORT_CSV_PATH, notFoundError } from '@fila-ts/core';
import {
  All,
  Body,
  Controller,
  Delete,
  type ExecutionContext,
  Get,
  Head,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
  SetMetadata,
  type Type,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { FilaActionsService } from '../actions/actions.service.ts';
import { FilaExportService } from '../export/export.service.ts';
import { FilaRelationsService } from '../relations/relations.service.ts';
import { FilaUploadService } from '../storage/upload.service.ts';
import { FILA_MULTIPART, FILA_RESOURCE } from './constants.ts';
import { FilaExceptionFilter } from './exception.filter.ts';
import { FilaGuard } from './fila.guard.ts';
import type { ResourceRuntime } from './registry.ts';
import type { FilaRequest } from './request.ts';
import { FilaExecution, filaHttpError, requestPath } from './request.ts';
import { type FilaCall, FilaResourceService } from './resource.service.ts';

type Request = FilaRequest & object;

/** `order-items` → `OrderItems`. */
function pascal(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export function controllerPath(path: string, name: string): string {
  return path ? `${path}/${name}` : name;
}

export function createResourceController(runtime: ResourceRuntime, path: string): Type<unknown> {
  const { name } = runtime;

  class ResourceController {
    constructor(
      readonly service: FilaResourceService,
      readonly actions: FilaActionsService,
      readonly relations: FilaRelationsService,
      readonly uploads: FilaUploadService,
      readonly exports: FilaExportService,
    ) {}

    list(request: Request, execution: ExecutionContext) {
      return this.service.list(name, call(request, execution));
    }

    options(request: Request, execution: ExecutionContext, relation: string) {
      return this.service.options(name, relation, call(request, execution));
    }

    uploadUrl(request: Request, execution: ExecutionContext, field: string) {
      return this.uploads.resolveUrl(name, field, call(request, execution));
    }

    exportHead(request: Request, execution: ExecutionContext, response: never) {
      return this.exports.head(name, call(request, execution), response);
    }

    exportCsv(request: Request, execution: ExecutionContext, response: never) {
      return this.exports.csv(name, call(request, execution), response);
    }

    relation(request: Request, execution: ExecutionContext, id: string, relation: string) {
      return this.relations.list(name, id, relation, call(request, execution));
    }

    get(request: Request, execution: ExecutionContext, id: string) {
      return this.service.get(name, id, call(request, execution));
    }

    create(request: Request, execution: ExecutionContext, data: unknown) {
      return this.service.create(name, data, call(request, execution));
    }

    upload(request: Request, execution: ExecutionContext, field: string) {
      return this.uploads.upload(name, field, call(request, execution));
    }

    update(request: Request, execution: ExecutionContext, id: string, data: unknown) {
      return this.service.update(name, id, data, call(request, execution));
    }

    remove(request: Request, execution: ExecutionContext, id: string) {
      return this.service.remove(name, id, call(request, execution));
    }

    bulkDelete(request: Request, execution: ExecutionContext, body: unknown) {
      return this.service.bulkDelete(name, body, call(request, execution));
    }

    action(request: Request, execution: ExecutionContext, action: string, body: unknown) {
      return this.actions.run(name, action, body, call(request, execution));
    }
  }
  Object.defineProperty(ResourceController, 'name', { value: `${pascal(name)}FilaController` });
  Inject(FilaResourceService)(ResourceController, undefined, 0);
  Inject(FilaActionsService)(ResourceController, undefined, 1);
  Inject(FilaRelationsService)(ResourceController, undefined, 2);
  Inject(FilaUploadService)(ResourceController, undefined, 3);
  Inject(FilaExportService)(ResourceController, undefined, 4);

  const proto = ResourceController.prototype;
  type Method = Exclude<
    keyof ResourceController,
    'service' | 'actions' | 'relations' | 'uploads' | 'exports'
  >;
  const route = (
    method: Method,
    decorator: MethodDecorator,
    params: readonly ParameterDecorator[],
  ): void => {
    const descriptor = Object.getOwnPropertyDescriptor(proto, method);
    if (!descriptor) throw new Error(`No method ${method}`);
    // Every handler starts with the request and its ExecutionContext.
    const all = [Req(), FilaExecution(), ...params];
    all.forEach((param, index) => {
      param(proto, method, index);
    });
    decorator(proto, method, descriptor);
  };
  // Bodies are raw here: `FilaResourceService` validates them **after** the policy, so a user
  // without permission gets 403 even with an invalid body (401 → 404 → 403 → 422, WP2.1).
  route('list', Get(), []);
  route('options', Get('options/:relation'), [Param('relation')]);
  // File upload URL lookup (WP2.7) — registered before `:id`.
  route('uploadUrl', Get('uploads/:field'), [Param('field')]);
  // CSV export (WP2.10, docs/protocol.md §20): two segments, so it never shadows `:id`. `HEAD` is
  // declared before `GET` (Express would answer a HEAD with the GET handler: a full export).
  route('exportHead', Head(EXPORT_CSV_PATH), [Res()]);
  route('exportCsv', Get(EXPORT_CSV_PATH), [Res()]);
  route('relation', Get(':id/relations/:relation'), [Param('id'), Param('relation')]);
  route('get', Get(':id'), [Param('id')]);
  route('create', Post(), [Body()]);
  // Multipart upload (WP2.7): no body parser or multer interceptor; `FilaUploadService` checks
  // field existence (404) and policy (403) before reading the multipart stream.
  route('upload', Post('uploads/:field'), [Param('field')]);
  SetMetadata(FILA_MULTIPART, true)(
    proto,
    'upload',
    Object.getOwnPropertyDescriptor(proto, 'upload') ?? {},
  );
  route('bulkDelete', Post('bulk/delete'), [Body()]);
  HttpCode(200)(proto, 'bulkDelete', Object.getOwnPropertyDescriptor(proto, 'bulkDelete') ?? {});
  // Custom actions (WP2.2, docs/protocol.md §13): the body says which records (`{}`, `{ id }`,
  // `{ ids }`), validated after the action is resolved (404) and before the policy needs records.
  route('action', Post('actions/:action'), [Param('action'), Body()]);
  HttpCode(200)(proto, 'action', Object.getOwnPropertyDescriptor(proto, 'action') ?? {});
  route('update', Patch(':id'), [Param('id'), Body()]);
  route('remove', Delete(':id'), [Param('id')]);

  SetMetadata(FILA_RESOURCE, name)(ResourceController);
  UseGuards(FilaGuard)(ResourceController);
  UseFilters(FilaExceptionFilter)(ResourceController);
  Controller(controllerPath(path, name))(ResourceController);
  return ResourceController;
}

/**
 * Answers every route under `prefix` that no generated route matched, **after** `FilaGuard`: without
 * a user it is 401, with one 404. Otherwise a probe could tell which resources exist from 404 vs 401
 * (docs/protocol.md §11.1, Gate F1 Gemini I1). With `path: ''` there is one per resource name, so the
 * rest of the host app keeps its own 404s.
 */
export function createFallbackController(prefix: string): Type<unknown> {
  class FallbackController {
    handle(request: Request): never {
      // Nest's own wording for an unknown route, now in the protocol body.
      throw filaHttpError(
        notFoundError(`Cannot ${request.method ?? 'GET'} ${requestPath(request)}`),
      );
    }
  }
  Object.defineProperty(FallbackController, 'name', {
    value: `${pascal(prefix) || 'Root'}FilaFallbackController`,
  });
  const descriptor = Object.getOwnPropertyDescriptor(FallbackController.prototype, 'handle');
  if (!descriptor) throw new Error('No method handle');
  Req()(FallbackController.prototype, 'handle', 0);
  All(['', '{*path}'])(FallbackController.prototype, 'handle', descriptor);
  UseGuards(FilaGuard)(FallbackController);
  UseFilters(FilaExceptionFilter)(FallbackController);
  Controller(prefix)(FallbackController);
  return FallbackController;
}

function call(request: Request, execution: ExecutionContext): FilaCall {
  return { request, execution };
}
