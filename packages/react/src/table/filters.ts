/**
 * Table filters (`resource.table.filters`) ↔ protocol filter conditions. Each declared filter owns
 * at most one top-level condition on its field; the UI keeps a value per filter (by key) and the
 * table state, the URL and the request carry the conditions.
 */
import {
  type AnyResource,
  type Filter,
  fieldLabel,
  MAX_FILTERS,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_IN_VALUES,
  normalizeFilters,
  type ResourceWhitelist,
  type ScalarValue,
  type SelectOption,
  type TableFilter,
  type WhitelistField,
} from '@fila-ts/core';
import { type DateOnlyRange, isDateOnly } from '../ui/date-only.ts';
import { boundSearchInput } from './bound-input.ts';

/** A condition (never a group): what a table filter produces. */
export interface FilterCondition {
  readonly field: string;
  readonly operator: string;
  readonly value?: unknown;
}

/** UI value of each filter type. Empty values mean "not filtering". */
export type SelectFilterValue = readonly ScalarValue[];
export type TernaryFilterValue = boolean | null;
export type DateRangeFilterValue = DateOnlyRange | null;
export type TextFilterValue = string;
export type TableFilterValue =
  | SelectFilterValue
  | TernaryFilterValue
  | DateRangeFilterValue
  | TextFilterValue;

/** Values of the active filters, by filter key. Missing key = not filtering. */
export type TableFilterValues = Readonly<Record<string, TableFilterValue>>;

/** Unique key of a filter in its table (`name`, else `field`). */
export function filterKey(filter: TableFilter): string {
  return filter.name ?? filter.field;
}

export function filterLabel(filter: TableFilter): string {
  return filter.label ?? fieldLabel(filter.field);
}

/** Whether a filter value means "not filtering". */
export function isEmptyFilterUiValue(value: TableFilterValue | undefined): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object' && 'from' in value) return !value.from && !value.to;
  return false;
}

/**
 * Static options of a select filter: its `options`, else the enum values of its field (labelled
 * like badge values, `fieldLabel`). Relation filters load theirs from the API (`undefined`).
 */
export function selectFilterOptions(
  filter: TableFilter & { type: 'select' },
  field: WhitelistField | undefined,
): readonly SelectOption[] | undefined {
  if (filter.relation) return undefined;
  if (filter.options) return filter.options;
  if (field?.values) return field.values.map((value) => ({ value, label: fieldLabel(value) }));
  if (field?.type === 'boolean') {
    return [
      { value: true, label: 'Yes' },
      { value: false, label: 'No' },
    ];
  }
  return [];
}

/** The condition a filter value produces, or `undefined` when it does not filter. */
export function toFilterCondition(
  filter: TableFilter,
  value: TableFilterValue | undefined,
): FilterCondition | undefined {
  if (isEmptyFilterUiValue(value)) return undefined;
  const { field } = filter;
  switch (filter.type) {
    case 'select': {
      const values = value as SelectFilterValue;
      if (filter.multiple) return { field, operator: 'in', value: values.slice(0, MAX_IN_VALUES) };
      return { field, operator: 'eq', value: values[0] };
    }
    case 'ternary': {
      const flag = value as boolean;
      if (filter.nullable) return { field, operator: flag ? 'nnull' : 'null' };
      return { field, operator: 'eq', value: flag };
    }
    case 'dateRange': {
      const range = value as DateOnlyRange;
      return { field, operator: 'between', value: [range.from || null, range.to || null] };
    }
    case 'text': {
      // Never longer than the server accepts, and no NUL (a paste cannot turn the table into a 400).
      const text = boundSearchInput(value as string);
      if (text === '') return undefined;
      return { field, operator: filter.operator ?? 'contains', value: text };
    }
  }
}

/** Every active filter as conditions (in the order the filters are declared). */
export function toFilterConditions(
  filters: readonly TableFilter[],
  values: TableFilterValues,
): FilterCondition[] {
  const conditions: FilterCondition[] = [];
  for (const filter of filters) {
    const key = filterKey(filter);
    if (!Object.hasOwn(values, key)) continue;
    const condition = toFilterCondition(filter, values[key]);
    if (condition) conditions.push(condition);
  }
  return conditions;
}

/**
 * Whether `values` stays within the protocol's combined filter limits (`MAX_IN_VALUES` per
 * multi-select, `MAX_FILTERS` conditions total, `MAX_FILTERS_PARAM_LENGTH` serialized JSON
 * characters; docs/protocol.md §7).
 */
export function fitsFilterLimits(
  filters: readonly TableFilter[],
  values: TableFilterValues,
): boolean {
  const conditions: Filter[] = [];
  for (const filter of filters) {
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
    const condition = toFilterCondition(filter, value);
    if (!condition) continue;
    const [normalized] = normalizeFilters([condition as Filter]);
    if (!normalized) continue;
    conditions.push(normalized);
    if (conditions.length > MAX_FILTERS) return false;
  }
  return conditions.length === 0 || JSON.stringify(conditions).length <= MAX_FILTERS_PARAM_LENGTH;
}

/**
 * Keeps active filter values that fit within the protocol's combined limits (`MAX_IN_VALUES`,
 * `MAX_FILTERS`, `MAX_FILTERS_PARAM_LENGTH`), in declaration order, dropping anything that would
 * push the serialized query past what the server accepts.
 */
export function boundTableFilters(
  filters: readonly TableFilter[],
  values: TableFilterValues,
): TableFilterValues {
  const bounded: Record<string, TableFilterValue> = {};
  const accepted: Filter[] = [];
  for (const filter of filters) {
    if (accepted.length >= MAX_FILTERS) break;
    const key = filterKey(filter);
    if (!Object.hasOwn(values, key)) continue;
    const raw = values[key];
    if (raw === undefined || isEmptyFilterUiValue(raw)) continue;
    const value: TableFilterValue =
      filter.type === 'select' && filter.multiple && Array.isArray(raw)
        ? (raw.slice(0, MAX_IN_VALUES) as SelectFilterValue)
        : raw;
    const condition = toFilterCondition(filter, value);
    if (!condition) continue;
    const [normalized] = normalizeFilters([condition as Filter]);
    if (!normalized) continue;
    const next = [...accepted, normalized];
    if (JSON.stringify(next).length > MAX_FILTERS_PARAM_LENGTH) continue;
    accepted.push(normalized);
    setFilterValue(bounded, key, value);
  }
  return bounded;
}

function asScalar(value: unknown): ScalarValue | undefined {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? value
    : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return undefined;
}

/** Matches a value to one of the static options (URL values may come as strings). */
function matchOption(
  options: readonly SelectOption[],
  value: ScalarValue,
): ScalarValue | undefined {
  return options.find((option) => String(option.value) === String(value))?.value;
}

/**
 * Reads the UI value of `filter` from a condition (from the URL), or `undefined` when the condition
 * is not one this filter produces. Values outside a static option list are dropped.
 */
export function fromFilterCondition(
  filter: TableFilter,
  condition: FilterCondition,
  field: WhitelistField | undefined,
): TableFilterValue | undefined {
  if (condition.field !== filter.field) return undefined;
  const { operator, value } = condition;
  switch (filter.type) {
    case 'select': {
      const raw =
        operator === 'in' && Array.isArray(value)
          ? value
          : operator === 'eq' && !Array.isArray(value)
            ? [value]
            : undefined;
      if (!raw) return undefined;
      const options = selectFilterOptions(filter, field);
      const values: ScalarValue[] = [];
      for (const item of raw) {
        const scalar = asScalar(item);
        if (scalar === undefined) return undefined;
        const matched = options ? matchOption(options, scalar) : scalar;
        if (matched !== undefined && !values.some((v) => String(v) === String(matched))) {
          values.push(matched);
        }
      }
      if (values.length === 0) return undefined;
      return filter.multiple ? values.slice(0, MAX_IN_VALUES) : values.slice(0, 1);
    }
    case 'ternary': {
      if (filter.nullable) {
        if (operator === 'nnull') return true;
        if (operator === 'null') return false;
        return undefined;
      }
      return operator === 'eq' ? asBoolean(value) : undefined;
    }
    case 'dateRange': {
      if (operator !== 'between' || !Array.isArray(value) || value.length !== 2) return undefined;
      const [from, to] = value as unknown[];
      const fromDay = isDateOnly(from) ? from : null;
      const toDay = isDateOnly(to) ? to : null;
      // Only whole days: an instant (a datetime field accepts both) is not what the picker shows.
      if ((from != null && !fromDay) || (to != null && !toDay)) return undefined;
      // The picker's range always has `from` (an open end is `{ from }`); an open start is not
      // something it can show, so it is dropped rather than shown as a different range.
      if (!fromDay) return undefined;
      if (toDay && toDay < fromDay) return undefined;
      return toDay ? { from: fromDay, to: toDay } : { from: fromDay };
    }
    case 'text': {
      if (operator !== (filter.operator ?? 'contains') || typeof value !== 'string')
        return undefined;
      return value;
    }
  }
}

/**
 * Sets `values[key]` as an own data property: a plain assignment to `__proto__` would replace the
 * object's prototype instead of adding a value.
 */
export function setFilterValue(
  values: Record<string, TableFilterValue>,
  key: string,
  value: TableFilterValue,
): void {
  Object.defineProperty(values, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Splits conditions (from the URL) into the values of the declared filters. Conditions that no
 * filter produces (or a second one for the same filter) are dropped: a table never filters by
 * something its UI does not show.
 */
export function fromFilterConditions(
  resource: AnyResource,
  whitelist: ResourceWhitelist,
  conditions: readonly Filter[],
): TableFilterValues {
  const values: Record<string, TableFilterValue> = {};
  for (const condition of conditions) {
    if (!('field' in condition)) continue;
    for (const filter of resource.table.filters) {
      const key = filterKey(filter);
      if (Object.hasOwn(values, key)) continue;
      const value = fromFilterCondition(
        filter,
        condition as FilterCondition,
        whitelist.fields.get(filter.field),
      );
      if (value !== undefined && !isEmptyFilterUiValue(value)) {
        setFilterValue(values, key, value);
        break;
      }
    }
  }
  return values;
}
