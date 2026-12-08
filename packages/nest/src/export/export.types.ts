/**
 * Server contracts of the CSV export (WP2.10, docs/protocol.md §20): what a resource declares
 * (`defineResourceServer(resource, { export })`) and what the module configures
 * (`FilaModuleOptions.export`, including the audit hook).
 */
import type { AnyResource, InferRecord, ParsedExportQuery, ResourcePath } from '@fila-ts/core';
import type { ExecutionContext } from '@nestjs/common';

type Awaitable<T> = T | PromiseLike<T>;

/** What a custom `format` returns for one cell; encoded like a value of its type (§20.4). */
export type ExportCellValue = string | number | boolean | null | undefined;

/**
 * One column of the export. `field` is a key of the record schema or `relation.field` of a declared
 * `belongsTo` whose field is a key of the target's record schema (checked at startup).
 */
export interface ExportColumn<R extends AnyResource = AnyResource, TUser = unknown> {
  readonly field: ResourcePath<R>;
  /** Header. Default: the table column's label, else `fieldLabel(field)`. */
  readonly label?: string;
  /** Enums: the raw value (default) or its label (the `badge` column's `labels`, else `fieldLabel`). */
  readonly values?: 'raw' | 'label';
  /** Numbers and decimals: exactly this many fraction digits (decimal rounding, half away from zero). */
  readonly decimals?: number;
  /**
   * Replaces the default formatting of this column: receives the serialized value (docs/protocol.md
   * §2) and the record (with its relations). Its result is still neutralized and quoted (§20.4).
   */
  format?(value: unknown, record: InferRecord<R>): ExportCellValue;
  /**
   * The formula guard (§20.4): cells starting with `=`, `+`, `-`, `@`… get a leading `'`, which
   * spreadsheets **show**. `false` writes this column's cells as they are (still quoted): only for
   * values validated on write that can never start a formula (an E.164 phone checked by the input
   * schema), since a spreadsheet will evaluate a cell such as `=HYPERLINK(…)`. Default `true`.
   */
  readonly formulaGuard?: boolean;
  /**
   * Read rule of the column (§20.3): only `true` includes it; throwing aborts the request. Columns
   * a user may not see are left out of the header and of every row.
   */
  visible?(user: TUser): Awaitable<boolean>;
}

/** `defineResourceServer(resource, { export: { … } })` (`true` = every default). */
export interface ResourceExportOptions<R extends AnyResource = AnyResource, TUser = unknown> {
  /** Default: the table's columns, in order (§20.3). */
  readonly columns?: readonly ExportColumn<R, TUser>[];
  /** Row cap of this resource; wins over the module's. 1…`MAX_EXPORT_ROWS`. */
  readonly maxRows?: number;
  /** Base of the file name. Default: the resource name. */
  readonly filename?: string;
  /** Start the file with a UTF-8 BOM. Default: the module's (`true`). */
  readonly bom?: boolean;
  /** Text of `true` and `false` cells. Default `['true', 'false']`. */
  readonly booleans?: readonly [string, string];
}

/** How an export ended (§20.8). */
export type FilaExportOutcome = 'completed' | 'too_large' | 'aborted' | 'failed';

/** What the audit hook receives (§20.8). */
export interface FilaExportEvent<TUser = unknown> {
  readonly user: TUser;
  readonly resource: string;
  /** The validated query: `sort`, `search`, `searchTerms`, `filters`, `trashed`. */
  readonly query: ParsedExportQuery;
  /** Paths of the exported columns, after their `visible` rules. */
  readonly columns: readonly string[];
  /** Rows sent (`too_large`: rows counted). */
  readonly rows: number;
  readonly outcome: FilaExportOutcome;
  /** The error of a `failed` export. */
  readonly error?: unknown;
  /** The Nest context of the request (headers, IP…). */
  readonly execution: ExecutionContext;
}

/** `FilaModuleOptions.export`: defaults for every exportable resource and the audit hook. */
export interface FilaExportOptions<TUser = unknown> {
  /** Row cap (§20.6). Default `DEFAULT_EXPORT_MAX_ROWS` (10 000); at most `MAX_EXPORT_ROWS`. */
  readonly maxRows?: number;
  /** UTF-8 BOM at the start of every file. Default `true` (Excel needs it). */
  readonly bom?: boolean;
  /** Rows per keyset batch (§20.5). Default `DEFAULT_EXPORT_BATCH_SIZE` (500). */
  readonly batchSize?: number;
  /**
   * Audit hook (§20.8). For `completed` it runs before the response ends and throwing aborts the
   * download; for the other outcomes its errors are only logged.
   */
  onExport?(event: FilaExportEvent<TUser>): Awaitable<void>;
}
