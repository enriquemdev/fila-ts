import { fieldLabel } from '@fila-ts/core';
import { isFilaHttpError } from '../data/errors.ts';

/** `record.customer.name` for `'customer.name'`; `undefined` when a step is missing. */
export function readPath(record: unknown, path: string): unknown {
  let value: unknown = record;
  for (const key of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Plain-text rendering of a value for the placeholder views (no formatting rules yet). */
export function displayValue(value: unknown, placeholder = '—'): string {
  if (value === undefined || value === null || value === '') return placeholder;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function columnLabel(column: { field: string; label?: string }): string {
  return column.label ?? fieldLabel(column.field);
}

/**
 * What an error state shows: a title and a safe message. `recordLabel` is given for one-record
 * views, where a 404 means "this record does not exist".
 */
export function describeError(
  error: unknown,
  recordLabel?: string,
): { title: string; message: string } {
  if (!isFilaHttpError(error)) {
    return { title: 'Something went wrong', message: 'Unexpected error' };
  }
  if (recordLabel && error.statusCode === 404) {
    return { title: `${recordLabel} not found`, message: error.message };
  }
  const status = error.statusCode ? ` (${error.statusCode})` : '';
  return { title: `Could not load the data${status}`, message: error.message };
}
