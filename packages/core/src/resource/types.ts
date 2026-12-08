/**
 * Resource definition v0: plain, typed objects (the fluent DSL comes in Fase 3). Names follow
 * Filament's concepts where they apply (record title, columns, filters, form fields, belongsTo),
 * credited in the README.
 */
import type { z } from 'zod';
import type { IdCodec, IdKind, RecordId } from '../protocol/ids.ts';
import type { SortOrder } from '../protocol/types.ts';
import type {
  ActionHelpers,
  ActionMap,
  BuiltinBulkAction,
  BuiltinHeaderAction,
  BuiltinRowAction,
  EmptyActions,
} from './actions.ts';
import type { InfolistDefinition, ResolvedInfolist } from './infolist.ts';
import type { RelationManagerMap } from './relation-managers.ts';
import type {
  Bivariant,
  ColumnSpan,
  Dynamic,
  FieldUpdateContext,
  FormContext,
  FormRootNode,
} from './schema.ts';

/** Any zod object schema (`z.object`, `z.strictObject`). */
export type ObjectSchema = z.ZodObject<z.core.$ZodShape, z.core.$ZodObjectConfig>;

/** Keys of an object type, as strings. */
export type KeysOf<T> = Extract<keyof T, string>;

/**
 * Keys whose value is a plain `string` (optionally nullable); enums and other literals excluded.
 * `string` for index-signature types (e.g. `AnyResource`'s record).
 */
export type StringKeysOf<T> = string extends keyof T
  ? string
  : {
      [K in keyof T]-?: string extends NonNullable<T[K]>
        ? NonNullable<T[K]> extends string
          ? K
          : never
        : never;
    }[keyof T] &
      string;

/** Record type of a resource-like value (`z.output` of its record schema). */
export type RecordOf<R> = R extends { readonly schema: infer S extends ObjectSchema }
  ? z.output<S>
  : never;

// ── relations ───────────────────────────────────────────────────────────────────────────────────

/**
 * A to-one relation through a foreign key on this resource (Prisma: the side with `fields:`). Create
 * it with `belongsTo()`, which checks the target's attributes. The target is a thunk so resources can
 * reference each other regardless of module evaluation order.
 */
export interface BelongsToRelation<
  T extends AnyResource = AnyResource,
  FK extends string = string,
> {
  readonly type: 'belongsTo';
  readonly resource: () => T;
  /** Scalar foreign key on this resource (`customerId`); also the name of its form field. */
  readonly foreignKey: FK;
  /** Target attribute used as the option label. Default: the target's `recordTitle`. */
  readonly titleAttribute?: string;
  /** Target attributes matched when searching options. Default: `[titleAttribute]`. */
  readonly searchable?: readonly string[];
}

export type RelationMap = Readonly<Record<string, BelongsToRelation>>;

/**
 * The target type of a `belongsTo` declared with its record schema (cyclic relations, see
 * `belongsTo`): only the schema is known, which is all that paths and `InferRecord` need.
 */
export type SchemaTarget<S extends ObjectSchema> = Resource<
  string,
  S,
  ObjectSchema,
  RelationMap,
  IdCodec,
  ObjectSchema
>;
export type EmptyRelations = Readonly<Record<never, never>>;

/** Target resource of a relation. */
export type RelationTarget<B> = B extends { readonly resource: () => infer T } ? T : never;

/** `customer.name`, `customer.email`, … for every relation. */
export type RelationPaths<Rel> = {
  [K in KeysOf<Rel>]: `${K}.${KeysOf<RecordOf<RelationTarget<Rel[K]>>>}`;
}[KeysOf<Rel>];

/** Relation paths to plain string attributes (searchable through the relation). */
export type RelationStringPaths<Rel> = {
  [K in KeysOf<Rel>]: `${K}.${StringKeysOf<RecordOf<RelationTarget<Rel[K]>>>}`;
}[KeysOf<Rel>];

/** Every path a table may reference: record fields and `relation.field`. */
export type PathsOf<S extends ObjectSchema, Rel> = KeysOf<z.output<S>> | RelationPaths<Rel>;
/** Paths that may be searched (plain strings). */
export type SearchPathsOf<S extends ObjectSchema, Rel> =
  | StringKeysOf<z.output<S>>
  | RelationStringPaths<Rel>;

// ── table ───────────────────────────────────────────────────────────────────────────────────────

/** Semantic badge colors (mapped to the host's shadcn tokens by the UI). */
export type BadgeColor = 'gray' | 'primary' | 'info' | 'success' | 'warning' | 'danger';

interface ColumnBase<P extends string> {
  /** Record field or `relation.field`. */
  readonly field: P;
  /** Header. Default: `fieldLabel(field)` (`createdAt` → "Created at"). */
  readonly label?: string;
  /** Lets the user sort by this column (adds it to the whitelist). */
  readonly sortable?: boolean;
  readonly alignment?: 'start' | 'center' | 'end';
  /** Shown instead of an empty value (`null`, `''`). */
  readonly placeholder?: string;
}

export interface TextColumn<P extends string = string> extends ColumnBase<P> {
  readonly type: 'text';
  /** Truncate after this many characters. */
  readonly limit?: number;
}

export interface BadgeColumn<P extends string = string> extends ColumnBase<P> {
  readonly type: 'badge';
  /** Color per value (for enums, keys must be enum values). Default: `gray`. */
  readonly colors?: Readonly<Record<string, BadgeColor>>;
  /** Label per value. Default: `fieldLabel(value)`. */
  readonly labels?: Readonly<Record<string, string>>;
}

export interface BooleanColumn<P extends string = string> extends ColumnBase<P> {
  readonly type: 'boolean';
}

/** `date` shows the calendar date, `datetime` the date and time (in the viewer's time zone). */
export interface DateColumn<P extends string = string> extends ColumnBase<P> {
  readonly type: 'date' | 'datetime';
}

export interface NumberColumn<P extends string = string> extends ColumnBase<P> {
  readonly type: 'number';
  /** Fixed number of fraction digits. Default: as many as the value has. */
  readonly decimals?: number;
}

export interface MoneyColumn<P extends string = string> extends ColumnBase<P> {
  readonly type: 'money';
  /** ISO 4217 code, e.g. `USD`. */
  readonly currency: string;
}

export type Column<P extends string = string> =
  | TextColumn<P>
  | BadgeColumn<P>
  | BooleanColumn<P>
  | DateColumn<P>
  | NumberColumn<P>
  | MoneyColumn<P>;

export type ColumnType = Column['type'];

export interface SelectOption {
  readonly value: string | number | boolean;
  readonly label: string;
}

interface FilterBase<P extends string> {
  readonly field: P;
  /** Unique key of the filter in the table. Default: `field`. */
  readonly name?: string;
  readonly label?: string;
}

/**
 * Pick one value (`eq`) or several (`multiple` → `in`). Options: explicit `options`, the enum values
 * of the field, or a `relation` (options from `options/:relation`; `field` must be its foreign key).
 */
export interface SelectFilter<P extends string = string, R extends string = string>
  extends FilterBase<P> {
  readonly type: 'select';
  readonly options?: readonly SelectOption[];
  readonly relation?: R;
  readonly multiple?: boolean;
}

/**
 * Three states: all / true / false. On a boolean field → `eq true|false`. With `nullable: true`, on a
 * nullable field of any type: true → `nnull` (has a value), false → `null`.
 */
export interface TernaryFilter<P extends string = string> extends FilterBase<P> {
  readonly type: 'ternary';
  readonly nullable?: boolean;
  readonly trueLabel?: string;
  readonly falseLabel?: string;
  /** Label of the "all" state. */
  readonly placeholder?: string;
}

/** From/until on a `date`/`datetime` field → `between [from, to]` (whole UTC days). */
export interface DateRangeFilter<P extends string = string> extends FilterBase<P> {
  readonly type: 'dateRange';
}

/** Free text on a string field. Default operator: `contains`. */
export interface TextFilter<P extends string = string> extends FilterBase<P> {
  readonly type: 'text';
  readonly operator?: 'contains' | 'startswith' | 'endswith' | 'eq';
}

export type TableFilter<P extends string = string, R extends string = string> =
  | SelectFilter<P, R>
  | TernaryFilter<P>
  | DateRangeFilter<P>
  | TextFilter<P>;

export type TableFilterType = TableFilter['type'];

export interface SortDefinition<P extends string = string> {
  readonly field: P;
  readonly order: SortOrder;
}

export interface TableDefinition<
  P extends string = string,
  SP extends string = string,
  R extends string = string,
> {
  readonly columns: readonly Column<P>[];
  readonly filters?: readonly TableFilter<P, R>[];
  /** Fields matched by the table's search box (OR across fields, see `splitSearchTerms`). */
  readonly search?: readonly SP[];
  /** Split the search into words that must each match some field. Default `true` (as Filament). */
  readonly splitSearchTerms?: boolean;
  /** Order when the request has no `sort`. The server always appends `id` as a tie-breaker. */
  readonly defaultSort?: readonly SortDefinition<P>[];
  /** Default `DEFAULT_PER_PAGE_OPTIONS`; each at most the page cap (`maxPerPage`). */
  readonly perPageOptions?: readonly number[];
  /**
   * Largest `perPage` of this resource (docs/protocol.md §20.10), 1…`HARD_MAX_PER_PAGE`. Wins over
   * the module/panel `maxPerPage`. Default: theirs, else `MAX_PER_PAGE`. Bulk requests accept as
   * many ids (a selection is one page at most).
   */
  readonly maxPerPage?: number;
  /** Must be one of `perPageOptions`. Default: `DEFAULT_PER_PAGE` if listed, else the first option. */
  readonly defaultPerPage?: number;
  /**
   * Built-in actions in the list page header. Default `['create']`. Custom header actions are
   * declared in `actions` (`kind: 'header'`) and follow these.
   */
  readonly headerActions?: readonly BuiltinHeaderAction[];
  /**
   * Built-in row actions, in order. Default `['edit', 'delete']`, plus `restore` and `forceDelete`
   * with soft deletes (shown on trashed rows only). Custom row actions follow.
   */
  readonly actions?: readonly BuiltinRowAction[];
  /** Built-in bulk actions. Default `['delete']` (+ `restore`, `forceDelete` with soft deletes). */
  readonly bulkActions?: readonly BuiltinBulkAction[];
  /**
   * Paths offered by the query builder (WP2.8, tablecn-style filter list): each one becomes
   * filterable with every operator of its type, like a declared filter (docs/protocol.md §3).
   */
  readonly queryBuilder?: readonly P[];
}

/** A table with every default applied (what `Resource.table` holds). */
export interface ResolvedTable<
  P extends string = string,
  SP extends string = string,
  R extends string = string,
> {
  readonly columns: readonly Column<P>[];
  readonly filters: readonly TableFilter<P, R>[];
  readonly search: readonly SP[];
  readonly splitSearchTerms: boolean;
  readonly defaultSort: readonly SortDefinition<P>[];
  readonly perPageOptions: readonly number[];
  readonly defaultPerPage: number;
  /** `undefined`: the module/panel page cap applies (docs/protocol.md §20.10). */
  readonly maxPerPage?: number;
  readonly headerActions: readonly BuiltinHeaderAction[];
  readonly actions: readonly BuiltinRowAction[];
  readonly bulkActions: readonly BuiltinBulkAction[];
  readonly queryBuilder: readonly P[];
}

// ── form ────────────────────────────────────────────────────────────────────────────────────────

/** Any record or values object (the default type of closures when nothing more is known). */
export type AnyValues = Readonly<Record<string, unknown>>;

/** Input type of the field `N` of the values `V` (`unknown` for a name that is not a key). */
export type FieldValue<N extends string, V> = N extends keyof V ? V[N] : unknown;

/**
 * Common props of a form field. `V` are the form values (`z.input` of the input schema, or of an
 * action's form) and `Rec` the record type, so closures are typed (`get('status')`, `record?.id`).
 *
 * Server enforcement (docs/protocol.md §14.2, since WP2.4: `applyFormRules` on every `POST` and
 * `PATCH`, after the policy and before `input`/`update`):
 * - `visible`, `disabled` (and a field policy, `ResourcePolicy.fields`) decide whether the field is
 *   **writable**: a hidden or disabled field is dropped from the body before validation, so it is
 *   never written (update keeps the stored value, create gets the schema default);
 * - `required` adds a `Required` error when the value is empty (the input schema stays the
 *   authority for types: `required: false` never relaxes it);
 * - `options` (select) rejects a value that is not one of the options.
 * `default`, `afterStateUpdated`, `label`, `placeholder`, `helperText` and `columnSpan` are UI only.
 */
interface FieldBase<N extends string, V, Rec> {
  /** Key of the resource's input schema (or of the action's form schema). */
  readonly name: N;
  readonly label?: string;
  readonly placeholder?: string;
  /** Hint under the field. */
  readonly helperText?: string;
  /** Show the field. Hidden → not validated and not written (§14.2, enforced). Default `true`. */
  readonly visible?: Dynamic<boolean, FormContext<V, Rec>>;
  /**
   * Read-only control. A disabled field is not written, whatever the body says (docs/protocol.md
   * §14.2, enforced since WP2.4): the server drops its key (update keeps the stored value, create
   * gets the input schema's default). Default `false`.
   */
  readonly disabled?: Dynamic<boolean, FormContext<V, Rec>>;
  /** Empty value → 422 `Required` (§14.2, enforced), on top of the input schema. */
  readonly required?: Dynamic<boolean, FormContext<V, Rec>>;
  /**
   * Initial value on **create** (UI only: the server default is the input schema's `.default()`).
   * Overrides the schema default in the form.
   */
  readonly default?: Dynamic<FieldValue<N, V> | null, FormContext<V, Rec>>;
  /** Runs when the user changes the field (UI only, never on the server); may `set` other fields. */
  readonly afterStateUpdated?: Bivariant<FieldUpdateContext<V, Rec, FieldValue<N, V>>, void>;
  /** Columns the field spans in its grid. */
  readonly columnSpan?: ColumnSpan;
}

export interface TextField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'text';
  readonly autoComplete?: string;
}

export interface EmailField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'email';
  readonly autoComplete?: string;
}

export interface TextareaField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'textarea';
  readonly rows?: number;
}

export interface NumberField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'number';
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

/**
 * Options: explicit `options` (static or computed from other fields), or the enum values of the
 * input field. Explicit options are **enforced**: the server rejects any other value (422, §14.2).
 */
export interface SelectField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'select';
  readonly options?: Dynamic<readonly SelectOption[], FormContext<V, Rec>>;
}

export interface ToggleField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'toggle';
}

export interface DateField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'date' | 'datetime';
}

/** Choose the related record; `name` must be the relation's foreign key. */
export interface BelongsToField<
  N extends string = string,
  R extends string = string,
  V = AnyValues,
  Rec = AnyValues,
> extends FieldBase<N, V, Rec> {
  readonly type: 'belongsTo';
  readonly relation: R;
  /** Search options on the server as the user types (otherwise the first `MAX_OPTIONS` are listed). */
  readonly searchable?: boolean;
}

/**
 * File upload field (WP2.7): uploads via `POST /:resource/uploads/:field` and stores the returned
 * opaque storage key (`string`, or `string[]` when `multiple: true`).
 */
export interface FileField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'file';
  /** Accepted MIME types (e.g. `['image/png', 'image/jpeg']` or `['image/*']`). */
  readonly accept: readonly string[];
  /** Maximum file size in bytes (positive integer). */
  readonly maxSize: number;
  /** Allow multiple stored keys (`string[]`). Default `false` (single `string`). */
  readonly multiple?: boolean;
}

/**
 * Masked password input (WP2.9, docs/protocol.md §19.2) with a show/hide toggle. Never prefilled and
 * never sent empty: on edit an empty value means "unchanged". Its input key is usually `virtual`.
 */
export interface PasswordField<N extends string = string, V = AnyValues, Rec = AnyValues>
  extends FieldBase<N, V, Rec> {
  readonly type: 'password';
  /** Default `'new-password'` (create / set password); `'current-password'` to ask for the current one. */
  readonly autoComplete?: 'new-password' | 'current-password';
  /**
   * A second input that must match. `true` / `{ label }`: checked in the browser only (its value,
   * under `<name>Confirmation`, is never sent). `{ name }` naming a key of the schema: sent and
   * checked by the server too, then dropped before hooks, handlers and the database.
   */
  readonly confirm?: boolean | { readonly name?: string; readonly label?: string };
  /** Show the show/hide toggle. Default `true`. */
  readonly revealable?: boolean;
}

/** The field types of one field name (each closure typed for that name). */
type FieldsNamed<N extends string, R extends string, V, Rec> =
  | TextField<N, V, Rec>
  | EmailField<N, V, Rec>
  | TextareaField<N, V, Rec>
  | NumberField<N, V, Rec>
  | SelectField<N, V, Rec>
  | ToggleField<N, V, Rec>
  | DateField<N, V, Rec>
  | BelongsToField<N, R, V, Rec>
  | FileField<N, V, Rec>
  | PasswordField<N, V, Rec>;

/**
 * A form field. Distributes over the names, so `default` and `afterStateUpdated` are typed for the
 * field they belong to (`default: 'pending'` is checked against `status`).
 */
export type FormField<
  N extends string = string,
  R extends string = string,
  V = AnyValues,
  Rec = AnyValues,
> = { [K in N]: FieldsNamed<K, R, V, Rec> }[N];

export type FormFieldType = FormField['type'];

/** A node of a form schema: a field, a layout node, or (at the root) a wizard. */
export type FormNode<
  N extends string = string,
  R extends string = string,
  V = AnyValues,
  Rec = AnyValues,
> = FormRootNode<FormField<N, R, V, Rec>, FormContext<V, Rec>>;

/**
 * The form of a resource. Either a flat list of `fields` (v0, still valid) or a `schema` with layout
 * nodes (sections, grids, tabs, fieldsets, one root wizard; WP2.0). Never both.
 */
export type FormDefinition<
  N extends string = string,
  R extends string = string,
  V = AnyValues,
  Rec = AnyValues,
> =
  | { readonly fields: readonly FormField<N, R, V, Rec>[]; readonly schema?: undefined }
  | { readonly schema: readonly FormNode<N, R, V, Rec>[]; readonly fields?: undefined };

/**
 * A form with every default applied (`Resource.form`): `fields` is always the flat list of every
 * field in document order (what Fase 1 code reads), `schema` the layout (the fields themselves when
 * the definition had no layout).
 */
export interface ResolvedForm<
  N extends string = string,
  R extends string = string,
  V = AnyValues,
  Rec = AnyValues,
> {
  readonly fields: readonly FormField<N, R, V, Rec>[];
  readonly schema: readonly FormNode<N, R, V, Rec>[];
}

// ── resource ────────────────────────────────────────────────────────────────────────────────────

export interface NavigationDefinition {
  readonly group?: string;
  readonly sort?: number;
  /** Icon key, resolved by the UI's icon registry (core has no React). */
  readonly icon?: string;
  readonly hidden?: boolean;
}

type StripDefault<T> =
  T extends z.ZodDefault<infer Inner> ? Inner : T extends z.ZodPrefault<infer Inner> ? Inner : T;

type ConfigOf<S> = S extends z.ZodObject<z.core.$ZodShape, infer C> ? C : z.core.$strip;

/**
 * PATCH schema derived from an input schema: every key optional, defaults removed (an absent key
 * means "unchanged", never "reset to the default"), same unknown-key policy.
 */
export type DerivedUpdateSchema<I extends ObjectSchema> = z.ZodObject<
  { -readonly [K in Exclude<keyof I['shape'], 'id'>]: z.ZodOptional<StripDefault<I['shape'][K]>> },
  ConfigOf<I>
>;

/**
 * Global search (Filament's globally searchable attributes, docs/protocol.md §17). `true` searches
 * `table.search` (or the `recordTitle` when the table has no search) and shows the `recordTitle`.
 */
export interface GlobalSearchDefinition<SP extends string = string, P extends string = string> {
  /** String paths matched by the search (AND of terms, OR of fields, like the table, §6). */
  readonly fields?: readonly SP[];
  /** Paths shown under each result's title (`customer.name`). */
  readonly details?: readonly P[];
  /** Results per resource. Default `DEFAULT_GLOBAL_SEARCH_LIMIT`, at most `MAX_GLOBAL_SEARCH_LIMIT`. */
  readonly limit?: number;
}

/** `globalSearch` with every default applied. */
export interface ResolvedGlobalSearch<SP extends string = string, P extends string = string> {
  readonly fields: readonly SP[];
  readonly details: readonly P[];
  readonly limit: number;
}

/**
 * Soft deletes (docs/protocol.md §18): `field` is a nullable date-time key of the record schema
 * (default `deletedAt`); a record is *trashed* when it is not `null`.
 */
export interface SoftDeletesDefinition<K extends string = string> {
  readonly field: K;
}

export interface ResolvedSoftDeletes {
  readonly field: string;
}

/** Record type of a definition (record schema + embedded relations), as closures see it. */
export type RecordType<S extends ObjectSchema, Rel> = Simplify<z.output<S> & RelatedRecords<Rel>>;

export interface ResourceDefinition<
  S extends ObjectSchema,
  I extends ObjectSchema,
  Rel extends RelationMap,
  Id extends IdCodec,
  U extends ObjectSchema,
  Act,
  V extends string = never,
> {
  /** Prisma model name (`Customer`). */
  readonly model: string;
  /** Singular label. Default: the model name as words (`OrderItem` → "Order item"). */
  readonly label?: string;
  /** Plural label. Default: the resource name as words (`order-items` → "Order items"). */
  readonly pluralLabel?: string;
  /** Attribute that names a record (breadcrumbs, delete dialogs, relation options). */
  readonly recordTitle?: NoInfer<StringKeysOf<z.output<S>>>;
  /** Primary key codec (the key is always the `id` field in v0). Default `intId()`. */
  readonly id?: Id;
  /**
   * The record as the API returns it (JSON): every key is a selected column, so nothing else is ever
   * exposed. Dates are ISO strings (`z.iso.datetime()`), decimals strings (`decimalString()`).
   * Relations are not listed here: they come from `relations`.
   */
  readonly schema: S;
  /**
   * Create payload: validated by the form (client) and by the server. Unknown keys are dropped
   * (`z.object`) or rejected (`z.strictObject`), never passed through.
   */
  readonly input: I;
  /** Update (PATCH) payload. Default: `deriveUpdateSchema(input)`. */
  readonly update?: U;
  /**
   * Keys of `input`/`update` that are **not columns** (WP2.9, docs/protocol.md §19.1): validated
   * like any input, handed to the write hooks as `context.virtual`, never written to the database
   * and never returned. Default: none.
   */
  readonly virtual?: readonly V[];
  readonly relations?: Rel;
  readonly table: TableDefinition<
    NoInfer<PathsOf<S, Rel>>,
    NoInfer<SearchPathsOf<S, Rel>>,
    NoInfer<KeysOf<Rel>>
  >;
  /** Create/edit form: flat `fields` (v0) or a `schema` with layouts. */
  readonly form?: FormDefinition<
    NoInfer<KeysOf<z.input<I>>>,
    NoInfer<KeysOf<Rel>>,
    NoInfer<z.input<I>>,
    NoInfer<RecordType<S, Rel>>
  >;
  /** View page. Default: one entry per table column, in order. */
  readonly infolist?: InfolistDefinition<NoInfer<PathsOf<S, Rel>>, NoInfer<RecordType<S, Rel>>>;
  /**
   * Custom actions (docs/protocol.md §13), declared through the `action` helper so their closures
   * see the record type: `actions: ({ action }) => ({ markPaid: action({ kind: 'row', … }) })`.
   * Called once by `defineResource`. Their handlers and policies live on the server.
   */
  readonly actions?: (helpers: ActionHelpers<NoInfer<RecordType<S, Rel>>>) => Act;
  /** Tables of related records on the view/edit pages (`hasMany`, docs/protocol.md §16). */
  readonly relationManagers?: RelationManagerMap;
  /** Take part in the global search (docs/protocol.md §17). Default: no. */
  readonly globalSearch?:
    | boolean
    | GlobalSearchDefinition<NoInfer<SearchPathsOf<S, Rel>>, NoInfer<PathsOf<S, Rel>>>;
  /** `true` (field `deletedAt`) or `{ field }` (docs/protocol.md §18). Default: hard deletes. */
  readonly softDeletes?: boolean | SoftDeletesDefinition<NoInfer<KeysOf<z.output<S>>>>;
  readonly navigation?: NavigationDefinition;
}

/** A resource with every default applied. Created by `defineResource`; immutable. */
export interface Resource<
  Name extends string = string,
  S extends ObjectSchema = ObjectSchema,
  I extends ObjectSchema = ObjectSchema,
  Rel extends RelationMap = RelationMap,
  Id extends IdCodec = IdCodec,
  U extends ObjectSchema = ObjectSchema,
  Act extends ActionMap = ActionMap,
  V extends string = string,
> {
  readonly name: Name;
  readonly model: string;
  readonly label: string;
  readonly pluralLabel: string;
  readonly recordTitle: StringKeysOf<z.output<S>> | undefined;
  readonly id: Id;
  readonly schema: S;
  readonly input: I;
  readonly update: U;
  /** Non-column input keys (docs/protocol.md §19.1); empty when the resource declares none. */
  readonly virtual: readonly V[];
  readonly relations: Rel;
  readonly table: ResolvedTable<PathsOf<S, Rel>, SearchPathsOf<S, Rel>, KeysOf<Rel>>;
  /**
   * Closures keep their precise types in the definition (where they are written); here they take
   * `AnyValues`, so every resource stays assignable to `AnyResource` (a closure over `get('status')`
   * would make the values type invariant). Consumers evaluate them generically anyway.
   */
  readonly form: ResolvedForm<KeysOf<z.input<I>>, KeysOf<Rel>>;
  readonly infolist: ResolvedInfolist<PathsOf<S, Rel>>;
  /** Custom actions by name (built-ins are not listed here; see `resolveActions`). */
  readonly actions: Act;
  readonly relationManagers: RelationManagerMap;
  readonly globalSearch: ResolvedGlobalSearch<SearchPathsOf<S, Rel>, PathsOf<S, Rel>> | undefined;
  readonly softDeletes: ResolvedSoftDeletes | undefined;
  readonly navigation: NavigationDefinition;
}

export type AnyResource = Resource<
  string,
  ObjectSchema,
  ObjectSchema,
  RelationMap,
  IdCodec,
  ObjectSchema,
  ActionMap
>;

/** `Act` as inferred by `defineResource`: no `actions` → no custom actions. */
export type NormalizeActions<Act> = string extends keyof Act ? EmptyActions : Act;

// ── inference helpers ───────────────────────────────────────────────────────────────────────────

/**
 * Related records as embedded in a record (`{ customer: { id, name } }`); only selected fields.
 * Nothing for an unknown relation map (`AnyResource`), so its record stays `Record<string, unknown>`.
 */
export type RelatedRecords<Rel> = string extends keyof Rel
  ? Record<never, never>
  : { [K in keyof Rel]?: Partial<RecordOf<RelationTarget<Rel[K]>>> | null };

/** Flattens an intersection into one object type (for readable hovers and exact type tests). */
export type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** A record as the API returns it: the record schema plus embedded `belongsTo` relations. */
export type InferRecord<R extends AnyResource> = RecordType<R['schema'], R['relations']>;
/** Form values (input of the create schema). */
export type InferInput<R extends AnyResource> = z.input<R['input']>;
/** Validated create payload (what the server writes). */
export type InferCreateData<R extends AnyResource> = z.output<R['input']>;
/** Validated update payload. */
export type InferUpdateData<R extends AnyResource> = z.output<R['update']>;
/** Names of the virtual (non-column) input keys of a resource (docs/protocol.md §19.1). */
export type InferVirtualKeys<R extends AnyResource> = R['virtual'][number];
/**
 * The virtual keys as absent (`never`) props: intersected with a payload type, they hide the keys
 * the server moves to `context.virtual`. A plain mapped type over `R['virtual']` (no `Omit`/key
 * filtering), so hooks of a concrete resource stay assignable to `AnyResourceServer`.
 */
type AbsentVirtual<R extends AnyResource> = { readonly [K in InferVirtualKeys<R>]?: never };
/** Validated create payload without the virtual keys: what `beforeCreate` receives. */
export type InferCreateColumns<R extends AnyResource> = InferCreateData<R> & AbsentVirtual<R>;
/** Validated update payload without the virtual keys: what `beforeUpdate` receives. */
export type InferUpdateColumns<R extends AnyResource> = InferUpdateData<R> & AbsentVirtual<R>;
/** The virtual keys of a validated create payload (`context.virtual` of create hooks). */
export type InferVirtualCreateData<R extends AnyResource> = {
  readonly [K in InferVirtualKeys<R>]?: z.output<R['input']['shape'][K]>;
};
/** The virtual keys present in a validated update payload (absent = unchanged). */
export type InferVirtualUpdateData<R extends AnyResource> = {
  readonly [K in InferVirtualKeys<R>]?: z.output<R['update']['shape'][K]>;
};
/** Primary key type (`number` for `intId()`, `string` for `uuidId()`/`stringId()`). */
export type InferId<R extends AnyResource> =
  R['id'] extends IdCodec<IdKind, infer T> ? T : RecordId;
/** Paths a table of this resource may reference. */
export type ResourcePath<R extends AnyResource> = PathsOf<R['schema'], R['relations']>;
/** Names of the custom actions of a resource. */
export type ActionName<R extends AnyResource> = KeysOf<R['actions']>;
