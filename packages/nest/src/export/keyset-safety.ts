/**
 * Whether a sort key can drive the export's keyset batches (docs/protocol.md §20.5, review WP2.10
 * S1/S2). A keyset batch asks for the rows "after" the last one read, so it is only exact when the
 * cursor value is exact and the comparison is the one `ORDER BY` uses. Two things in the Prisma
 * schema can lie about the database:
 *
 * - **enums**: `ORDER BY` sorts by `pg_enum.enumsortorder`; the schema's order drifts from it when a
 *   value is added anywhere but at the end (`ADD VALUE` appends) or the values are reordered;
 * - **timestamps** with more than millisecond precision (`@db.Timestamptz` without a precision,
 *   `db pull`): Prisma reads them into a JS `Date`, so the cursor is truncated; and `real` floats,
 *   read as doubles.
 *
 * So the database is asked once per process and column (`information_schema`, `pg_enum`): enums use
 * Postgres' own order, and a key whose cursor cannot be exact (or that cannot be checked) makes the
 * export use OFFSET batches instead, which follow `ORDER BY` whatever the values.
 */
import { type FieldMeta, getFieldMeta, getModelMeta, type ModelMetadata } from '@fila-ts/core';

export type KeyCheck =
  | { readonly safe: true; readonly enumOrder?: readonly string[] }
  | { readonly safe: false; readonly reason: string };

interface ColumnRow {
  data_type: string;
  datetime_precision: number | null;
  udt_schema: string;
  udt_name: string;
}

interface RawClient {
  $queryRawUnsafe(query: string, ...values: unknown[]): Promise<unknown>;
}

const SAFE: KeyCheck = Object.freeze({ safe: true });

const COLUMN_QUERY = `SELECT data_type, datetime_precision, udt_schema, udt_name
  FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`;
const ENUM_QUERY = `SELECT e.enumlabel AS label FROM pg_enum e
  JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname = $1 AND t.typname = $2 ORDER BY e.enumsortorder`;

/** Postgres types whose values Prisma reads back exactly (the cursor equals the stored value). */
const EXACT_TIME_TYPES = new Set(['date']);
const TIME_TYPES = new Set([
  'timestamp without time zone',
  'timestamp with time zone',
  'time without time zone',
  'time with time zone',
]);

/** Checks sort keys against the database, once per model column (cached for the process). */
export class KeysetSafety {
  private readonly cache = new Map<string, Promise<KeyCheck>>();

  constructor(
    private readonly prisma: unknown,
    private readonly metadata: ModelMetadata,
  ) {}

  /** Whether `model.field` can be a keyset key, and the database's order of an enum. */
  check(model: string, field: string): Promise<KeyCheck> {
    const key = `${model}.${field}`;
    let pending = this.cache.get(key);
    if (!pending) {
      pending = this.resolve(model, field);
      this.cache.set(key, pending);
      // A failed lookup (database down) is not remembered: the next export asks again.
      pending.then(
        (result) => {
          if (!result.safe && result.reason.startsWith('the catalog')) this.cache.delete(key);
        },
        () => this.cache.delete(key),
      );
    }
    return pending;
  }

  private async resolve(model: string, field: string): Promise<KeyCheck> {
    const modelMeta = getModelMeta(this.metadata, model);
    const meta = modelMeta ? getFieldMeta(modelMeta, field) : undefined;
    if (!modelMeta || !meta)
      return { safe: false, reason: `${model}.${field} is not in the metadata` };
    if (!needsCatalog(meta)) return SAFE;
    const client = this.prisma as Partial<RawClient> | null;
    if (typeof client?.$queryRawUnsafe !== 'function') {
      return { safe: false, reason: 'the client cannot read the database catalog' };
    }
    const table = modelMeta.dbName ?? modelMeta.name;
    const column = meta.dbName ?? meta.name;
    let rows: ColumnRow[];
    try {
      rows = (await client.$queryRawUnsafe(COLUMN_QUERY, table, column)) as ColumnRow[];
    } catch {
      return { safe: false, reason: 'the catalog could not be read' };
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      return { safe: false, reason: `column "${table}"."${column}" was not found in the catalog` };
    }
    if (meta.kind === 'enum') return this.enumCheck(client as RawClient, meta, rows);
    for (const row of rows) {
      if (meta.type === 'Float') {
        if (row.data_type !== 'double precision') {
          return { safe: false, reason: `"${column}" is ${row.data_type}, read back inexactly` };
        }
      } else if (EXACT_TIME_TYPES.has(row.data_type)) {
        // A date is a whole day: exact.
      } else if (TIME_TYPES.has(row.data_type)) {
        if (row.datetime_precision === null || row.datetime_precision > 3) {
          return {
            safe: false,
            reason: `"${column}" has precision ${row.datetime_precision ?? 'unknown'} (a JS Date keeps 3)`,
          };
        }
      } else {
        return { safe: false, reason: `"${column}" is ${row.data_type}` };
      }
    }
    return SAFE;
  }

  private async enumCheck(
    client: RawClient,
    meta: FieldMeta,
    rows: ColumnRow[],
  ): Promise<KeyCheck> {
    const declared = Object.hasOwn(this.metadata.enums, meta.type)
      ? (this.metadata.enums[meta.type] ?? [])
      : [];
    let order: readonly string[] | undefined;
    for (const row of rows) {
      if (row.data_type !== 'USER-DEFINED') {
        return { safe: false, reason: `"${meta.name}" is ${row.data_type}, not an enum` };
      }
      let labels: string[];
      try {
        const found = (await client.$queryRawUnsafe(ENUM_QUERY, row.udt_schema, row.udt_name)) as {
          label: string;
        }[];
        labels = found.map((entry) => entry.label);
      } catch {
        return { safe: false, reason: 'the catalog could not be read' };
      }
      // Mapped values (`@map`) or a type of another schema: the labels are not Prisma's values.
      if (labels.length !== declared.length || !labels.every((label) => declared.includes(label))) {
        return { safe: false, reason: `the values of "${row.udt_name}" are not the schema's` };
      }
      if (order && order.join('\u0000') !== labels.join('\u0000')) {
        return { safe: false, reason: `"${row.udt_name}" has different orders in two schemas` };
      }
      order = labels;
    }
    return order ? { safe: true, enumOrder: Object.freeze(order) } : SAFE;
  }
}

/** Keys whose cursor or comparison the Prisma schema alone cannot vouch for. */
function needsCatalog(meta: FieldMeta): boolean {
  if (meta.kind === 'enum') return true;
  return meta.kind === 'scalar' && (meta.type === 'DateTime' || meta.type === 'Float');
}
