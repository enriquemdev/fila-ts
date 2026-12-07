/**
 * Query builder data model, protocol validation, URL hydration and limit helpers (WP2.8).
 *
 * The query builder edits a draft tree (so incomplete or temporarily invalid rows stay visible
 * while the user edits) and compiles valid branches to a single protocol `ConditionalFilter`
 * (`{ operator: 'and' | 'or', value: Filter[] }`, docs/protocol.md §4–§5). Every emitted filter
 * respects `MAX_FILTER_DEPTH`, `MAX_FILTERS`, `MAX_IN_VALUES`, `MAX_STRING_LENGTH` and
 * `MAX_FILTERS_PARAM_LENGTH` (Gate F1 Gemini I4) and passes `parseListQuery`.
 */
import {
  type AnyResource,
  type ConditionalFilter,
  type Filter,
  type FilterOperator,
  fieldLabel,
  isConditionalFilter,
  isFilterOperator,
  isLogicalOperator,
  type LogicalFilter,
  type LogicalOperator,
  MAX_FILTER_DEPTH,
  MAX_FILTERS,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_IN_VALUES,
  normalizeFilters,
  parseListQuery,
  protocolBoolean,
  protocolDate,
  protocolDateTime,
  protocolDecimal,
  protocolNumber,
  protocolString,
  type ResourceWhitelist,
  type ScalarValue,
  type SelectOption,
  serializeListQuery,
  type TableFilter,
  type WhitelistField,
} from '@fila-ts/core';
import { boundSearchInput } from './bound-input.ts';
import {
  boundTableFilters,
  type FilterCondition,
  filterKey,
  fromFilterCondition,
  isEmptyFilterUiValue,
  setFilterValue,
  type TableFilterValues,
  toFilterConditions,
} from './filters.ts';

/** UI-only key attached to Refine's top-level conditional filter (stripped by `normalizeFilters`). */
export const QUERY_BUILDER_FILTER_KEY = '$queryBuilder';

/** Human-readable label for every protocol operator (docs/protocol.md §5.5). */
export const QUERY_BUILDER_OPERATOR_LABELS: Readonly<Record<FilterOperator, string>> =
  Object.freeze({
    eq: 'equals',
    ne: 'does not equal',
    lt: 'is less than',
    lte: 'is at most',
    gt: 'is greater than',
    gte: 'is at least',
    between: 'is between',
    in: 'is any of',
    nin: 'is none of',
    contains: 'contains',
    ncontains: 'does not contain',
    startswith: 'starts with',
    endswith: 'ends with',
    null: 'is empty',
    nnull: 'is not empty',
  });

export type OperatorValueShape = 'none' | 'scalar' | 'range' | 'list';

/** Value input shape required by an operator. */
export function operatorValueShape(operator: FilterOperator): OperatorValueShape {
  if (operator === 'null' || operator === 'nnull') return 'none';
  if (operator === 'between') return 'range';
  if (operator === 'in' || operator === 'nin') return 'list';
  return 'scalar';
}

/** Whether a group at protocol `groupDepth` (root = 1) may contain nested subgroups whose rules still fit `MAX_FILTER_DEPTH`. */
export function canNestGroup(groupDepth: number): boolean {
  return groupDepth + 2 <= MAX_FILTER_DEPTH;
}

/** Resolved metadata for one field offered in `resource.table.queryBuilder`. */
export interface QueryBuilderFieldSpec {
  readonly path: string;
  readonly label: string;
  readonly field: WhitelistField;
  readonly operators: readonly FilterOperator[];
  /** Static choices for `enum` fields (labelled from badge columns, select filters, or `fieldLabel`). */
  readonly options?: readonly SelectOption[];
  /** Relation name when `path` is a `belongsTo` foreign key (enables searchable options). */
  readonly relation?: string;
}

/** Raw UI draft value for a single condition row. */
export type QueryBuilderDraftValue =
  | undefined
  | string
  | readonly [string, string]
  | readonly string[];

export interface QueryBuilderConditionDraft {
  readonly id: string;
  readonly kind: 'condition';
  readonly field: string;
  readonly operator: FilterOperator;
  readonly value: QueryBuilderDraftValue;
}

export interface QueryBuilderGroupDraft {
  readonly id: string;
  readonly kind: 'group';
  readonly operator: LogicalOperator;
  readonly children: readonly QueryBuilderNodeDraft[];
}

export type QueryBuilderNodeDraft = QueryBuilderConditionDraft | QueryBuilderGroupDraft;

export interface CompiledQueryBuilderDraft {
  readonly filter: ConditionalFilter | undefined;
  /** Validation errors keyed by condition draft `id`. */
  readonly errors: Readonly<Record<string, string>>;
  /** Count of valid, active leaf conditions emitted in `filter`. */
  readonly activeConditionCount: number;
  /**
   * Set when the compiled tree is rejected by `parseListQuery` (limits or whitelist): `filter` is
   * `undefined` but the draft is NOT empty, so callers must refuse the change instead of clearing.
   */
  readonly rejected?: string;
}

const stringSchema = protocolString();
const dateSchema = protocolDate();
const dateTimeSchema = protocolDateTime();
const booleanSchema = protocolBoolean();
const numberSchemas = {
  int: protocolNumber('int'),
  bigint: protocolNumber('bigint'),
  float: protocolNumber('float'),
  decimal: protocolDecimal(),
} as const;

let draftCounter = 0;

export function nextDraftId(prefix = 'qb'): string {
  draftCounter += 1;
  return `${prefix}-${draftCounter}`;
}

/** Resolves the ordered, deduplicated list of query-builder fields from `resource.table.queryBuilder`. */
export function getQueryBuilderFields(
  resource: AnyResource,
  whitelist: ResourceWhitelist,
): readonly QueryBuilderFieldSpec[] {
  const specs: QueryBuilderFieldSpec[] = [];
  const seen = new Set<string>();
  const relationByFk = new Map<string, string>();
  for (const relation of whitelist.relations.values()) {
    relationByFk.set(relation.foreignKey, relation.name);
  }
  for (const path of resource.table.queryBuilder) {
    if (seen.has(path)) continue;
    const field = whitelist.fields.get(path);
    if (!field?.filterable || field.operators.length === 0) continue;
    seen.add(path);
    const column = resource.table.columns.find((col) => col.field === path);
    const tableFilter = resource.table.filters.find((flt) => flt.field === path);
    const label = column?.label ?? tableFilter?.label ?? fieldLabel(path);
    let options: readonly SelectOption[] | undefined;
    if (field.type === 'enum' && field.values) {
      const badgeLabels = column?.type === 'badge' ? column.labels : undefined;
      const filterOptions =
        tableFilter?.type === 'select' && tableFilter.options ? tableFilter.options : undefined;
      options = field.values.map((value) => {
        const fromBadge =
          badgeLabels && Object.hasOwn(badgeLabels, value) ? badgeLabels[value] : undefined;
        const fromFilter = filterOptions?.find((option) => String(option.value) === value)?.label;
        return { value, label: fromBadge ?? fromFilter ?? fieldLabel(value) };
      });
    }
    const relation = field.type === 'id' ? relationByFk.get(path) : undefined;
    specs.push({
      path,
      label,
      field,
      operators: field.operators,
      ...(options ? { options } : {}),
      ...(relation ? { relation } : {}),
    });
  }
  return specs;
}

/** Default empty draft value for a given operator shape. */
export function defaultDraftValue(operator: FilterOperator): QueryBuilderDraftValue {
  switch (operatorValueShape(operator)) {
    case 'none':
      return undefined;
    case 'range':
      return ['', ''];
    case 'list':
      return [];
    case 'scalar':
      return '';
  }
}

export function createConditionDraft(
  spec: QueryBuilderFieldSpec,
  operator?: FilterOperator,
): QueryBuilderConditionDraft {
  const op =
    operator && spec.operators.includes(operator)
      ? operator
      : (spec.operators[0] as FilterOperator);
  return {
    id: nextDraftId('cond'),
    kind: 'condition',
    field: spec.path,
    operator: op,
    value: defaultDraftValue(op),
  };
}

export function createGroupDraft(
  operator: LogicalOperator = 'and',
  children: readonly QueryBuilderNodeDraft[] = [],
): QueryBuilderGroupDraft {
  return {
    id: nextDraftId('grp'),
    kind: 'group',
    operator,
    children,
  };
}

/** Counts every condition and group node in a protocol `Filter[]` tree (matches `parseFilterNode`). */
export function countFilterNodes(filters: readonly Filter[]): number {
  let count = 0;
  for (const node of filters) {
    count += 1;
    if (isConditionalFilter(node)) {
      count += countFilterNodes(node.value);
    }
  }
  return count;
}

/** Counts every leaf condition in a protocol `Filter[]` tree (used for the toolbar badge). */
export function countLeafConditions(filters: readonly Filter[]): number {
  let count = 0;
  for (const node of filters) {
    if (isConditionalFilter(node)) {
      count += countLeafConditions(node.value);
    } else {
      count += 1;
    }
  }
  return count;
}

/** Counts total draft nodes (including the group itself) for UI node-limit checks. */
export function countDraftNodes(group: QueryBuilderGroupDraft): number {
  let count = 1;
  for (const child of group.children) {
    count += child.kind === 'group' ? countDraftNodes(child) : 1;
  }
  return count;
}

/** Validates one raw string scalar against `spec` using the exact `@fila-ts/core` schemas. */
export function parseScalarForField(
  spec: WhitelistField,
  raw: string,
): { ok: true; value: ScalarValue } | { ok: false; error: string } {
  const firstError = (issues: readonly { message?: string }[]) =>
    issues[0]?.message ?? 'Invalid value';
  switch (spec.type) {
    case 'string': {
      const parsed = stringSchema.safeParse(raw);
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: firstError(parsed.error.issues) };
    }
    case 'number': {
      const trimmed = raw.trim();
      const schema = numberSchemas[spec.numberKind ?? 'float'];
      const parsed = schema.safeParse(trimmed);
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: firstError(parsed.error.issues) };
    }
    case 'boolean': {
      const parsed = booleanSchema.safeParse(raw.trim());
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: firstError(parsed.error.issues) };
    }
    case 'date': {
      const parsed = dateSchema.safeParse(raw.trim());
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: firstError(parsed.error.issues) };
    }
    case 'datetime': {
      const trimmed = raw.trim();
      if (dateSchema.safeParse(trimmed).success) return { ok: true, value: trimmed };
      const parsed = dateTimeSchema.safeParse(trimmed);
      if (parsed.success) return { ok: true, value: new Date(parsed.data).toISOString() };
      return {
        ok: false,
        error: `Expected a date (YYYY-MM-DD) or ISO 8601 date-time with offset`,
      };
    }
    case 'enum': {
      const values = spec.values ?? [];
      if (values.includes(raw)) return { ok: true, value: raw };
      return { ok: false, error: `Expected one of: ${values.join(', ')}` };
    }
    case 'id': {
      const codec = spec.idCodec;
      if (!codec) return { ok: false, error: 'This field cannot be filtered' };
      const parsed = codec.filterSchema.safeParse(raw.trim());
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: firstError(parsed.error.issues) };
    }
  }
}

/** Compiles one condition draft to a protocol `LogicalFilter` (or `undefined` if incomplete). */
export function compileConditionDraft(
  draft: QueryBuilderConditionDraft,
  spec: QueryBuilderFieldSpec | undefined,
): { ok: true; filter: LogicalFilter | undefined } | { ok: false; error: string } {
  if (!spec?.operators.includes(draft.operator)) {
    return { ok: false, error: 'Unsupported field or operator' };
  }
  const { field } = spec;
  const { operator } = draft;
  switch (operator) {
    case 'null':
    case 'nnull':
      return { ok: true, filter: { field: spec.path, operator } };
    case 'between': {
      const [rawFrom = '', rawTo = ''] = Array.isArray(draft.value) ? draft.value : ['', ''];
      const fromEmpty = rawFrom.trim() === '';
      const toEmpty = rawTo.trim() === '';
      if (fromEmpty && toEmpty) return { ok: true, filter: undefined };
      let from: ScalarValue | null = null;
      let to: ScalarValue | null = null;
      if (!fromEmpty) {
        const parsed = parseScalarForField(field, rawFrom);
        if (!parsed.ok) return parsed;
        from = parsed.value;
      }
      if (!toEmpty) {
        const parsed = parseScalarForField(field, rawTo);
        if (!parsed.ok) return parsed;
        to = parsed.value;
      }
      return { ok: true, filter: { field: spec.path, operator, value: [from, to] } };
    }
    case 'in':
    case 'nin': {
      const items = Array.isArray(draft.value) ? (draft.value as readonly string[]) : [];
      if (items.length === 0) return { ok: true, filter: undefined };
      if (items.length > MAX_IN_VALUES) {
        return { ok: false, error: `At most ${MAX_IN_VALUES} values are allowed` };
      }
      const parsedValues: ScalarValue[] = [];
      for (const item of items) {
        const raw = field.type === 'string' ? boundSearchInput(item) : item;
        if (raw === '' || (field.type !== 'string' && raw.trim() === '')) {
          return { ok: false, error: 'Empty values are not allowed in a list' };
        }
        const parsed = parseScalarForField(field, raw);
        if (!parsed.ok) return parsed;
        parsedValues.push(parsed.value);
      }
      return { ok: true, filter: { field: spec.path, operator, value: parsedValues } };
    }
    case 'contains':
    case 'ncontains':
    case 'startswith':
    case 'endswith': {
      const raw = typeof draft.value === 'string' ? boundSearchInput(draft.value) : '';
      if (raw === '') return { ok: true, filter: undefined };
      const parsed = stringSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid text value' };
      }
      return { ok: true, filter: { field: spec.path, operator, value: parsed.data } };
    }
    default: {
      const raw = typeof draft.value === 'string' ? draft.value : '';
      if (field.type === 'string') {
        const bounded = boundSearchInput(raw);
        if (bounded === '') return { ok: true, filter: undefined };
        const parsed = parseScalarForField(field, bounded);
        if (!parsed.ok) return parsed;
        return { ok: true, filter: { field: spec.path, operator, value: parsed.value } };
      }
      if (raw.trim() === '') return { ok: true, filter: undefined };
      const parsed = parseScalarForField(field, raw);
      if (!parsed.ok) return parsed;
      return { ok: true, filter: { field: spec.path, operator, value: parsed.value } };
    }
  }
}

/**
 * Compiles the full draft tree to a protocol `ConditionalFilter` (or `undefined` when no valid
 * condition is active). Enforces `MAX_FILTER_DEPTH` and checks the result against `parseListQuery`.
 */
export function compileQueryBuilderDraft(
  root: QueryBuilderGroupDraft,
  specs: readonly QueryBuilderFieldSpec[],
  whitelist: ResourceWhitelist,
): CompiledQueryBuilderDraft {
  const byPath = new Map(specs.map((spec) => [spec.path, spec]));
  const errors: Record<string, string> = {};

  const compileGroup = (
    group: QueryBuilderGroupDraft,
    depth: number,
  ): ConditionalFilter | undefined => {
    if (depth > MAX_FILTER_DEPTH) return undefined;
    const compiledChildren: Filter[] = [];
    for (const child of group.children) {
      if (child.kind === 'group') {
        const sub = compileGroup(child, depth + 1);
        if (sub) compiledChildren.push(sub);
      } else {
        if (depth + 1 > MAX_FILTER_DEPTH) continue;
        const result = compileConditionDraft(child, byPath.get(child.field));
        if (!result.ok) {
          errors[child.id] = result.error;
        } else if (result.filter) {
          compiledChildren.push(result.filter);
        }
      }
    }
    return compiledChildren.length > 0
      ? { operator: group.operator, value: compiledChildren }
      : undefined;
  };

  const raw = compileGroup(root, 1);
  if (!raw) return { filter: undefined, errors, activeConditionCount: 0 };
  const [normalized] = normalizeFilters([raw]);
  if (!normalized || !isConditionalFilter(normalized)) {
    return { filter: undefined, errors, activeConditionCount: 0 };
  }
  const checked = parseListQuery(serializeListQuery({ filters: [normalized] }), whitelist);
  if (!checked.ok) {
    return {
      filter: undefined,
      errors,
      activeConditionCount: 0,
      rejected: checked.error.message,
    };
  }
  return {
    filter: normalized,
    errors,
    activeConditionCount: countLeafConditions([normalized]),
  };
}

/** Converts a protocol `ConditionalFilter` (e.g. from the URL) into a UI draft group. */
export function draftFromProtocolFilter(
  filter: ConditionalFilter | undefined,
): QueryBuilderGroupDraft {
  if (!filter) return createGroupDraft('and', []);
  return groupToDraft(filter, 1);
}

function groupToDraft(group: ConditionalFilter, depth: number): QueryBuilderGroupDraft {
  const children: QueryBuilderNodeDraft[] = [];
  if (depth < MAX_FILTER_DEPTH) {
    for (const child of group.value) {
      if (isConditionalFilter(child)) {
        if (depth + 1 < MAX_FILTER_DEPTH) {
          const sub = groupToDraft(child, depth + 1);
          if (sub.children.length > 0) children.push(sub);
        }
      } else {
        children.push(conditionToDraft(child));
      }
    }
  }
  return createGroupDraft(group.operator, children);
}

function conditionToDraft(condition: LogicalFilter): QueryBuilderConditionDraft {
  const { field, operator, value } = condition;
  let draftValue: QueryBuilderDraftValue;
  switch (operatorValueShape(operator)) {
    case 'none':
      draftValue = undefined;
      break;
    case 'range': {
      const [from, to] = Array.isArray(value) ? (value as unknown[]) : [null, null];
      draftValue = [from == null ? '' : String(from), to == null ? '' : String(to)];
      break;
    }
    case 'list': {
      draftValue = Array.isArray(value)
        ? (value as unknown[]).slice(0, MAX_IN_VALUES).map((item) => String(item))
        : [];
      break;
    }
    case 'scalar': {
      draftValue = value == null ? '' : String(value);
      break;
    }
  }
  return {
    id: nextDraftId('cond'),
    kind: 'condition',
    field,
    operator,
    value: draftValue,
  };
}

/**
 * Sanitizes an arbitrary protocol `Filter` tree so it only contains allowed `queryBuilder` fields,
 * respects `MAX_FILTER_DEPTH` and `MAX_IN_VALUES`, drops empty `in`/`nin` arrays (matching the UI),
 * and strips UI-only keys / dummy values on `null`/`nnull`.
 */
export function sanitizeQueryBuilderNode(
  node: Filter,
  allowedFields: ReadonlySet<string>,
  depth: number,
): Filter | undefined {
  if (depth > MAX_FILTER_DEPTH) return undefined;
  if (isConditionalFilter(node)) {
    if (!isLogicalOperator(node.operator) || !Array.isArray(node.value)) return undefined;
    // All or nothing (WP2.8 review N1): dropping one child of a group would change what the group
    // means (fewer rows for `or`, more for `and`), so an invalid child drops the whole group.
    const children: Filter[] = [];
    for (const child of node.value) {
      const sanitized = sanitizeQueryBuilderNode(child, allowedFields, depth + 1);
      if (!sanitized) return undefined;
      children.push(sanitized);
    }
    return children.length > 0 ? { operator: node.operator, value: children } : undefined;
  }
  const condition = node as LogicalFilter;
  if (!allowedFields.has(condition.field) || !isFilterOperator(condition.operator)) {
    return undefined;
  }
  if (condition.operator === 'null' || condition.operator === 'nnull') {
    return { field: condition.field, operator: condition.operator };
  }
  if (condition.operator === 'in' || condition.operator === 'nin') {
    if (!Array.isArray(condition.value) || condition.value.length === 0) return undefined;
    return {
      field: condition.field,
      operator: condition.operator,
      value: condition.value.slice(0, MAX_IN_VALUES),
    };
  }
  const [normalized] = normalizeFilters([condition]);
  return normalized;
}

/**
 * Splits validated top-level protocol filters (from the URL or Refine state) into:
 * - `filters`: declared quick-filter values (`resource.table.filters`), and
 * - `queryBuilder`: a single root `ConditionalFilter` for `resource.table.queryBuilder` paths.
 *
 * Quick filters claim flat conditions first (preserving WP1.5 behavior); logical groups and any
 * unclaimed condition targeting a `queryBuilder` field go into `queryBuilder`.
 */
export function splitTableAndQueryBuilderFilters(
  resource: AnyResource,
  whitelist: ResourceWhitelist,
  nodes: readonly Filter[],
): { filters: TableFilterValues; queryBuilder: ConditionalFilter | undefined } {
  const values: Record<string, TableFilterValues[string]> = {};
  const unclaimed: Filter[] = [];

  for (const node of nodes) {
    if (!isConditionalFilter(node) && 'field' in node) {
      let claimed = false;
      for (const filter of resource.table.filters) {
        const key = filterKey(filter);
        if (Object.hasOwn(values, key)) continue;
        const value = fromFilterCondition(
          filter,
          node as FilterCondition,
          whitelist.fields.get(filter.field),
        );
        if (value !== undefined && !isEmptyFilterUiValue(value)) {
          setFilterValue(values, key, value);
          claimed = true;
          break;
        }
      }
      if (claimed) continue;
    }
    unclaimed.push(node);
  }

  if (resource.table.queryBuilder.length === 0 || unclaimed.length === 0) {
    return { filters: boundTableFilters(resource.table.filters, values), queryBuilder: undefined };
  }

  const allowed = new Set<string>(resource.table.queryBuilder);
  let queryBuilder: ConditionalFilter | undefined;

  if (unclaimed.length === 1 && isConditionalFilter(unclaimed[0] as Filter)) {
    const sanitized = sanitizeQueryBuilderNode(unclaimed[0] as Filter, allowed, 1);
    if (sanitized && isConditionalFilter(sanitized)) queryBuilder = sanitized;
  } else {
    // Each top-level entry is kept or dropped whole (a group that would pass `MAX_FILTER_DEPTH`
    // once wrapped in the root `and` is dropped, never trimmed).
    const children: Filter[] = [];
    for (const node of unclaimed) {
      const sanitized = sanitizeQueryBuilderNode(node, allowed, 2);
      if (sanitized) children.push(sanitized);
    }
    if (children.length > 0) {
      queryBuilder = { operator: 'and', value: children };
    }
  }

  return boundCombinedFilters(resource.table.filters, values, queryBuilder);
}

/**
 * Checks whether quick filters + query builder together stay within every protocol limit:
 * `MAX_IN_VALUES`, `MAX_FILTER_DEPTH`, `MAX_FILTERS` (total nodes), and `MAX_FILTERS_PARAM_LENGTH`.
 */
export function fitsCombinedFilterLimits(
  tableFilters: readonly TableFilter[],
  values: TableFilterValues,
  queryBuilder: ConditionalFilter | undefined,
): boolean {
  const quickConditions: Filter[] = [];
  for (const filter of tableFilters) {
    const key = filterKey(filter);
    if (!Object.hasOwn(values, key)) continue;
    const value = values[key];
    if (isEmptyFilterUiValue(value)) continue;
    if (
      filter.type === 'select' &&
      filter.multiple &&
      Array.isArray(value) &&
      value.length > MAX_IN_VALUES
    ) {
      return false;
    }
  }
  for (const condition of toFilterConditions(tableFilters, values)) {
    const [normalized] = normalizeFilters([condition as Filter]);
    if (normalized) quickConditions.push(normalized);
  }
  const combined: Filter[] = [...quickConditions];
  if (queryBuilder) {
    if (!withinDepthAndInLimits(queryBuilder, 1)) return false;
    const [normalized] = normalizeFilters([queryBuilder]);
    if (normalized) combined.push(normalized);
  }
  if (countFilterNodes(combined) > MAX_FILTERS) return false;
  return combined.length === 0 || JSON.stringify(combined).length <= MAX_FILTERS_PARAM_LENGTH;
}

function withinDepthAndInLimits(node: Filter, depth: number): boolean {
  if (depth > MAX_FILTER_DEPTH) return false;
  if (isConditionalFilter(node)) {
    return node.value.every((child) => withinDepthAndInLimits(child, depth + 1));
  }
  const condition = node as LogicalFilter;
  if (
    (condition.operator === 'in' || condition.operator === 'nin') &&
    Array.isArray(condition.value) &&
    condition.value.length > MAX_IN_VALUES
  ) {
    return false;
  }
  return true;
}

function capInValues(node: Filter, depth: number): Filter | undefined {
  if (depth > MAX_FILTER_DEPTH) return undefined;
  if (isConditionalFilter(node)) {
    const children: Filter[] = [];
    for (const child of node.value) {
      const capped = capInValues(child, depth + 1);
      if (capped) children.push(capped);
    }
    return children.length > 0 ? { operator: node.operator, value: children } : undefined;
  }
  const condition = node as LogicalFilter;
  if (
    (condition.operator === 'in' || condition.operator === 'nin') &&
    Array.isArray(condition.value)
  ) {
    return {
      field: condition.field,
      operator: condition.operator,
      value: condition.value.slice(0, MAX_IN_VALUES),
    };
  }
  return condition;
}

/**
 * Bounds quick filters + query builder together so the combined query NEVER exceeds `MAX_FILTERS`,
 * `MAX_FILTER_DEPTH`, `MAX_IN_VALUES`, or `MAX_FILTERS_PARAM_LENGTH` (Gate F1 Gemini I4).
 */
export function boundCombinedFilters(
  tableFilters: readonly TableFilter[],
  values: TableFilterValues,
  queryBuilder: ConditionalFilter | undefined,
): { filters: TableFilterValues; queryBuilder: ConditionalFilter | undefined } {
  const boundedQuick = boundTableFilters(tableFilters, values);
  if (!queryBuilder) return { filters: boundedQuick, queryBuilder: undefined };

  const quickConditions = normalizeFilters(
    toFilterConditions(tableFilters, boundedQuick) as Filter[],
  );
  const capped = capInValues(queryBuilder, 1);
  if (!capped || !isConditionalFilter(capped)) {
    return { filters: boundedQuick, queryBuilder: undefined };
  }
  const [normalizedQb] = normalizeFilters([capped]);
  if (!normalizedQb || !isConditionalFilter(normalizedQb)) {
    return { filters: boundedQuick, queryBuilder: undefined };
  }

  const pruned = pruneQueryBuilderToFit(normalizedQb, quickConditions);
  return { filters: boundedQuick, queryBuilder: pruned };
}

function pruneQueryBuilderToFit(
  root: ConditionalFilter,
  quickConditions: readonly Filter[],
): ConditionalFilter | undefined {
  const quickNodes = countFilterNodes(quickConditions);
  const fits = (candidate: ConditionalFilter): boolean => {
    if (!withinDepthAndInLimits(candidate, 1)) return false;
    const combined: Filter[] = [...quickConditions, candidate];
    if (quickNodes + countFilterNodes([candidate]) > MAX_FILTERS) return false;
    return JSON.stringify(combined).length <= MAX_FILTERS_PARAM_LENGTH;
  };
  if (fits(root)) return root;

  // Greedily keep children in declaration order while respecting node, depth and byte limits.
  const kept: Filter[] = [];
  for (const child of root.value) {
    if (isConditionalFilter(child)) {
      const subKept: Filter[] = [];
      for (const leaf of child.value) {
        if (isConditionalFilter(leaf)) continue; // depth 3 subgroup cannot hold depth 4 children
        const candidateSub: ConditionalFilter = {
          operator: child.operator,
          value: [...subKept, leaf],
        };
        const candidateRoot: ConditionalFilter = {
          operator: root.operator,
          value: [...kept, candidateSub],
        };
        if (fits(candidateRoot)) subKept.push(leaf);
      }
      if (subKept.length > 0) {
        kept.push({ operator: child.operator, value: subKept });
      }
    } else {
      const candidateRoot: ConditionalFilter = { operator: root.operator, value: [...kept, child] };
      if (fits(candidateRoot)) kept.push(child);
    }
  }
  return kept.length > 0 ? { operator: root.operator, value: kept } : undefined;
}

/**
 * Adds Refine's dummy `value: true` to `null`/`nnull` conditions recursively and marks the root
 * group with `QUERY_BUILDER_FILTER_KEY` so Refine's `setFilters` never drops them.
 */
export function toRefineQueryBuilderFilter(group: ConditionalFilter): Filter {
  const hydrate = (node: Filter, isRoot: boolean): Filter => {
    if (isConditionalFilter(node)) {
      return {
        operator: node.operator,
        value: node.value.map((child) => hydrate(child, false)),
        ...(isRoot ? { key: QUERY_BUILDER_FILTER_KEY } : {}),
      };
    }
    const condition = node as LogicalFilter;
    if (condition.operator === 'null' || condition.operator === 'nnull') {
      return { ...condition, value: true };
    }
    return condition;
  };
  return hydrate(group, true);
}

/** Stable serialization key for comparing two `ConditionalFilter | undefined` trees. */
export function queryBuilderKey(filter: ConditionalFilter | undefined): string {
  if (!filter) return '';
  const [normalized] = normalizeFilters([filter]);
  return normalized ? JSON.stringify(normalized) : '';
}
