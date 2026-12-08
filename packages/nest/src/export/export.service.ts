/**
 * CSV export (WP2.10, docs/protocol.md §20): `GET`/`HEAD /:resource/export/csv`.
 *
 * Order (§20.2): 401 (guard) → 404 (no export) → 403 (`viewAny`, `export`, no visible column) →
 * 400 (query) → 422 (`export_too_large`, counted first) → 200. The rows are the list's: the same
 * parser, whitelist, compiler, `scope` (with `operation: 'list'`) and order. They are read in keyset
 * batches when every sort key has an exact cursor (else OFFSET batches, see keyset-safety.ts) and
 * streamed with backpressure; an error after the headers aborts the response (§20.5). A batch that
 * repeats rows, or a file whose row count disagrees with the database, also aborts it: never a
 * clean-looking file with rows missing or twice.
 */
import type { ServerResponse } from 'node:http';
import { pipeline, Readable } from 'node:stream';
import {
  contentDisposition,
  DEFAULT_EXPORT_BATCH_SIZE,
  DEFAULT_EXPORT_MAX_ROWS,
  EXPORT_ERROR_HEADER,
  EXPORT_LIMIT_HEADER,
  EXPORT_ROWS_HEADER,
  exportFilename,
  exportTooLargeMessage,
  filaError,
  MAX_EXPORT_BATCH_SIZE,
  MAX_EXPORT_ROWS,
  notFoundError,
  type ParsedExportQuery,
  parseExportQuery,
  ResourceDefinitionError,
  type Sort,
} from '@fila-ts/core';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type {
  FilaModuleOptions,
  PrismaDelegateLike,
  ResourceContext,
  WhereInput,
} from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import { FILA_REGISTRY } from '../module/constants.ts';
import { toFilaErrorBody } from '../module/exception.filter.ts';
import type { FilaRegistry, ResourceRuntime } from '../module/registry.ts';
import {
  type FilaRequest,
  filaHttpError,
  rawQuery,
  requestPath,
  requestUser,
} from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import { authorize, can, forbidden, type PolicySubject } from '../policy/policy.ts';
import { andWhere, assertWhere } from '../query/compile.ts';
import type { OrderByInput } from '../query/types.ts';
import type { FilaExportEvent, FilaExportOptions, FilaExportOutcome } from './export.types.ts';
import {
  type ExportRuntime,
  headerRow,
  type ResolvedExportColumn,
  recordRow,
} from './export-runtime.ts';
import { KeysetSafety } from './keyset-safety.ts';

type Row = Record<string, unknown>;

/** Everything checked and computed before the first byte (shared by `GET` and `HEAD`). */
interface PreparedExport {
  readonly runtime: ResourceRuntime;
  readonly subject: PolicySubject;
  readonly query: ParsedExportQuery;
  readonly sort: readonly Sort[];
  readonly where: WhereInput;
  readonly orderBy: readonly OrderByInput[];
  readonly columns: readonly ResolvedExportColumn[];
  readonly count: number;
  readonly maxRows: number;
  readonly filename: string;
}

/** How the batches follow the list's order (§20.5). */
type BatchStrategy =
  | { readonly kind: 'keyset'; readonly enumOrder: ReadonlyMap<string, readonly string[]> }
  | { readonly kind: 'offset'; readonly reason: string };

interface StreamPlan extends PreparedExport {
  readonly strategy: BatchStrategy;
}

/** More rows appeared during the stream than the cap allows (§20.6). */
export class ExportLimitError extends Error {
  override readonly name = 'ExportLimitError';
}

/**
 * The batches did not give the list's rows exactly once (a repeated row, or a row count the
 * database contradicts at the end): the response is aborted instead of ending a wrong file (§20.5).
 */
export class ExportConsistencyError extends Error {
  override readonly name = 'ExportConsistencyError';
}

/** What the response looks like to the service: Node's `ServerResponse` (Express) or Fastify's reply. */
type ResponseLike = ServerResponse | { readonly raw: ServerResponse; hijack(): unknown };

@Injectable()
export class FilaExportService implements OnModuleInit {
  private readonly logger = new Logger('FilaExport');
  private readonly safety: KeysetSafety;
  private readonly warned = new Set<string>();

  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    @Inject(FILA_MODULE_OPTIONS) private readonly moduleOptions: FilaModuleOptions,
  ) {
    this.safety = new KeysetSafety(moduleOptions.prisma, registry.metadata);
  }

  /** Checks `FilaModuleOptions.export` (it may come from a factory). */
  onModuleInit(): void {
    const options = this.moduleOptions.export as FilaExportOptions | undefined;
    if (options === undefined) return;
    const issues: string[] = [];
    if (typeof options !== 'object' || options === null) {
      throw new ResourceDefinitionError('FilaModule', ['export must be an object']);
    }
    const intIn = (value: unknown, max: number) =>
      value === undefined ||
      (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max);
    if (!intIn(options.maxRows, MAX_EXPORT_ROWS)) {
      issues.push(`export.maxRows must be an integer between 1 and ${MAX_EXPORT_ROWS}`);
    }
    if (!intIn(options.batchSize, MAX_EXPORT_BATCH_SIZE)) {
      issues.push(`export.batchSize must be an integer between 1 and ${MAX_EXPORT_BATCH_SIZE}`);
    }
    if (options.bom !== undefined && typeof options.bom !== 'boolean') {
      issues.push('export.bom must be a boolean');
    }
    if (options.onExport !== undefined && typeof options.onExport !== 'function') {
      issues.push('export.onExport must be a function');
    }
    if (issues.length > 0) throw new ResourceDefinitionError('FilaModule', issues);
  }

  /** `HEAD`: every check of the `GET` (count included), the headers, no body and no audit. */
  async head(name: string, call: FilaCall, response: ResponseLike): Promise<void> {
    const raw = nodeResponse(response, false);
    const prepared = await this.prepare(name, call, raw, false);
    const res = nodeResponse(response, true);
    res.statusCode = 200;
    setFileHeaders(res, prepared);
    res.end();
  }

  /** `GET`: the CSV file, streamed (§20.5). Resolves when the response is finished or aborted. */
  async csv(name: string, call: FilaCall, response: ResponseLike): Promise<void> {
    const batchSize = this.options().batchSize ?? DEFAULT_EXPORT_BATCH_SIZE;
    let prepared: StreamPlan;
    let first: Row[];
    try {
      const checked = await this.prepare(name, call, nodeResponse(response, false), true);
      prepared = { ...checked, strategy: await this.strategy(checked) };
      // The first batch is read before any byte is sent: a database error here is still an error
      // response, not a broken file.
      first = await this.batch(prepared, batchSize, undefined, 0);
    } catch (error) {
      // The browser itself navigated here (`exportMode: 'navigate'`): a JSON error page would replace
      // the panel. The error is downloaded as a small text file instead and the tab stays (§20.9).
      if (isNavigation(call.request)) {
        this.navigationError(name, nodeResponse(response, true), error);
        return;
      }
      throw error;
    }
    const { runtime } = prepared;

    const res = nodeResponse(response, true);
    res.statusCode = 200;
    setFileHeaders(res, prepared);
    const state = { rows: 0, error: undefined as unknown, completed: false };
    const exportRuntime = exportOf(runtime);
    const bom = exportRuntime.bom ?? this.options().bom ?? true;
    const booleans = exportRuntime.booleans;
    const self = this;
    // A client that goes away makes `pipeline` throw into the generator: that is `aborted`, not an
    // error of the export (only errors raised while the client is still there are `failed`).
    let clientGone = false;
    res.once('close', () => {
      if (!state.completed) clientGone = true;
    });

    const idField = runtime.whitelist.id.field;

    async function* lines(): AsyncGenerator<string> {
      try {
        yield headerRow(prepared.columns, bom);
        let rows = first;
        let previous = new Set<string>();
        while (rows.length > 0) {
          if (state.rows + rows.length > prepared.maxRows) {
            throw new ExportLimitError(
              `More than ${prepared.maxRows} rows appeared while exporting ${runtime.name}`,
            );
          }
          // A batch that gives back a row of the previous one means the cursor did not move past
          // it (an inexact cursor, or rows shifting under OFFSET): stop instead of looping or
          // writing it twice.
          const ids = rows.map((row) => String(row[idField]));
          if (ids.some((id) => previous.has(id))) {
            throw new ExportConsistencyError(
              `A batch of ${runtime.name} repeated a row; the export was stopped`,
            );
          }
          let chunk = '';
          for (const row of rows) {
            chunk += recordRow(prepared.columns, exportRuntime.serialize(row), booleans);
          }
          state.rows += rows.length;
          yield chunk;
          if (rows.length < batchSize) break;
          previous = new Set(ids);
          rows = await self.batch(prepared, batchSize, rows[rows.length - 1], state.rows);
        }
        // Every row exactly once: the count of the file must be the database's (counted again
        // when it differs from the first count, rows may have been added or removed meanwhile).
        if (state.rows !== prepared.count) {
          const now = await delegateOf(self.moduleOptions.prisma, runtime).count({
            where: prepared.where,
          });
          if (now !== state.rows) {
            throw new ExportConsistencyError(
              `Exported ${state.rows} rows of ${runtime.name} but ${now} match; the export was stopped`,
            );
          }
        }
        // Before the response ends: an audit that throws aborts the download (§20.8).
        await self.audit(prepared, call, 'completed', state.rows, undefined, true);
        state.completed = true;
      } catch (error) {
        if (!clientGone) state.error = error;
        throw error;
      }
    }

    await new Promise<void>((resolve) => {
      pipeline(Readable.from(lines(), { objectMode: false }), res, (error) => {
        // Audited once: a client that leaves after the `completed` audit (the whole file was
        // handed to the socket) does not add an `aborted` (review WP2.10 N3).
        if (state.completed) {
          if (error && !res.destroyed) res.destroy();
          resolve();
          return;
        }
        // Headers are gone: the only honest signal left is an aborted response (§20.5). `pipeline`
        // has destroyed `res` (its socket), so the chunked body never gets its final chunk.
        if (!res.destroyed) res.destroy();
        const outcome: FilaExportOutcome = state.error !== undefined ? 'failed' : 'aborted';
        if (outcome === 'failed') {
          this.logger.error(
            `Export of ${runtime.name} aborted after ${state.rows} rows`,
            state.error instanceof Error ? state.error.stack : String(state.error),
          );
        }
        void this.audit(prepared, call, outcome, state.rows, state.error, false).finally(resolve);
      });
    });
  }

  // ── preparation ──

  private async prepare(
    name: string,
    call: FilaCall,
    response: ServerResponse,
    audited: boolean,
  ): Promise<PreparedExport> {
    const runtime = this.registry.runtimes.get(name);
    const exportRuntime = runtime?.export;
    if (!runtime || !exportRuntime || !runtime.controller) {
      // The same answer as a route that does not exist (review WP2.10 N8).
      throw filaHttpError(
        notFoundError(`Cannot ${call.request.method ?? 'GET'} ${requestPath(call.request)}`),
      );
    }
    const subject: PolicySubject = {
      user: requestUser(call.request),
      strict: this.moduleOptions.strictPolicies === true,
    };
    await authorize(runtime, subject, 'viewAny');
    await authorize(runtime, subject, 'export');
    const columns: ResolvedExportColumn[] = [];
    const targets = new Map<string, boolean>();
    for (const column of exportRuntime.columns) {
      if (column.visible && (await column.visible(subject.user)) !== true) continue;
      // A relation attribute the list does not show needs the target's own `viewAny` (§20.3,
      // review WP2.10 M1): without it the column is left out, like a `visible` that says no.
      if (column.target !== undefined && !column.listed) {
        let allowed = targets.get(column.target);
        if (allowed === undefined) {
          const target = this.registry.runtimes.get(column.target);
          allowed = target !== undefined && (await can(target, subject, 'viewAny'));
          targets.set(column.target, allowed);
        }
        if (!allowed) continue;
      }
      columns.push(column);
    }
    if (columns.length === 0) throw forbidden(runtime, 'export');

    const parsed = parseExportQuery(rawQuery(call.request), runtime.whitelist);
    if (!parsed.ok) throw filaHttpError(parsed.error);
    const query = parsed.value;
    const scope = await this.scope(runtime, call);
    // The list's compiler, unchanged: `page`/`perPage` only feed `skip`/`take`, which the export
    // replaces with keyset batches.
    const compiled = runtime.compiler.list({ ...query, page: 1, perPage: 1 }, { scope });
    const where = compiled.findMany.where;
    const count = await delegateOf(this.moduleOptions.prisma, runtime).count({ where });
    const maxRows = exportRuntime.maxRows ?? this.options().maxRows ?? DEFAULT_EXPORT_MAX_ROWS;
    const prepared: PreparedExport = {
      runtime,
      subject,
      query,
      sort: query.sort,
      where,
      orderBy: compiled.findMany.orderBy,
      columns,
      count,
      maxRows,
      filename: exportFilename(exportRuntime.filename),
    };
    if (count > maxRows) {
      response.setHeader(EXPORT_ROWS_HEADER, String(count));
      response.setHeader(EXPORT_LIMIT_HEADER, String(maxRows));
      if (audited) await this.audit(prepared, call, 'too_large', count, undefined, false);
      throw filaHttpError(filaError('export_too_large', exportTooLargeMessage(count, maxRows)));
    }
    return prepared;
  }

  /**
   * One batch: with `keyset`, the rows after `cursor` (the last raw row of the previous batch);
   * with `offset`, the rows after the first `done`.
   */
  private batch(
    prepared: StreamPlan,
    take: number,
    cursor: Row | undefined,
    done: number,
  ): Promise<Row[]> {
    const { runtime, strategy } = prepared;
    const exportRuntime = exportOf(runtime);
    const keyset = strategy.kind === 'keyset';
    const where =
      keyset && cursor
        ? andWhere(
            prepared.where,
            runtime.compiler.after(prepared.sort, (path) => rawValue(cursor, path), {
              enumOrder: (path) => strategy.enumOrder.get(path),
            }),
          )
        : prepared.where;
    return Promise.resolve(
      delegateOf(this.moduleOptions.prisma, runtime).findMany({
        where,
        orderBy: prepared.orderBy,
        ...(!keyset && done > 0 ? { skip: done } : {}),
        take,
        select: exportRuntime.select,
      }),
    ) as Promise<Row[]>;
  }

  /**
   * Keyset when every sort key has an exact cursor and the database's comparison (enums in
   * Postgres' order); OFFSET batches otherwise (review WP2.10 S1/S2).
   */
  private async strategy(prepared: PreparedExport): Promise<BatchStrategy> {
    const { runtime } = prepared;
    const enumOrder = new Map<string, readonly string[]>();
    for (const key of runtime.compiler.sortKeys(prepared.sort)) {
      const field = runtime.whitelist.fields.get(key.field);
      const relation = field?.relation
        ? runtime.whitelist.relations.get(field.relation)
        : undefined;
      const model = relation ? relation.model : runtime.resource.model;
      const attribute = relation ? key.field.slice(relation.name.length + 1) : key.field;
      const check = await this.safety.check(model, attribute);
      if (!check.safe) {
        const reason = `${key.field}: ${check.reason}`;
        const warning = `${runtime.name}.${reason}`;
        if (!this.warned.has(warning)) {
          this.warned.add(warning);
          this.logger.warn(
            `CSV export of ${runtime.name} sorted by ${key.field} uses OFFSET batches (${check.reason})`,
          );
        }
        return { kind: 'offset', reason };
      }
      if (check.enumOrder) enumOrder.set(key.field, check.enumOrder);
    }
    return { kind: 'keyset', enumOrder };
  }

  /** An error of a navigated export, as a downloaded text file (§20.9). */
  private navigationError(name: string, res: ServerResponse, error: unknown): void {
    const body = toFilaErrorBody(error, this.registry, name);
    if (body.statusCode >= 500) {
      this.logger.error(
        `Export of ${name} failed before the first row`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    const base = this.registry.runtimes.get(name)?.export?.filename ?? name;
    // 200: Chrome shows "This site can't be reached" instead of downloading a non-2xx attachment
    // (WebKit downloads both). The error stays in a header and in the file.
    res.statusCode = 200;
    res.setHeader(EXPORT_ERROR_HEADER, `${body.statusCode} ${body.code ?? 'error'}`);
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.setHeader('content-disposition', contentDisposition(`${base}-export-error.txt`));
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.end(`${body.message}\r\n`);
  }

  /** The list's scope: `operation: 'list'`, so a scope can never leave the export unbounded. */
  private async scope(runtime: ResourceRuntime, call: FilaCall): Promise<WhereInput | undefined> {
    const scope = runtime.server.scope as
      | ((context: ResourceContext<unknown>) => unknown)
      | undefined;
    if (!scope) return undefined;
    const where = await scope({
      user: requestUser(call.request),
      resource: runtime.name,
      operation: 'list',
      execution: call.execution,
    });
    if (where === undefined) return undefined;
    assertWhere(where, `scope of "${runtime.name}"`);
    return where;
  }

  private async audit(
    prepared: PreparedExport,
    call: FilaCall,
    outcome: FilaExportOutcome,
    rows: number,
    error: unknown,
    rethrow: boolean,
  ): Promise<void> {
    const onExport = this.options().onExport;
    if (!onExport) return;
    const event: FilaExportEvent = {
      user: prepared.subject.user,
      resource: prepared.runtime.name,
      query: prepared.query,
      columns: prepared.columns.map((column) => column.path),
      rows,
      outcome,
      ...(error !== undefined ? { error } : {}),
      execution: call.execution,
    };
    try {
      await onExport.call(this.options(), event);
    } catch (auditError) {
      if (rethrow) throw auditError;
      this.logger.error(
        `export.onExport failed for ${prepared.runtime.name} (${outcome})`,
        auditError instanceof Error ? auditError.stack : String(auditError),
      );
    }
  }

  private options(): FilaExportOptions {
    return (this.moduleOptions.export as FilaExportOptions | undefined) ?? {};
  }
}

/** A request the browser sent as a top-level navigation (`Sec-Fetch-Mode: navigate`). */
function isNavigation(request: FilaRequest): boolean {
  const mode = request.headers?.['sec-fetch-mode'];
  return mode === 'navigate';
}

function setFileHeaders(res: ServerResponse, prepared: PreparedExport): void {
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', contentDisposition(prepared.filename));
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader(EXPORT_ROWS_HEADER, String(prepared.count));
}

/** Node's response; with Fastify, `hijack` it only once the service writes the body itself. */
function nodeResponse(response: ResponseLike, take: boolean): ServerResponse {
  if ('raw' in response && typeof response.hijack === 'function') {
    if (take) response.hijack();
    return response.raw;
  }
  return response as ServerResponse;
}

function exportOf(runtime: ResourceRuntime): ExportRuntime {
  if (!runtime.export) throw new Error(`No export runtime for ${runtime.name}`);
  return runtime.export;
}

/** The raw database value of a sort key in a row (`customer.name` through its relation). */
function rawValue(row: Row, path: string): unknown {
  const dot = path.indexOf('.');
  if (dot < 0) return row[path];
  const related = row[path.slice(0, dot)];
  if (typeof related !== 'object' || related === null) return null;
  return (related as Row)[path.slice(dot + 1)];
}

function delegateOf(client: unknown, runtime: ResourceRuntime): PrismaDelegateLike {
  const delegate =
    typeof client === 'object' && client !== null
      ? (client as Record<string, unknown>)[runtime.delegate]
      : undefined;
  if (typeof delegate !== 'object' || delegate === null) {
    throw new Error(`No Prisma delegate "${runtime.delegate}"`);
  }
  return delegate as PrismaDelegateLike;
}
