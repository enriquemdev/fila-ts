import { MAX_STRING_LENGTH } from '@fila-ts/core';

/** Strips NUL and bounds to `MAX_STRING_LENGTH` code points (never splitting a pair). */
export function boundSearchInput(value: string): string {
  const clean = value.replaceAll('\u0000', '');
  const points = Array.from(clean);
  return points.length > MAX_STRING_LENGTH ? points.slice(0, MAX_STRING_LENGTH).join('') : clean;
}
