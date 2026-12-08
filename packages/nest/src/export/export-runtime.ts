/**
 * What the CSV export of one resource needs, resolved once at startup (docs/protocol.md §20.3,
 * §20.4): its columns (checked against the record schemas), the `select` and serializer of each
 * batch (the record plus the relation attributes the columns and the sort keys read), and the
 * formatting of each cell.
 */
import {
  type Column,
  CSV_BOM,
  currencyFractionDigits,
  encodeCsvRow,
  type FieldMeta,
  fieldLabel,
  getFieldMeta,
  getModelMeta,
  MAX_EXPORT_ROWS,
  type ModelMetadata,
  type ResourceWhitelist,
  roundDecimalString,
  type WhitelistRelation,
} from '@fila-ts/core';
import type { AnyResourceServer } from '../contracts.ts';
import {
  createRecordSerializer,
  type JsonRecord,
  type RecordSerializer,
} from '../prisma/serialize.ts';
import { compileSelect } from '../query/compile.ts';
import type { SelectInput } from '../query/types.ts';
import type { ExportCellValue, ExportColumn, ResourceExportOptions } from './export.types.ts';

/** How a column's values are written (§20.4), from the Prisma metadata. */
export type ExportValueKind =
  | 'string'
  | 'number'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'enum'
  | 'json';

type LooseFormat = (value: unknown, record: JsonRecord) => ExportCellValue;
type LooseVisible = (user: unknown) => unknown;

export interface ResolvedExportColumn {
  readonly path: string;
  readonly label: string;
  /** `customer` of `customer.name`; absent for the record's own fields. */
  readonly relation?: string;
  /** The relation's target resource (its `viewAny` guards attributes the list does not show). */
  readonly target?: string;
  /** The list also shows this relation attribute (`relation.select`, e.g. the title). */
  readonly listed?: boolean;
  /** `false`: the cells are written without the formula guard (`ExportColumn.formulaGuard`). */
  readonly formulaGuard: boolean;
  readonly attribute: string;
  readonly kind: ExportValueKind;
  readonly decimals?: number;
  readonly values: 'raw' | 'label';
  /** Labels of enum values (`values: 'label'`). */
  readonly labels?: Readonly<Record<string, string>>;
  readonly format?: LooseFormat;
  readonly visible?: LooseVisible;
}

export interface ExportRuntime {
  readonly columns: readonly ResolvedExportColumn[];
  readonly maxRows?: number;
  readonly filename: string;
  readonly bom?: boolean;
  readonly booleans: readonly [string, string];
  /** Batch `select`: the record's plus the relation attributes columns and sort keys read. */
  readonly select: SelectInput;
  readonly serialize: RecordSerializer;
}

/** Resolves `server.export` of one resource, or returns its problems (`ResourceDefinitionError`). */
export function resolveExport(
  server: AnyResourceServer,
  whitelist: ResourceWhitelist,
  metadata: ModelMetadata,
  targetSelect: (resource: string) => readonly string[] | undefined,
): { runtime?: ExportRuntime; issues: string[] } {
  const option = server.export as boolean | ResourceExportOptions | undefined;
  const issues: string[] = [];
  if (option === undefined || option === false) return { issues };
  if (option !== true && (typeof option !== 'object' || option === null || Array.isArray(option))) {
    return { issues: ['export must be true or an object'] };
  }
  const options: ResourceExportOptions = option === true ? {} : option;
  for (const key of Object.keys(options)) {
    if (!['columns', 'maxRows', 'filename', 'bom', 'booleans'].includes(key)) {
      issues.push(`export.${key} is not an export option`);
    }
  }
  const { resource } = server;
  if (
    options.maxRows !== undefined &&
    (!Number.isInteger(options.maxRows) || options.maxRows < 1 || options.maxRows > MAX_EXPORT_ROWS)
  ) {
    issues.push(`export.maxRows must be an integer between 1 and ${MAX_EXPORT_ROWS}`);
  }
  if (options.bom !== undefined && typeof options.bom !== 'boolean') {
    issues.push('export.bom must be a boolean');
  }
  if (
    options.filename !== undefined &&
    (typeof options.filename !== 'string' || options.filename.trim() === '')
  ) {
    issues.push('export.filename must be a non-empty string');
  }
  if (
    options.booleans !== undefined &&
    (!Array.isArray(options.booleans) ||
      options.booleans.length !== 2 ||
      options.booleans.some((text) => typeof text !== 'string'))
  ) {
    issues.push('export.booleans must be two strings ([true, false])');
  }

  const model = getModelMeta(metadata, resource.model);
  if (!model) return { issues: [...issues, `model ${resource.model} is not in the metadata`] };
  const recordKeys = new Set(whitelist.select);
  const tableColumns = new Map(resource.table.columns.map((column) => [column.field, column]));
  const declared: readonly ExportColumn[] =
    options.columns ?? resource.table.columns.map((column) => ({ field: column.field }));
  if (!Array.isArray(declared) || declared.length === 0) {
    issues.push('export.columns must list at least one column');
  }
  const extra = new Map<string, Set<string>>();
  const addExtra = (relation: string, attribute: string) => {
    let set = extra.get(relation);
    if (!set) {
      set = new Set();
      extra.set(relation, set);
    }
    set.add(attribute);
  };
  const columns: ResolvedExportColumn[] = [];
  const seen = new Set<string>();
  for (const [index, column] of (Array.isArray(declared) ? declared : []).entries()) {
    const where = `export.columns[${index}]`;
    const path = (column as { field?: unknown })?.field;
    if (typeof path !== 'string') {
      issues.push(`${where}: field must be a string`);
      continue;
    }
    if (seen.has(path)) issues.push(`${where}: "${path}" is exported twice`);
    seen.add(path);
    const dot = path.indexOf('.');
    let meta: FieldMeta | undefined;
    let relation: WhitelistRelation | undefined;
    const attribute = dot < 0 ? path : path.slice(dot + 1);
    if (dot < 0) {
      // Only keys of the record schema: what the API returns, never another column (§20.3).
      if (!recordKeys.has(path)) {
        issues.push(`${where}: "${path}" is not a key of the record schema`);
        continue;
      }
      meta = getFieldMeta(model, path);
    } else {
      relation = whitelist.relations.get(path.slice(0, dot));
      if (!relation || attribute.includes('.')) {
        issues.push(`${where}: "${path}" does not go through a declared belongsTo relation`);
        continue;
      }
      if (!targetSelect(relation.resource)?.includes(attribute)) {
        issues.push(
          `${where}: "${attribute}" is not a key of the record schema of "${relation.resource}"`,
        );
        continue;
      }
      const target = getModelMeta(metadata, relation.model);
      meta = target ? getFieldMeta(target, attribute) : undefined;
      if (!relation.select.includes(attribute)) addExtra(relation.name, attribute);
    }
    if (!meta || (meta.kind !== 'scalar' && meta.kind !== 'enum')) {
      issues.push(`${where}: "${path}" is not a column`);
      continue;
    }
    const table = tableColumns.get(path) as Column | undefined;
    const kind = kindOf(meta);
    if (column.values !== undefined && column.values !== 'raw' && column.values !== 'label') {
      issues.push(`${where}: values must be "raw" or "label"`);
    }
    if (
      column.decimals !== undefined &&
      (!Number.isInteger(column.decimals) || column.decimals < 0 || column.decimals > 20)
    ) {
      issues.push(`${where}: decimals must be an integer between 0 and 20`);
    }
    if (column.format !== undefined && typeof column.format !== 'function') {
      issues.push(`${where}: format must be a function`);
    }
    if (column.visible !== undefined && typeof column.visible !== 'function') {
      issues.push(`${where}: visible must be a function`);
    }
    if (column.formulaGuard !== undefined && typeof column.formulaGuard !== 'boolean') {
      issues.push(`${where}: formulaGuard must be a boolean`);
    }
    const money = table?.type === 'money' ? table.currency : undefined;
    const baseLabel = column.label ?? table?.label ?? fieldLabel(path);
    const label = column.label === undefined && money ? `${baseLabel} (${money})` : baseLabel;
    const decimals =
      column.decimals ?? (money !== undefined ? currencyFractionDigits(money) : undefined);
    const labels = table?.type === 'badge' ? table.labels : undefined;
    columns.push({
      path,
      label,
      ...(relation
        ? {
            relation: relation.name,
            target: relation.resource,
            listed: relation.select.includes(attribute),
          }
        : {}),
      attribute,
      kind,
      ...(decimals !== undefined ? { decimals } : {}),
      values: column.values ?? 'raw',
      formulaGuard: column.formulaGuard !== false,
      ...(labels ? { labels } : {}),
      ...(typeof column.format === 'function'
        ? { format: column.format.bind(column) as LooseFormat }
        : {}),
      ...(typeof column.visible === 'function'
        ? { visible: column.visible.bind(column) as LooseVisible }
        : {}),
    });
  }
  // The keyset cursor reads every sort key from the raw row: relation sort keys must be selected.
  for (const field of whitelist.fields.values()) {
    if (!field.sortable || !field.relation) continue;
    const attribute = field.path.slice(field.relation.length + 1);
    const relation = whitelist.relations.get(field.relation);
    if (relation && !relation.select.includes(attribute)) addExtra(relation.name, attribute);
  }
  if (issues.length > 0) return { issues };

  const exportWhitelist = withRelationAttributes(whitelist, extra);
  try {
    return {
      issues,
      runtime: Object.freeze({
        columns: Object.freeze(columns),
        ...(options.maxRows !== undefined ? { maxRows: options.maxRows } : {}),
        filename: options.filename ?? resource.name,
        ...(options.bom !== undefined ? { bom: options.bom } : {}),
        booleans: options.booleans ?? (['true', 'false'] as const),
        select: compileSelect(exportWhitelist, metadata),
        serialize: createRecordSerializer(exportWhitelist, metadata),
      }),
    };
  } catch (error) {
    const nested = (error as { issues?: unknown }).issues;
    return { issues: Array.isArray(nested) ? nested.map(String) : [String(error)] };
  }
}

/** The whitelist with more attributes in some relation selects (export only, never the list). */
function withRelationAttributes(
  whitelist: ResourceWhitelist,
  extra: ReadonlyMap<string, ReadonlySet<string>>,
): ResourceWhitelist {
  if (extra.size === 0) return whitelist;
  const relations = new Map<string, WhitelistRelation>();
  for (const [name, relation] of whitelist.relations) {
    const more = extra.get(name);
    relations.set(
      name,
      more ? { ...relation, select: [...new Set([...relation.select, ...more])] } : relation,
    );
  }
  return { ...whitelist, relations };
}

function kindOf(meta: FieldMeta): ExportValueKind {
  if (meta.kind === 'enum') return 'enum';
  if (meta.isList) return 'json';
  switch (meta.type) {
    case 'Int':
    case 'Float':
      return 'number';
    case 'Decimal':
    case 'BigInt':
      return 'decimal';
    case 'Boolean':
      return 'boolean';
    case 'DateTime':
      return meta.nativeType?.[0] === 'Date' ? 'date' : 'datetime';
    case 'Json':
      return 'json';
    default:
      return 'string';
  }
}

/** The serialized value of a column in a record (a missing relation reads as `null`). */
export function columnValue(column: ResolvedExportColumn, record: JsonRecord): unknown {
  if (!column.relation) return record[column.attribute];
  const related = record[column.relation];
  if (typeof related !== 'object' || related === null) return null;
  return (related as JsonRecord)[column.attribute];
}

/** One cell's text before CSV encoding (§20.4). */
export function formatCell(
  column: ResolvedExportColumn,
  record: JsonRecord,
  booleans: readonly [string, string],
): string {
  const value = columnValue(column, record);
  if (column.format) return plain(column.format(value, record), booleans);
  if (value === null || value === undefined) return '';
  switch (column.kind) {
    case 'boolean':
      return typeof value === 'boolean' ? (value ? booleans[0] : booleans[1]) : String(value);
    case 'number':
    case 'decimal': {
      const text = String(value);
      return column.decimals !== undefined
        ? roundDecimalString(numberText(text), column.decimals)
        : text;
    }
    case 'enum':
      return column.values === 'label'
        ? (column.labels?.[String(value)] ?? fieldLabel(String(value)))
        : String(value);
    case 'json':
      return typeof value === 'string' ? value : JSON.stringify(value);
    default:
      return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/** A JS number in plain decimal notation (no exponent), for exact rounding. */
function numberText(text: string): string {
  if (!/[eE]/.test(text)) return text;
  const number = Number(text);
  return Number.isFinite(number) ? number.toFixed(20).replace(/\.?0+$/, '') : text;
}

function plain(value: ExportCellValue, booleans: readonly [string, string]): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? booleans[0] : booleans[1];
  return String(value);
}

/** The header row (with the BOM first when asked). */
export function headerRow(columns: readonly ResolvedExportColumn[], bom: boolean): string {
  return `${bom ? CSV_BOM : ''}${encodeCsvRow(columns.map((column) => column.label))}`;
}

/** One record as a CSV row. */
export function recordRow(
  columns: readonly ResolvedExportColumn[],
  record: JsonRecord,
  booleans: readonly [string, string],
): string {
  return encodeCsvRow(
    columns.map((column) => formatCell(column, record, booleans)),
    columns.map((column) => column.formulaGuard),
  );
}
