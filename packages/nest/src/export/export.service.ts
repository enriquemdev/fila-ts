/**
 * CSV export (WP2.10, docs/protocol.md §20): `GET`/`HEAD /:resource/export/csv`.
 *
 * Order (§20.2): 401 (guard) → 404 (no export) → 403 (`viewAny`, `export`, no visible column) →
 * 400 (query) → 422 (`export_too_large`, counted first) → 200. The rows are the list's: the same
 * parser, whitelist, compiler, `scope` (with `operation: 'list'`) and order. They are read in keyset
 * batches and streamed with backpressure; an error after the headers aborts the response (§20.5).
 */
import type { ServerResponse } from 'node:http';
import { pipeline, Readable } from 'node:stream';
import {
  contentDisposition,
  DEFAULT_EXPORT_BATCH_SIZE,
  DEFAULT_EXPORT_MAX_ROWS,
  EXPORT_LIMIT_HEADER,
  EXPORT_ROWS_HEADER,
  exportFilename,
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
import type { FilaRegistry, ResourceRuntime } from '../module/registry.ts';
import { filaHttpError, rawQuery, requestUser } from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import { authorize, forbidden, type PolicySubject } from '../policy/policy.ts';
import { andWhere, assertWhere } from '../query/compile.ts';
import type { OrderByInput } from '../query/types.ts';
import type { FilaExportEvent, FilaExportOptions, FilaExportOutcome } from './export.types.ts';
import {
  type ExportRuntime,
  headerRow,
  type ResolvedExportColumn,
  recordRow,
} from './export-runtime.ts';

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

/** More rows appeared during the stream than the cap allows (§20.6). */
export class ExportLimitError extends Error {
  override readonly name = 'ExportLimitError';
}

/** What the response looks like to the service: Node's `ServerResponse` (Express) or Fastify's reply. */
type ResponseLike = ServerResponse | { readonly raw: ServerResponse; hijack(): unknown };

@Injectable()
export class FilaExportService implements OnModuleInit {
  private readonly logger = new Logger('FilaExport');

  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    @Inject(FILA_MODULE_OPTIONS) private readonly moduleOptions: FilaModuleOptions,
  ) {}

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
    const prepared = await this.prepare(name, call, nodeResponse(response, false), true);
    const { runtime } = prepared;
    // The first batch is read before any byte is sent: a database error here is still a JSON 500.
    const batchSize = this.options().batchSize ?? DEFAULT_EXPORT_BATCH_SIZE;
    const first = await this.batch(prepared, batchSize, undefined);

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

    async function* lines(): AsyncGenerator<string> {
      try {
        yield headerRow(prepared.columns, bom);
        let rows = first;
        while (rows.length > 0) {
          if (state.rows + rows.length > prepared.maxRows) {
            throw new ExportLimitError(
              `More than ${prepared.maxRows} rows appeared while exporting ${runtime.name}`,
            );
          }
          let chunk = '';
          for (const row of rows) {
            chunk += recordRow(prepared.columns, exportRuntime.serialize(row), booleans);
          }
          state.rows += rows.length;
          yield chunk;
          if (rows.length < batchSize) break;
          rows = await self.batch(prepared, batchSize, rows[rows.length - 1]);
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
        if (!error && state.completed) {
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
      throw filaHttpError(notFoundError(`There is no CSV export of ${name}`));
    }
    const subject: PolicySubject = {
      user: requestUser(call.request),
      strict: this.moduleOptions.strictPolicies === true,
    };
    await authorize(runtime, subject, 'viewAny');
    await authorize(runtime, subject, 'export');
    const columns: ResolvedExportColumn[] = [];
    for (const column of exportRuntime.columns) {
      if (!column.visible || (await column.visible(subject.user)) === true) columns.push(column);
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
      throw filaHttpError(
        filaError(
          'export_too_large',
          `This export has ${count} rows; the limit is ${maxRows}. Narrow it down with filters or search.`,
        ),
      );
    }
    return prepared;
  }

  /** One keyset batch: the rows after `cursor` (the last raw row of the previous batch). */
  private batch(prepared: PreparedExport, take: number, cursor: Row | undefined): Promise<Row[]> {
    const { runtime } = prepared;
    const exportRuntime = exportOf(runtime);
    const where = cursor
      ? andWhere(
          prepared.where,
          runtime.compiler.after(prepared.sort, (path) => rawValue(cursor, path)),
        )
      : prepared.where;
    return Promise.resolve(
      delegateOf(this.moduleOptions.prisma, runtime).findMany({
        where,
        orderBy: prepared.orderBy,
        take,
        select: exportRuntime.select,
      }),
    ) as Promise<Row[]>;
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
