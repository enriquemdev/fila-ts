/**
 * Infolists (WP2.0): the read-only view page of a record (Filament's infolists). Entries reuse the
 * table's column types and renderers (`text`, `badge`, `boolean`, `date`, `datetime`, `number`,
 * `money`), so one value formatter serves both; layouts are the schema nodes of forms but the wizard.
 *
 * Everything here is **presentation only**: the record (`GET /:resource/:id`) is already in the
 * browser, so a hidden entry hides nothing from the user. What the API exposes is decided by the
 * record `schema` (select) and the policies, never by the infolist.
 */
import {
  type Bivariant,
  type ColumnSpan,
  checkSchemaLayout,
  type Dynamic,
  type FormRootNode,
  flattenSchema,
  type InfolistContext,
  type SchemaNode,
} from './schema.ts';
import type { AnyValues, Column } from './types.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Props an entry adds to its column type. */
export interface InfolistEntryProps<Rec> {
  /** Hint under the value. */
  readonly helperText?: string;
  /** Hide the label (the value spans the whole entry). */
  readonly hiddenLabel?: boolean;
  /** Show a button that copies the value. */
  readonly copyable?: boolean;
  /**
   * Relation paths only (`customer.name`): link the value to the related record's view page when
   * the user may view it (`$abilities` of the embedded record are not sent, so the link may 403).
   */
  readonly link?: boolean;
  /** Presentation only (see the module comment). Default `true`. */
  readonly visible?: Dynamic<boolean, InfolistContext<Rec>>;
  /** Override the formatted value (presentation only; plain text, never HTML). */
  readonly formatState?: Bivariant<InfolistContext<Rec> & { readonly state: unknown }, string>;
  readonly columnSpan?: ColumnSpan;
}

/**
 * One value of the record: a column definition without the table-only props (`sortable`,
 * `alignment`), plus the entry props. `field` is a record key or a `relation.field` path.
 */
export type InfolistEntry<P extends string = string, Rec = AnyValues> = DistributiveOmit<
  Column<P>,
  'sortable' | 'alignment'
> &
  InfolistEntryProps<Rec>;

export type InfolistEntryType = InfolistEntry['type'];

/** A node of an infolist: an entry or a layout node (section, grid, fieldset, tabs; no wizard). */
export type InfolistNode<P extends string = string, Rec = AnyValues> = SchemaNode<
  InfolistEntry<P, Rec>,
  InfolistContext<Rec>
>;

/** The view page of a resource. Default: one entry per table column, in order. */
export interface InfolistDefinition<P extends string = string, Rec = AnyValues> {
  readonly schema: readonly InfolistNode<P, Rec>[];
}

/** `infolist` with defaults applied: the layout and the flat entries in document order. */
export interface ResolvedInfolist<P extends string = string, Rec = AnyValues> {
  readonly schema: readonly InfolistNode<P, Rec>[];
  readonly entries: readonly InfolistEntry<P, Rec>[];
}

/** The entries of an infolist derived from table columns (the default view page). */
export function entriesFromColumns<P extends string>(
  columns: readonly Column<P>[],
): InfolistEntry<P>[] {
  return columns.map((column) => {
    const { sortable: _sortable, alignment: _alignment, ...entry } = column;
    return Object.freeze(entry) as InfolistEntry<P>;
  });
}

/** Resolves an infolist definition (or the default from the table columns). */
export function resolveInfolist<P extends string, Rec>(
  definition: InfolistDefinition<P, Rec> | undefined,
  columns: readonly Column<P>[],
): ResolvedInfolist<P, Rec> {
  if (definition === undefined) {
    const entries = Object.freeze(entriesFromColumns(columns)) as readonly InfolistEntry<P, Rec>[];
    return Object.freeze({ schema: entries, entries });
  }
  const schema = Object.freeze([...definition.schema]);
  const entries = Object.freeze(
    flattenSchema(schema as readonly FormRootNode<InfolistEntry<P, Rec>, InfolistContext<Rec>>[]),
  );
  return Object.freeze({ schema, entries });
}

const ENTRY_TYPES: ReadonlySet<string> = new Set([
  'text',
  'badge',
  'boolean',
  'date',
  'datetime',
  'number',
  'money',
]);

/**
 * Structural problems of an infolist: layout rules (no wizard), entry types, paths (checked with
 * `isPath`, the same rule as table columns) and `link` on a non-relation path.
 */
export function checkInfolist(
  definition: InfolistDefinition | undefined,
  isPath: (path: string) => boolean,
): string[] {
  if (definition === undefined) return [];
  if (typeof definition !== 'object' || definition === null || !Array.isArray(definition.schema)) {
    return ['infolist: must be { schema: [...] }'];
  }
  const issues = checkSchemaLayout(
    'infolist.schema',
    definition.schema as readonly FormRootNode<InfolistEntry, InfolistContext<AnyValues>>[],
    { allowWizard: false },
  );
  const entries = flattenSchema(
    definition.schema as readonly FormRootNode<InfolistEntry, InfolistContext<AnyValues>>[],
  );
  entries.forEach((entry, index) => {
    const where = `infolist entry ${index} (${JSON.stringify(entry.field)})`;
    if (!ENTRY_TYPES.has(entry.type)) issues.push(`${where}: unknown entry type "${entry.type}"`);
    if (typeof entry.field !== 'string' || !isPath(entry.field)) {
      issues.push(`${where}: not a schema key or a relation path`);
    } else if (entry.link === true && !entry.field.includes('.')) {
      issues.push(`${where}: link only applies to relation paths`);
    }
    if (entry.type === 'money' && typeof entry.currency !== 'string') {
      issues.push(`${where}: a money entry needs a currency`);
    }
  });
  return issues;
}
