import type { IdCodec } from './ids.ts';
import type { FieldType, FilterOperator, NumberKind } from './operators.ts';
import type { Sort } from './types.ts';

/**
 * What the protocol allows on one field path of a resource. Produced by `deriveWhitelist`; consumed
 * by `parseListQuery` (both ends) and by the server's query compiler. A path is a record field
 * (`name`) or a field of a `belongsTo` relation (`customer.name`).
 */
export interface WhitelistField {
  readonly path: string;
  readonly type: FieldType;
  readonly nullable: boolean;
  /** For `number` fields. */
  readonly numberKind?: NumberKind;
  /** For `enum` fields: the allowed values. */
  readonly values?: readonly string[];
  /** For `id` fields (the primary key and `belongsTo` foreign keys). */
  readonly idCodec?: IdCodec;
  /** For relation paths: the relation name (first segment). */
  readonly relation?: string;
  readonly filterable: boolean;
  readonly sortable: boolean;
  readonly searchable: boolean;
  /** Operators accepted in filters; empty when the field is not filterable. */
  readonly operators: readonly FilterOperator[];
}

/** A `belongsTo` relation the protocol may traverse (one hop, to-one). */
export interface WhitelistRelation {
  readonly name: string;
  readonly kind: 'belongsTo';
  /** Target resource name and Prisma model. */
  readonly resource: string;
  readonly model: string;
  /** Scalar foreign key on this resource (`customerId`). */
  readonly foreignKey: string;
  readonly idCodec: IdCodec;
  /** Target field used as the option label (`name`). */
  readonly titleAttribute: string;
  /** Target fields matched by `options/:relation?search=`. */
  readonly searchFields: readonly string[];
  /** Target fields returned inside each record (`{ customer: { id, name } }`); always has `id`. */
  readonly select: readonly string[];
}

/**
 * Everything the protocol allows for one resource. Anything not listed here — field, path, operator,
 * relation, sort key — is rejected with 400 `invalid_query`.
 */
export interface ResourceWhitelist {
  readonly resource: string;
  readonly model: string;
  readonly id: { readonly field: 'id'; readonly codec: IdCodec };
  /** Every path the protocol may touch. Lookups must go through the Map (never `obj[key]`). */
  readonly fields: ReadonlyMap<string, WhitelistField>;
  readonly search: { readonly fields: readonly string[]; readonly splitTerms: boolean };
  /** Applied by the server when the request has no `sort` (then the `id` tie-breaker). */
  readonly defaultSort: readonly Sort[];
  readonly perPage: {
    readonly default: number;
    readonly options: readonly number[];
    /**
     * Largest `perPage` (docs/protocol.md §20.10): `table.maxPerPage`, else the module/panel's
     * `maxPerPage`, else `MAX_PER_PAGE`. `deriveWhitelist` always sets it; absent = `MAX_PER_PAGE`.
     */
    readonly max?: number;
  };
  readonly relations: ReadonlyMap<string, WhitelistRelation>;
  /** Scalar fields returned by list/get/create/update/delete (the record schema's keys). */
  readonly select: readonly string[];
  /** Soft deletes (docs/protocol.md §18); absent on hard-delete resources. */
  readonly softDeletes?: WhitelistSoftDeletes;
  /** Global search (docs/protocol.md §17); absent when the resource does not take part. */
  readonly globalSearch?: WhitelistGlobalSearch;
  /** `hasMany` relation managers (docs/protocol.md §16). Absent or empty: none. */
  readonly relationManagers?: ReadonlyMap<string, WhitelistRelationManager>;
}

/** WP2.0. The soft-delete column: `null` = active, a date-time = trashed. */
export interface WhitelistSoftDeletes {
  readonly field: string;
}

/** WP2.0. What `GET /_search` matches and returns for this resource. */
export interface WhitelistGlobalSearch {
  /** String paths (record fields or `relation.field`), matched like `search.fields` (§6). */
  readonly fields: readonly string[];
  /** Paths shown under each result's title (their relations are embedded like a column). */
  readonly details: readonly string[];
  readonly limit: number;
  /** The record title (`recordTitle`); always a string field. */
  readonly titleAttribute: string;
}

/** WP2.0. A `hasMany` relation manager: the target's records whose `foreignKey` is the parent id. */
export interface WhitelistRelationManager {
  readonly name: string;
  /** Target resource name (its own whitelist governs the query string). */
  readonly resource: string;
  /** The target's `belongsTo` back to this resource, and its foreign key. */
  readonly inverse: string;
  readonly foreignKey: string;
}
