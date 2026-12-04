// Date-only values ("whole UTC days"), the same model as core's `protocolDate()`: a calendar day
// written `YYYY-MM-DD`, between `MIN_DATE` and `MAX_DATE`, with no time and no timezone.
//
// fila-ts: not from the shadcn registry. react-day-picker works with local-midnight `Date`s, so the
// pickers convert at the edge: `fromDateOnly` (string → local `Date` for the calendar) and
// `toDateOnly` (the clicked local `Date` → string). Labels are formatted with `timeZone: 'UTC'`
// from the string, so the server and the browser print the same day whatever their timezones are.
// Server-safe: no React, no `"use client"`.
import { MAX_DATE, MIN_DATE } from '@fila-ts/core';

/** A calendar day as `YYYY-MM-DD` (a whole UTC day, like core's `protocolDate()`). */
export type DateOnly = string;

/** A date-only range. `to` is missing while the user has picked only the first end. */
export interface DateOnlyRange {
  from: DateOnly;
  to?: DateOnly;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(value: string): [year: number, month: number, day: number] | undefined {
  const match = DATE_ONLY.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Round-trip through UTC to reject 2026-02-30, month 13, etc.
  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day);
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return undefined;
  }
  return [year, month, day];
}

/** `true` for a real calendar day `YYYY-MM-DD` within `MIN_DATE`–`MAX_DATE` (what `protocolDate()` accepts). */
export function isDateOnly(value: unknown): value is DateOnly {
  return (
    typeof value === 'string' &&
    parts(value) !== undefined &&
    value >= MIN_DATE &&
    value <= MAX_DATE
  );
}

/**
 * The local-midnight `Date` of a date-only value, for calendar widgets (react-day-picker) that work
 * in local time. `undefined` if the value is not a valid `DateOnly`. Don't send this `Date` to the
 * API: `toISOString()` shifts it to the previous day east of UTC — convert back with `toDateOnly`.
 */
export function fromDateOnly(value: DateOnly | null | undefined): Date | undefined {
  if (value == null || !isDateOnly(value)) return undefined;
  const [year, month, day] = parts(value) as [number, number, number];
  const date = new Date(0);
  // setFullYear, not the constructor: `new Date(1, 0, 1)` means 1901.
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  return date;
}

/** The calendar day a local `Date` falls on (its local year/month/day), as `YYYY-MM-DD`. */
export function toDateOnly(date: Date): DateOnly {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** The UTC-midnight instant of a date-only value (what the API's `[start, end)` day starts at). */
export function dateOnlyToUtc(value: DateOnly): Date | undefined {
  if (!isDateOnly(value)) return undefined;
  const [year, month, day] = parts(value) as [number, number, number];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

/** The default locale of the date labels. Fixed (not the runtime's) so SSR and hydration agree. */
export const DEFAULT_DATE_LOCALE = 'en-US';

/**
 * Formats date-only values with `Intl.DateTimeFormat` in UTC, so the result does not depend on the
 * runtime's timezone. `locale` defaults to `en-US` (the calendar's default locale), not to the
 * runtime's, because the server and the browser may have different default locales.
 */
export function createDateOnlyFormatter(
  locale: string = DEFAULT_DATE_LOCALE,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { dateStyle: 'medium' },
): (value: DateOnly) => string {
  const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  return (value) => {
    const date = dateOnlyToUtc(value);
    return date ? format.format(date) : value;
  };
}

/** Clamps a `DateOnly` bound into `MIN_DATE`–`MAX_DATE`; invalid bounds fall back to `fallback`. */
export function clampDateOnly(value: DateOnly | undefined, fallback: DateOnly): DateOnly {
  if (value === undefined || parts(value) === undefined) return fallback;
  if (value < MIN_DATE) return MIN_DATE;
  if (value > MAX_DATE) return MAX_DATE;
  return value;
}
