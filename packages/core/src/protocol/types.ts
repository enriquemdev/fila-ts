import type { RecordId } from './ids.ts';
import type {
  ComparisonOperator,
  FilterOperator,
  ListOperator,
  LogicalOperator,
  NullOperator,
  TextOperator,
} from './operators.ts';

export type SortOrder = 'asc' | 'desc';

/** One sort key. Travels as `sort=field` (asc) or `sort=-field` (desc). */
export interface Sort {
  readonly field: string;
  readonly order: SortOrder;
}

/**
 * A condition on one field. Same shape as Refine's `LogicalFilter`, with the operators restricted to
 * the protocol's. `value` is untyped here: it is validated against the field's type by
 * `parseListQuery`.
 */
export interface LogicalFilter {
  readonly field: string;
  readonly operator: FilterOperator;
  readonly value?: unknown;
}

/** An `and` / `or` group. Same shape as Refine's `ConditionalFilter` (`key` is UI-only). */
export interface ConditionalFilter {
  readonly key?: string;
  readonly operator: LogicalOperator;
  readonly value: readonly Filter[];
}

export type Filter = LogicalFilter | ConditionalFilter;

/**
 * Server-side pagination: `page` from 1, `perPage` up to `MAX_PER_PAGE`. There is no unpaginated mode
 * (docs/protocol.md §10.1). Omitted values take the resource's defaults.
 */
export interface Pagination {
  readonly page?: number;
  readonly perPage?: number;
}

/** A list request (`GET /:resource`), as the client builds it. */
export interface ListQuery extends Pagination {
  readonly sort?: readonly Sort[];
  /** Top-level entries are combined with AND. */
  readonly filters?: readonly Filter[];
  readonly search?: string;
  /** Soft deletes only (docs/protocol.md §18.2). Default `without`. */
  readonly trashed?: TrashedMode;
}

/** Which records a list of a soft-delete resource returns: active, all, or trashed only. */
export const TRASHED_MODES = ['without', 'with', 'only'] as const;
export type TrashedMode = (typeof TRASHED_MODES)[number];

/** A validated filter value: JSON scalars only, already coerced to the field's type. */
export type ScalarValue = string | number | boolean;

/**
 * A validated condition. Values are normalized: numbers and booleans are real numbers and booleans,
 * ids are in their codec's type, date-times are UTC ISO strings (`toISOString()`), date-only values
 * stay `YYYY-MM-DD`.
 */
export type ParsedCondition =
  | { readonly field: string; readonly operator: ComparisonOperator; readonly value: ScalarValue }
  | {
      readonly field: string;
      readonly operator: ListOperator;
      readonly value: readonly ScalarValue[];
    }
  | {
      readonly field: string;
      readonly operator: 'between';
      /** `[from, to]`, inclusive; `null` leaves that side open. Never both `null`. */
      readonly value: readonly [ScalarValue | null, ScalarValue | null];
    }
  | { readonly field: string; readonly operator: TextOperator; readonly value: string }
  | { readonly field: string; readonly operator: NullOperator };

export interface ParsedGroup {
  readonly operator: LogicalOperator;
  /** Never empty: empty groups are dropped while parsing. */
  readonly value: readonly ParsedFilter[];
}

export type ParsedFilter = ParsedCondition | ParsedGroup;

/** Output of `parseListQuery`: complete (defaults applied) and checked against the whitelist. */
export interface ParsedListQuery {
  readonly page: number;
  readonly perPage: number;
  /** As sent by the client; empty means "use the resource's `defaultSort`". */
  readonly sort: readonly Sort[];
  readonly filters: readonly ParsedFilter[];
  /** Trimmed; absent when empty. */
  readonly search?: string;
  /**
   * `search` split into terms (docs/protocol.md §6): every term must match at least one searchable
   * field. A single term when the resource does not split search terms; empty without `search`.
   */
  readonly searchTerms: readonly string[];
  /** Present (default `without`) only for resources with soft deletes (docs/protocol.md §18.2). */
  readonly trashed?: TrashedMode;
}

/** `GET /:resource` response. */
export interface ListResponse<T> {
  data: T[];
  total: number;
}

/** `POST /:resource/bulk/:action` response. */
export interface BulkResponse {
  count: number;
}

/** One choice of a `belongsTo` field or relation filter. */
export interface RelationOption {
  value: RecordId;
  label: string;
}

/** `GET /:resource/options/:relation` response. */
export interface OptionsResponse {
  data: RelationOption[];
}

export function isConditionalFilter(filter: Filter): filter is ConditionalFilter {
  return filter.operator === 'and' || filter.operator === 'or';
}

export function isParsedGroup(filter: ParsedFilter): filter is ParsedGroup {
  return filter.operator === 'and' || filter.operator === 'or';
}
