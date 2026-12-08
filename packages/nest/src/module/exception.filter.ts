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
  Optional,
} from '@nestjs/common';
import { ApplicationConfig, BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import { isPrismaError, prismaErrorToFilaError, type UniqueScope } from '../prisma/errors.ts';
import { QueryCompileError } from '../query/compile.ts';
import { FILA_REGISTRY } from './constants.ts';
import type { FilaRegistry } from './registry.ts';
import { type FilaRequest, isFilaRequest, requestPath, requestResource } from './request.ts';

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
const MALFORMED_JSON = 'Malformed JSON body';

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
  registry: Pick<FilaRegistry, 'metadata'> & Partial<Pick<FilaRegistry, 'runtimes'>>,
  resource?: string,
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
    return normalizeHttpException(status, response, exception.cause);
  }
  if (isPrismaError(exception)) {
    return (
      prismaErrorToFilaError(exception, registry.metadata, uniqueScope(registry, resource)) ??
      filaError('internal', INTERNAL)
    );
  }
  return filaError('internal', INTERNAL);
}

/**
 * A unique violation may only name the model and the writable fields of the resource that was
 * called (Gate F1, Gemini I2): the keys of its `input` and `update`.
 */
function uniqueScope(
  registry: Partial<Pick<FilaRegistry, 'runtimes'>>,
  name: string | undefined,
): UniqueScope | undefined {
  const runtime = name === undefined ? undefined : registry.runtimes?.get(name);
  if (!runtime) return undefined;
  return {
    model: runtime.resource.model,
    fields: new Set([
      ...Object.keys(runtime.resource.input.shape),
      ...Object.keys(runtime.resource.update.shape),
    ]),
  };
}

function normalizeHttpException(status: number, response: unknown, cause: unknown): FilaErrorBody {
  const code = CODE_BY_STATUS[status];
  // A 5xx keeps its status (502 from an upstream, 503 in maintenance…) but never its text: it may
  // name internals (WP1.2 review I3).
  if (status >= 500) return { statusCode: status, message: INTERNAL, code: 'internal' };
  // The body parser's 400 for malformed JSON carries the text of `JSON.parse` (`Unexpected token…`);
  // the answer is a fixed message instead (Gate F1 N5).
  if (status === 400 && cause instanceof SyntaxError) {
    return { statusCode: 400, message: MALFORMED_JSON, code: 'bad_request' };
  }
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
 * The paths the global `FilaExceptionFilter` answers with the protocol body, anchored at the start
 * (WP1.2 review I4): `/{globalPrefix}/{path}` followed by `/` or the end, never a lookalike such as
 * `/api/users/admin/…`. With `path: ''` (resources at the root of the global prefix) it is
 * `/{globalPrefix}/{resource}` for each resource that has a generated controller, so the rest of the
 * app (`/api/health`…) keeps Nest's default handling. Case-insensitive, like Express routing.
 */
export function adminPrefixPattern(
  globalPrefix: string,
  path: string,
  resources: readonly string[],
): RegExp {
  const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const segments = (text: string) => text.split('/').filter(Boolean).map(escapeRegex);
  const base = ['', ...segments(globalPrefix), ...segments(path)].join('/');
  if (path.split('/').some(Boolean)) return new RegExp(`^${base}(?:/|$)`, 'i');
  if (resources.length === 0) return /(?!)/;
  return new RegExp(`^${base}/(?:${resources.map(escapeRegex).join('|')})(?:/|$)`, 'i');
}

/** The path as the router sees it (`/%61dmin` is `/admin`); malformed escapes stay as they are. */
export function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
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
  private readonly resourcePrefixes: readonly string[];

  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    private readonly adapterHost: HttpAdapterHost,
    // The global prefix (`app.setGlobalPrefix`) is set after the providers exist: read per request.
    @Optional() private readonly config?: ApplicationConfig,
  ) {
    this.resourcePrefixes = [...registry.runtimes.values()]
      .filter((runtime) => runtime.controller)
      .map((runtime) => runtime.name);
  }

  /** Whether a request path is under the admin prefix (see `adminPrefixPattern`). */
  private underPrefix(path: string): boolean {
    return adminPrefixPattern(
      this.config?.getGlobalPrefix() ?? '',
      this.registry.path,
      this.resourcePrefixes,
    ).test(decodePath(path));
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      this.fallback.catch(exception, host);
      return;
    }
    const http = host.switchToHttp();
    const request = http.getRequest<FilaRequest>();
    if (!isFilaRequest(request) && !this.underPrefix(requestPath(request))) {
      this.fallback.catch(exception, host);
      return;
    }
    const body = toFilaErrorBody(exception, this.registry, requestResource(request));
    if (body.statusCode >= 500) this.log(exception);
    this.adapterHost.httpAdapter.reply(http.getResponse(), body, body.statusCode);
  }

  /** Nest's default handling. Created on first use: the HTTP adapter is not set at construction. */
  private get fallback(): BaseExceptionFilter {
    this.fallbackFilter ??= new BaseExceptionFilter(this.adapterHost.httpAdapter);
    return this.fallbackFilter;
  }

  private log(exception: unknown): void {
    const entry = logEntryOf(exception);
    if (entry.stack === undefined) this.logger.error(entry.message);
    else this.logger.error(entry.message, entry.stack);
  }
}

/**
 * What the filter logs for a 5xx. A Prisma error's message can quote the arguments of the failing
 * call (a `PrismaClientValidationError` prints the whole `data`, column values included), so for
 * those only the error name, its code and the stack frames are logged (review WP2.9 N4).
 */
export function logEntryOf(exception: unknown): { message: string; stack?: string } {
  if (exception instanceof QueryCompileError) {
    return withStack(`Query compile error (server bug): ${exception.message}`, exception.stack);
  }
  if (isPrismaError(exception)) {
    const code = (exception as { code?: unknown }).code;
    const message = `Prisma error: ${exception.name}${typeof code === 'string' ? ` ${code}` : ''} (message withheld: it can quote the query arguments)`;
    const stack = (exception as { stack?: unknown }).stack;
    return withStack(message, typeof stack === 'string' ? stackFrames(stack) : undefined);
  }
  if (exception instanceof Error) {
    return withStack(`Unexpected error: ${exception.message}`, exception.stack);
  }
  return { message: `Unexpected error: ${String(exception)}` };
}

function withStack(
  message: string,
  stack: string | undefined,
): { message: string; stack?: string } {
  return stack ? { message, stack } : { message };
}

/** Only the `at …` lines of a stack (its first lines repeat the message). */
function stackFrames(stack: string): string | undefined {
  const frames = stack.split('\n').filter((line) => /^\s+at /.test(line));
  return frames.length > 0 ? frames.join('\n') : undefined;
}
