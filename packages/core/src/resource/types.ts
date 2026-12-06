/**
 * Resource definition v0: plain, typed objects (the fluent DSL comes in Fase 3). Names follow
 * Filament's concepts where they apply (record title, columns, filters, form fields, belongsTo),
 * credited in the README.
 */
import type { z } from 'zod';
import type { IdCodec, IdKind, RecordId } from '../protocol/ids.ts';
import type { SortOrder } from '../protocol/types.ts';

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
  /** Default `DEFAULT_PER_PAGE_OPTIONS`; each at most `MAX_PER_PAGE`. */
  readonly perPageOptions?: readonly number[];
  /** Must be one of `perPageOptions`. Default: `DEFAULT_PER_PAGE` if listed, else the first option. */
  readonly defaultPerPage?: number;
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
}

// ── form ────────────────────────────────────────────────────────────────────────────────────────

interface FieldBase<N extends string> {
  /** Key of the resource's input schema. */
  readonly name: N;
  readonly label?: string;
  readonly placeholder?: string;
  /** Hint under the field. */
  readonly helperText?: string;
  /**
   * **Visual only**: the control is disabled in the browser, nothing more. The server still accepts
   * the key in `POST`/`PATCH` while `input`/`update` contain it, so a disabled field is not
   * read-only or immutable. To block writes, leave the key out of `input` (and `update`), or reject
   * it in `beforeCreate`/`beforeUpdate`. `defineResource` warns in development when a `disabled`
   * field is still writable.
   */
  readonly disabled?: boolean;
}

export interface TextField<N extends string = string> extends FieldBase<N> {
  readonly type: 'text';
  readonly autoComplete?: string;
}

export interface EmailField<N extends string = string> extends FieldBase<N> {
  readonly type: 'email';
  readonly autoComplete?: string;
}

export interface TextareaField<N extends string = string> extends FieldBase<N> {
  readonly type: 'textarea';
  readonly rows?: number;
}

export interface NumberField<N extends string = string> extends FieldBase<N> {
  readonly type: 'number';
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

/** Options: explicit `options`, or the enum values of the input field. */
export interface SelectField<N extends string = string> extends FieldBase<N> {
  readonly type: 'select';
  readonly options?: readonly SelectOption[];
}

export interface ToggleField<N extends string = string> extends FieldBase<N> {
  readonly type: 'toggle';
}

export interface DateField<N extends string = string> extends FieldBase<N> {
  readonly type: 'date' | 'datetime';
}

/** Choose the related record; `name` must be the relation's foreign key. */
export interface BelongsToField<N extends string = string, R extends string = string>
  extends FieldBase<N> {
  readonly type: 'belongsTo';
  readonly relation: R;
  /** Search options on the server as the user types (otherwise the first `MAX_OPTIONS` are listed). */
  readonly searchable?: boolean;
}

export type FormField<N extends string = string, R extends string = string> =
  | TextField<N>
  | EmailField<N>
  | TextareaField<N>
  | NumberField<N>
  | SelectField<N>
  | ToggleField<N>
  | DateField<N>
  | BelongsToField<N, R>;

export type FormFieldType = FormField['type'];

export interface FormDefinition<N extends string = string, R extends string = string> {
  readonly fields: readonly FormField<N, R>[];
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

export interface ResourceDefinition<
  S extends ObjectSchema,
  I extends ObjectSchema,
  Rel extends RelationMap,
  Id extends IdCodec,
  U extends ObjectSchema,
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
  readonly relations?: Rel;
  readonly table: TableDefinition<
    NoInfer<PathsOf<S, Rel>>,
    NoInfer<SearchPathsOf<S, Rel>>,
    NoInfer<KeysOf<Rel>>
  >;
  readonly form?: FormDefinition<NoInfer<KeysOf<z.input<I>>>, NoInfer<KeysOf<Rel>>>;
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
  readonly relations: Rel;
  readonly table: ResolvedTable<PathsOf<S, Rel>, SearchPathsOf<S, Rel>, KeysOf<Rel>>;
  readonly form: FormDefinition<KeysOf<z.input<I>>, KeysOf<Rel>>;
  readonly navigation: NavigationDefinition;
}

export type AnyResource = Resource<
  string,
  ObjectSchema,
  ObjectSchema,
  RelationMap,
  IdCodec,
  ObjectSchema
>;

// ── inference helpers ───────────────────────────────────────────────────────────────────────────

/** Related records as embedded in a record (`{ customer: { id, name } }`); only selected fields. */
export type RelatedRecords<Rel> = {
  [K in keyof Rel]?: Partial<RecordOf<RelationTarget<Rel[K]>>> | null;
};

/** Flattens an intersection into one object type (for readable hovers and exact type tests). */
type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** A record as the API returns it: the record schema plus embedded `belongsTo` relations. */
export type InferRecord<R extends AnyResource> = Simplify<
  z.output<R['schema']> & RelatedRecords<R['relations']>
>;
/** Form values (input of the create schema). */
export type InferInput<R extends AnyResource> = z.input<R['input']>;
/** Validated create payload (what the server writes). */
export type InferCreateData<R extends AnyResource> = z.output<R['input']>;
/** Validated update payload. */
export type InferUpdateData<R extends AnyResource> = z.output<R['update']>;
/** Primary key type (`number` for `intId()`, `string` for `uuidId()`/`stringId()`). */
export type InferId<R extends AnyResource> =
  R['id'] extends IdCodec<IdKind, infer T> ? T : RecordId;
/** Paths a table of this resource may reference. */
export type ResourcePath<R extends AnyResource> = PathsOf<R['schema'], R['relations']>;
