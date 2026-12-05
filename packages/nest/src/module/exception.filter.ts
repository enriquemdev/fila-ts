import {
  type FilaErrorBody,
  type FilaErrorCode,
  FORM_ERROR_KEY,
  filaError,
  isFilaErrorBody,
} from '@fila-ts/core';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import { isPrismaError, prismaErrorToFilaError } from '../prisma/errors.ts';
import { QueryCompileError } from '../query/compile.ts';
import { FILA_REGISTRY } from './constants.ts';
import type { FilaRegistry } from './registry.ts';
import { type FilaRequest, isFilaRequest, requestPath } from './request.ts';

const CODE_BY_STATUS: Readonly<Record<number, FilaErrorCode>> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  422: 'validation',
};

const PROTOCOL_KEYS = new Set(['statusCode', 'message', 'errors', 'code']);
const INTERNAL = 'Internal server error';

/**
 * Maps any error to the protocol's error body (docs/protocol.md §9). Never sends a Prisma message,
 * a `QueryCompileError` (a server bug) or the text of an unexpected error: those are logged and
 * answered with a generic 500.
 *
 * - `HttpException` whose response already is a protocol body (`{ statusCode, message, errors?,
 *   code? }` and nothing else) → as is. Any other (Nest's defaults: `{ message: string[], error }`,
 *   `Cannot GET /x`, body-parser errors) → normalized, with the `code` of its status (F0 gate N3).
 *   A 5xx keeps its status with the generic message (`code: 'internal'`).
 * - Prisma errors → `prismaErrorToFilaError` (P2002 → 422 on the field, P2025 → 404, P2003 → 409…).
 * - Anything else → 500 `internal`.
 */
export function toFilaErrorBody(
  exception: unknown,
  registry: Pick<FilaRegistry, 'metadata'>,
): FilaErrorBody {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    if (
      isFilaErrorBody(response) &&
      response.statusCode === status &&
      Object.keys(response).every((key) => PROTOCOL_KEYS.has(key))
    ) {
      return response;
    }
    return normalizeHttpException(status, response);
  }
  if (isPrismaError(exception)) {
    return prismaErrorToFilaError(exception, registry.metadata) ?? filaError('internal', INTERNAL);
  }
  return filaError('internal', INTERNAL);
}

function normalizeHttpException(status: number, response: unknown): FilaErrorBody {
  const code = CODE_BY_STATUS[status];
  // A 5xx keeps its status (502 from an upstream, 503 in maintenance…) but never its text: it may
  // name internals (WP1.2 review I3).
  if (status >= 500) return { statusCode: status, message: INTERNAL, code: 'internal' };
  const raw =
    typeof response === 'string'
      ? response
      : typeof response === 'object' && response !== null
        ? (response as { message?: unknown }).message
        : undefined;
  const messages = (Array.isArray(raw) ? raw : [raw]).filter(
    (message): message is string => typeof message === 'string' && message !== '',
  );
  const message = messages[0] ?? `Request failed (${status})`;
  const body: FilaErrorBody = { statusCode: status, message };
  if (code) body.code = code;
  if (messages.length > 1) body.errors = { [FORM_ERROR_KEY]: messages };
  return body;
}

/**
 * Exception filter of the admin protocol. `FilaModule` applies it to every generated controller.
 * It is also safe to register **globally** (`{ provide: APP_FILTER, useClass: FilaExceptionFilter }`),
 * which additionally covers what happens outside a controller under the admin prefix — unknown
 * routes (`/api/admin/nope` → 404 with the protocol body), malformed JSON, too-large bodies: those
 * requests are answered with the protocol body, and every other request is left to Nest's default
 * handling (`BaseExceptionFilter`), unchanged. A global filter registered *after* it in `providers`
 * (e.g. a Prisma filter of hand-written controllers) still wins for the exceptions it catches.
 */
@Catch()
@Injectable()
export class FilaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('FilaExceptionFilter');
  private fallbackFilter: BaseExceptionFilter | undefined;
  private readonly prefix: RegExp;

  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    private readonly adapterHost: HttpAdapterHost,
  ) {
    const path = registry.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // `/{globalPrefix…}/{path}` followed by `/` or the end; the global prefix is not injectable.
    this.prefix = path ? new RegExp(`^(?:/[^/]+)*?/${path}(?:/|$)`) : /^\//;
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      this.fallback.catch(exception, host);
      return;
    }
    const http = host.switchToHttp();
    const request = http.getRequest<FilaRequest>();
    if (!isFilaRequest(request) && !this.prefix.test(requestPath(request))) {
      this.fallback.catch(exception, host);
      return;
    }
    const body = toFilaErrorBody(exception, this.registry);
    if (body.statusCode >= 500) this.log(exception);
    this.adapterHost.httpAdapter.reply(http.getResponse(), body, body.statusCode);
  }

  /** Nest's default handling. Created on first use: the HTTP adapter is not set at construction. */
  private get fallback(): BaseExceptionFilter {
    this.fallbackFilter ??= new BaseExceptionFilter(this.adapterHost.httpAdapter);
    return this.fallbackFilter;
  }

  private log(exception: unknown): void {
    const label =
      exception instanceof QueryCompileError
        ? 'Query compile error (server bug)'
        : isPrismaError(exception)
          ? 'Prisma error'
          : 'Unexpected error';
    if (exception instanceof Error)
      this.logger.error(`${label}: ${exception.message}`, exception.stack);
    else this.logger.error(`${label}: ${String(exception)}`);
  }
}
