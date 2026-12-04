/**
 * Filter operators of the protocol: a subset of Refine's `CrudOperators` (same names, same JSON
 * shape), with the semantics fixed in docs/protocol.md §5.
 */
export const FILTER_OPERATORS = [
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'between',
  'in',
  'nin',
  'contains',
  'ncontains',
  'startswith',
  'endswith',
  'null',
  'nnull',
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/** Operators of `ConditionalFilter` groups. */
export const LOGICAL_OPERATORS = ['and', 'or'] as const;
export type LogicalOperator = (typeof LOGICAL_OPERATORS)[number];

export type ComparisonOperator = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte';
export type ListOperator = 'in' | 'nin';
export type TextOperator = 'contains' | 'ncontains' | 'startswith' | 'endswith';
export type NullOperator = 'null' | 'nnull';

/**
 * Field types of the protocol. They decide which operators a field accepts and how filter values
 * are validated and compared (docs/protocol.md §5).
 */
export const FIELD_TYPES = [
  'string',
  'number',
  'boolean',
  'date',
  'datetime',
  'enum',
  'id',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/**
 * How a `number` field is stored, which bounds its filter values: `int` → Prisma `Int` (int32),
 * `bigint` → safe integers, `float` / `decimal` → finite numbers.
 */
export type NumberKind = 'int' | 'bigint' | 'float' | 'decimal';

/** Operators per field type, without `null`/`nnull` (those depend on the field being nullable). */
export const OPERATORS_BY_TYPE: Readonly<Record<FieldType, readonly FilterOperator[]>> =
  Object.freeze({
    string: ['eq', 'ne', 'in', 'nin', 'contains', 'ncontains', 'startswith', 'endswith'],
    number: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'between', 'in', 'nin'],
    boolean: ['eq', 'ne'],
    date: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'between'],
    datetime: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'between'],
    enum: ['eq', 'ne', 'in', 'nin'],
    id: ['eq', 'ne', 'in', 'nin'],
  });

/** Operators a field accepts: the ones of its type, plus `null`/`nnull` when it is nullable. */
export function operatorsFor(type: FieldType, nullable: boolean): readonly FilterOperator[] {
  const base = OPERATORS_BY_TYPE[type];
  return nullable ? [...base, 'null', 'nnull'] : base;
}

export function isFilterOperator(value: unknown): value is FilterOperator {
  return typeof value === 'string' && (FILTER_OPERATORS as readonly string[]).includes(value);
}

export function isLogicalOperator(value: unknown): value is LogicalOperator {
  return value === 'and' || value === 'or';
}
