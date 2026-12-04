/**
 * List query for `GET /api/admin/customers` (PLAN §4):
 *
 *   ?page=1&perPage=25&sort=-createdAt,name&search=foo&filters=<URL-encoded JSON of Refine CrudFilters>
 *
 * Everything is checked against an explicit whitelist; anything else is a 400 with a clear message.
 * This is the hand-written version of what Fase 1 derives from a resource definition
 * (`compileListQuery(query, whitelist)` in `@fila-ts/nest`).
 */
import { z } from 'zod';
import { badRequest } from '../common/errors.js';
import type { Prisma } from '../generated/prisma/client.js';

type FieldType = 'string' | 'date';

interface FilterableField {
  type: FieldType;
  nullable: boolean;
}

export const CUSTOMER_LIST_WHITELIST = {
  filterable: {
    name: { type: 'string', nullable: false },
    email: { type: 'string', nullable: false },
    phone: { type: 'string', nullable: true },
    createdAt: { type: 'date', nullable: false },
  } satisfies Record<string, FilterableField>,
  sortable: ['name', 'email', 'createdAt'],
  searchable: ['name', 'email', 'phone'],
} as const;

type FilterableName = keyof typeof CUSTOMER_LIST_WHITELIST.filterable;
type SortableName = (typeof CUSTOMER_LIST_WHITELIST.sortable)[number];

export const DEFAULT_PER_PAGE = 25;
export const MAX_PER_PAGE = 100;
const MAX_SORTERS = 3;
const MAX_FILTERS = 50;
const MAX_FILTER_DEPTH = 3;
const MAX_IN_VALUES = 100;
const MAX_STRING_VALUE = 255;

/** Operators of the protocol (subset of Refine's `CrudOperators`). */
export const FILTER_OPERATORS = [
  'eq',
  'ne',
  'contains',
  'startswith',
  'endswith',
  'in',
  'nin',
  'gte',
  'lte',
  'between',
  'null',
  'nnull',
] as const;
type FilterOperator = (typeof FILTER_OPERATORS)[number];

const OPERATORS_BY_TYPE: Record<FieldType, readonly FilterOperator[]> = {
  string: ['eq', 'ne', 'contains', 'startswith', 'endswith', 'in', 'nin', 'null', 'nnull'],
  date: ['eq', 'ne', 'gte', 'lte', 'between', 'null', 'nnull'],
};

/** Query string, validated by Nest's StandardSchemaValidationPipe (invalid → 400). */
export const listQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(MAX_PER_PAGE).default(DEFAULT_PER_PAGE),
  sort: z.string().max(200).optional(),
  search: z.string().trim().max(200).optional(),
  filters: z.string().max(10_000).optional(),
});
export type ListQuery = z.output<typeof listQuerySchema>;

/** Refine `CrudFilter`s (structure only; fields and operators are checked by the compiler). */
export interface LogicalFilter {
  field: string;
  operator: string;
  value?: unknown;
}
export interface ConditionalFilter {
  key?: string;
  operator: 'and' | 'or';
  value: CrudFilter[];
}
export type CrudFilter = LogicalFilter | ConditionalFilter;

const crudFilterSchema: z.ZodType<CrudFilter> = z.lazy(() =>
  z.union([
    z.object({
      key: z.string().optional(),
      operator: z.enum(['and', 'or']),
      value: z.array(crudFilterSchema),
    }),
    z.object({ field: z.string(), operator: z.string(), value: z.unknown().optional() }),
  ]),
);
const crudFiltersSchema = z.array(crudFilterSchema);

export interface CustomerListArgs {
  where: Prisma.CustomerWhereInput;
  orderBy: Prisma.CustomerOrderByWithRelationInput[];
  skip: number;
  take: number;
}

export function compileCustomerListQuery(query: ListQuery): CustomerListArgs {
  return {
    where: combine('and', [compileSearch(query.search), compileFilters(query.filters)]) ?? {},
    orderBy: compileSort(query.sort),
    skip: (query.page - 1) * query.perPage,
    take: query.perPage,
  };
}

// ── sort ────────────────────────────────────────────────────────────────────────────────────────

function isSortable(field: string): field is SortableName {
  return (CUSTOMER_LIST_WHITELIST.sortable as readonly string[]).includes(field);
}

export function compileSort(sort: string | undefined): Prisma.CustomerOrderByWithRelationInput[] {
  const orderBy: Prisma.CustomerOrderByWithRelationInput[] = [];
  const seen = new Set<string>();
  const tokens = (sort ?? '-createdAt')
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length > MAX_SORTERS) throw badRequest(`At most ${MAX_SORTERS} sort fields allowed`);
  for (const token of tokens) {
    const desc = token.startsWith('-');
    const field = desc ? token.slice(1) : token;
    if (!isSortable(field)) {
      throw badRequest(
        `Sorting by "${field}" is not allowed. Sortable fields: ${CUSTOMER_LIST_WHITELIST.sortable.join(', ')}`,
      );
    }
    if (seen.has(field)) continue;
    seen.add(field);
    orderBy.push({ [field]: desc ? 'desc' : 'asc' });
  }
  // Tie-breaker so offset pagination is stable.
  orderBy.push({ id: 'asc' });
  return orderBy;
}

// ── search ──────────────────────────────────────────────────────────────────────────────────────

export function compileSearch(search: string | undefined): Prisma.CustomerWhereInput | undefined {
  if (!search) return undefined;
  return {
    OR: CUSTOMER_LIST_WHITELIST.searchable.map((field) => ({
      [field]: { contains: search, mode: 'insensitive' },
    })),
  };
}

// ── filters ─────────────────────────────────────────────────────────────────────────────────────

export function compileFilters(raw: string | undefined): Prisma.CustomerWhereInput | undefined {
  if (!raw) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw badRequest('Invalid filters: not valid JSON');
  }
  const parsed = crudFiltersSchema.safeParse(json);
  if (!parsed.success) {
    throw badRequest('Invalid filters: expected an array of Refine CrudFilters', {
      filters: parsed.error.issues.map(
        (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
      ),
    });
  }
  const counter = { count: 0 };
  return combine(
    'and',
    parsed.data.map((filter) => compileFilter(filter, 1, counter)),
  );
}

function combine(
  operator: 'and' | 'or',
  conditions: (Prisma.CustomerWhereInput | undefined)[],
): Prisma.CustomerWhereInput | undefined {
  const defined = conditions.filter(
    (condition): condition is Prisma.CustomerWhereInput => condition !== undefined,
  );
  if (defined.length === 0) return undefined;
  if (defined.length === 1) return defined[0];
  return operator === 'and' ? { AND: defined } : { OR: defined };
}

function compileFilter(
  filter: CrudFilter,
  depth: number,
  counter: { count: number },
): Prisma.CustomerWhereInput | undefined {
  if (depth > MAX_FILTER_DEPTH) {
    throw badRequest(`Invalid filters: nesting deeper than ${MAX_FILTER_DEPTH} levels`);
  }
  if (++counter.count > MAX_FILTERS) {
    throw badRequest(`Invalid filters: more than ${MAX_FILTERS} conditions`);
  }
  if ('field' in filter) return compileLogicalFilter(filter);
  return combine(
    filter.operator,
    filter.value.map((child) => compileFilter(child, depth + 1, counter)),
  );
}

function isFilterable(field: string): field is FilterableName {
  return Object.hasOwn(CUSTOMER_LIST_WHITELIST.filterable, field);
}

function isOperator(operator: string): operator is FilterOperator {
  return (FILTER_OPERATORS as readonly string[]).includes(operator);
}

/** `undefined`, `null` and `''` mean "no value": Refine sends them when a filter input is cleared. */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

function compileLogicalFilter(filter: LogicalFilter): Prisma.CustomerWhereInput | undefined {
  const { field, operator, value } = filter;
  if (!isFilterable(field)) {
    throw badRequest(
      `Filtering by "${field}" is not allowed. Filterable fields: ${Object.keys(CUSTOMER_LIST_WHITELIST.filterable).join(', ')}`,
    );
  }
  const spec: FilterableField = CUSTOMER_LIST_WHITELIST.filterable[field];
  const supported = OPERATORS_BY_TYPE[spec.type];
  if (!isOperator(operator) || !supported.includes(operator)) {
    throw badRequest(
      `Operator "${operator}" is not supported for "${field}" (${spec.type}). Supported operators: ${supported.join(', ')}`,
    );
  }

  if (operator === 'null' || operator === 'nnull') {
    if (!spec.nullable) {
      throw badRequest(`Operator "${operator}" is not supported for "${field}": it is never null`);
    }
    return operator === 'null' ? where(field, null) : { NOT: where(field, null) };
  }
  if (operator === 'between') {
    if (!Array.isArray(value) || value.length !== 2) {
      throw badRequest(`Filter "${field} between" expects a [from, to] array`);
    }
    const [from, to] = value as [unknown, unknown];
    return combine('and', [
      isEmpty(from) ? undefined : compileDate(field, 'gte', from),
      isEmpty(to) ? undefined : compileDate(field, 'lte', to),
    ]);
  }
  if (isEmpty(value)) return undefined;
  return spec.type === 'string'
    ? compileString(field, operator, value)
    : compileDate(field, operator, value);
}

/**
 * `{ [field]: condition }` for a whitelisted field. The cast is the one place where the dynamic
 * field name meets Prisma's static types; callers only pass conditions valid for that field type.
 */
function where(field: FilterableName, condition: unknown): Prisma.CustomerWhereInput {
  return { [field]: condition } as Prisma.CustomerWhereInput;
}

const stringValue = z.string().max(MAX_STRING_VALUE);
const stringList = z.array(stringValue).max(MAX_IN_VALUES);

function compileString(
  field: FilterableName,
  operator: FilterOperator,
  value: unknown,
): Prisma.CustomerWhereInput {
  const mode = 'insensitive' as const;
  if (operator === 'in' || operator === 'nin') {
    const list = stringList.safeParse(value);
    if (!list.success) {
      throw badRequest(
        `Filter "${field} ${operator}" expects an array of at most ${MAX_IN_VALUES} strings`,
      );
    }
    const condition = where(field, { in: list.data, mode });
    return operator === 'in' ? condition : { NOT: condition };
  }
  const text = stringValue.safeParse(value);
  if (!text.success) {
    throw badRequest(
      `Filter "${field} ${operator}" expects a string of at most ${MAX_STRING_VALUE} characters`,
    );
  }
  switch (operator) {
    case 'eq':
      return where(field, { equals: text.data, mode });
    case 'ne':
      return { NOT: where(field, { equals: text.data, mode }) };
    case 'contains':
      return where(field, { contains: text.data, mode });
    case 'startswith':
      return where(field, { startsWith: text.data, mode });
    case 'endswith':
      return where(field, { endsWith: text.data, mode });
    default:
      throw badRequest(`Operator "${operator}" is not supported for "${field}"`);
  }
}

const dateOnly = z.iso.date();
const dateTime = z.iso.datetime({ offset: true });
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Dates are ISO strings. A full date-time is used as is; a date-only value (`2026-11-01`) means
 * that whole UTC day: `gte` → from its start, `lte` → until its end, `eq` → within it.
 */
function compileDate(
  field: FilterableName,
  operator: FilterOperator,
  value: unknown,
): Prisma.CustomerWhereInput {
  let start: Date;
  let end: Date | undefined; // exclusive end of a date-only day
  if (dateOnly.safeParse(value).success) {
    start = new Date(`${value as string}T00:00:00.000Z`);
    end = new Date(start.getTime() + DAY_MS);
  } else if (dateTime.safeParse(value).success) {
    start = new Date(value as string);
  } else {
    throw badRequest(
      `Filter "${field} ${operator}" expects an ISO date (YYYY-MM-DD) or date-time, got ${JSON.stringify(value)}`,
    );
  }
  switch (operator) {
    case 'gte':
      return where(field, { gte: start });
    case 'lte':
      return where(field, end ? { lt: end } : { lte: start });
    case 'eq':
      return where(field, end ? { gte: start, lt: end } : { equals: start });
    case 'ne':
      return { NOT: where(field, end ? { gte: start, lt: end } : { equals: start }) };
    default:
      throw badRequest(`Operator "${operator}" is not supported for "${field}"`);
  }
}
