/**
 * Formatting of cell values (pure, no React). Rows are fetched in the browser, so dates and times
 * are shown in the viewer's time zone without hydration concerns; the locale is fixed (default
 * `en-US`, like the date pickers) so every viewer of a panel sees the same format.
 */
import type { BadgeColor, Column } from '@fila-ts/core';
import { fieldLabel } from '@fila-ts/core';
import { createDateOnlyFormatter, isDateOnly } from '../ui/date-only.ts';

export const DEFAULT_TABLE_LOCALE = 'en-US';

/** `record.customer.name` for `'customer.name'`; `undefined` when a step is missing. */
export function readPath(record: unknown, path: string): unknown {
  let value: unknown = record;
  for (const key of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

const cache = new Map<string, Intl.DateTimeFormat | Intl.NumberFormat>();
function cached<T extends Intl.DateTimeFormat | Intl.NumberFormat>(key: string, make: () => T): T {
  let format = cache.get(key) as T | undefined;
  if (!format) {
    format = make();
    cache.set(key, format);
  }
  return format;
}

function dateTimeFormat(locale: string, withTime: boolean): Intl.DateTimeFormat {
  return cached(
    `dt|${locale}|${withTime}`,
    () =>
      new Intl.DateTimeFormat(
        locale,
        withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' },
      ),
  );
}

const dayFormatters = new Map<string, (value: string) => string>();

/** Parses an ISO instant; `undefined` for anything else (never `new Date(v)` on a day string). */
function parseInstant(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * `date` columns show the calendar day: a `YYYY-MM-DD` value is that day (UTC, never shifted), an
 * instant is its day in the viewer's zone. `datetime` columns show the instant's date and time in
 * the viewer's zone (a day value shows as a day).
 */
export function formatDateValue(
  value: unknown,
  type: 'date' | 'datetime',
  locale: string,
): string | undefined {
  if (isDateOnly(value)) {
    let format = dayFormatters.get(locale);
    if (!format) {
      format = createDateOnlyFormatter(locale);
      dayFormatters.set(locale, format);
    }
    return format(value);
  }
  const instant = parseInstant(value);
  return instant ? dateTimeFormat(locale, type === 'datetime').format(instant) : undefined;
}

/** Decimal strings are formatted exactly (`Intl.NumberFormat` takes them as decimals). */
function numeric(value: unknown): number | string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return value;
  return undefined;
}

export function formatNumberValue(
  value: unknown,
  locale: string,
  decimals?: number,
): string | undefined {
  const n = numeric(value);
  if (n === undefined) return undefined;
  const format = cached(
    `n|${locale}|${decimals ?? ''}`,
    () =>
      new Intl.NumberFormat(
        locale,
        decimals === undefined
          ? { maximumFractionDigits: 20 }
          : { minimumFractionDigits: decimals, maximumFractionDigits: decimals },
      ),
  );
  return format.format(n as number);
}

export function formatMoneyValue(
  value: unknown,
  currency: string,
  locale: string,
): string | undefined {
  const n = numeric(value);
  if (n === undefined) return undefined;
  let format: Intl.NumberFormat;
  try {
    format = cached(
      `m|${locale}|${currency}`,
      () => new Intl.NumberFormat(locale, { style: 'currency', currency }),
    );
  } catch {
    return formatNumberValue(value, locale);
  }
  return format.format(n as number);
}

/** Text of a value for a text column (objects as JSON, nothing else interpreted). */
export function formatTextValue(value: unknown, limit?: number): string {
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (limit === undefined || limit <= 0) return text;
  const points = Array.from(text);
  return points.length > limit ? `${points.slice(0, limit).join('').trimEnd()}…` : text;
}

export function badgeLabel(column: Column & { type: 'badge' }, value: unknown): string {
  const key = String(value);
  const label = column.labels && Object.hasOwn(column.labels, key) ? column.labels[key] : undefined;
  return label ?? fieldLabel(key);
}

export function badgeColor(column: Column & { type: 'badge' }, value: unknown): BadgeColor {
  const key = String(value);
  // Own keys only: a free-text value like "toString" must not find `Object.prototype.toString`.
  return (
    (column.colors && Object.hasOwn(column.colors, key) ? column.colors[key] : undefined) ?? 'gray'
  );
}

/** Default alignment: numbers and money at the end, as in a spreadsheet. */
export function columnAlignment(column: Column): 'start' | 'center' | 'end' {
  if (column.alignment) return column.alignment;
  return column.type === 'number' || column.type === 'money' ? 'end' : 'start';
}

export function columnLabel(column: { field: string; label?: string }): string {
  return column.label ?? fieldLabel(column.field);
}
