/**
 * The few things fila-ts reads from the HTTP request, typed structurally so the package works with
 * Express and Fastify alike and never depends on either.
 */

import type { FilaErrorBody } from '@fila-ts/core';
import { createParamDecorator, type ExecutionContext, HttpException } from '@nestjs/common';

export interface FilaRequest {
  readonly method?: string;
  readonly url?: string;
  /** Express: the URL before mounting/rewrites. */
  readonly originalUrl?: string;
  readonly headers?: Readonly<Record<string, string | readonly string[] | undefined>>;
}

/** The user `getUser` resolved for each request (set by `FilaGuard`). */
const users = new WeakMap<object, unknown>();

export function setRequestUser(request: object, user: unknown): void {
  users.set(request, user);
}

/** The user of a request that went through `FilaGuard`; throws otherwise (a wiring bug). */
export function requestUser(request: object): unknown {
  if (!users.has(request)) throw new Error('FilaGuard did not run for this request');
  return users.get(request);
}

/** The resource a generated controller serves, for the error mapping (set by `FilaGuard`). */
const resources = new WeakMap<object, string>();

export function setRequestResource(request: object, name: string): void {
  resources.set(request, name);
}

export function requestResource(request: unknown): string | undefined {
  return typeof request === 'object' && request !== null ? resources.get(request) : undefined;
}

/** Users resolved earlier by `FilaAuthMiddleware`, so `FilaGuard` does not call `getUser` twice. */
const preauthenticated = new WeakMap<object, unknown>();

export function setPreauthenticatedUser(request: object, user: unknown): void {
  preauthenticated.set(request, user);
}

export function takePreauthenticatedUser(request: object): unknown {
  const user = preauthenticated.get(request);
  preauthenticated.delete(request);
  return user;
}

/** Requests answered by a fila controller, so the exception filter knows them without the path. */
const filaRequests = new WeakSet<object>();

export function markFilaRequest(request: object): void {
  filaRequests.add(request);
}

export function isFilaRequest(request: unknown): boolean {
  return typeof request === 'object' && request !== null && filaRequests.has(request);
}

/** The raw query string as `URLSearchParams`, independent of the platform's query parser. */
export function rawQuery(request: FilaRequest): URLSearchParams {
  const url = request.originalUrl ?? request.url ?? '';
  const index = url.indexOf('?');
  return new URLSearchParams(index < 0 ? '' : url.slice(index + 1));
}

/** The request path without the query string. */
export function requestPath(request: FilaRequest): string {
  const url = request.originalUrl ?? request.url ?? '';
  const index = url.indexOf('?');
  return index < 0 ? url : url.slice(0, index);
}

export function header(request: FilaRequest, name: string): string | undefined {
  const value = request.headers?.[name];
  return typeof value === 'string' ? value : value?.[0];
}

/** An `HttpException` whose response is exactly the protocol's error body. */
export function filaHttpError(body: FilaErrorBody): HttpException {
  return new HttpException(body, body.statusCode);
}

/** The `ExecutionContext` of the request, as a handler parameter (for `ResourceContext.execution`). */
export const FilaExecution = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ExecutionContext => context,
);
