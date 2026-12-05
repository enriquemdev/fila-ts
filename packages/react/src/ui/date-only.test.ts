import { MAX_DATE, MIN_DATE, protocolDate } from '@fila-ts/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clampDateOnly,
  createDateOnlyFormatter,
  dateOnlyToUtc,
  fromDateOnly,
  isDateOnly,
  toDateOnly,
} from './date-only.ts';

describe('isDateOnly', () => {
  it.each([
    ['2026-12-04', true],
    [MIN_DATE, true],
    [MAX_DATE, true],
    ['2024-02-29', true],
    ['2026-02-29', false],
    ['2026-13-01', false],
    ['2026-12-4', false],
    ['0000-12-31', false],
    ['2026-12-04T00:00:00Z', false],
    ['', false],
    [20261204, false],
    [null, false],
  ])('%s → %s, like core’s protocolDate()', (value, expected) => {
    expect(isDateOnly(value)).toBe(expected);
    expect(protocolDate().safeParse(value).success).toBe(expected);
  });
});

describe('clampDateOnly', () => {
  it('keeps bounds inside MIN_DATE–MAX_DATE and falls back on invalid ones', () => {
    expect(clampDateOnly('2026-12-04', MIN_DATE)).toBe('2026-12-04');
    expect(clampDateOnly('0000-06-01', MIN_DATE)).toBe(MIN_DATE);
    expect(clampDateOnly(undefined, MAX_DATE)).toBe(MAX_DATE);
    expect(clampDateOnly('nope', MAX_DATE)).toBe(MAX_DATE);
  });
});

// Zones far east/west of UTC and ones whose DST change happens at midnight (Sao Paulo 2018,
// Santiago), where a naive local-midnight Date skips or repeats a day.
const ZONES = [
  'UTC',
  'America/Managua',
  'Asia/Tokyo',
  'Pacific/Kiritimati',
  'Pacific/Pago_Pago',
  'America/Sao_Paulo',
  'America/Santiago',
];

describe.each(ZONES)('in %s', (timeZone) => {
  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.TZ;
    process.env.TZ = timeZone;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });

  it('fromDateOnly → local midnight of that day, and toDateOnly round-trips every day of 2018–2026', () => {
    const start = Date.UTC(2018, 0, 1);
    for (let i = 0; i < 9 * 366; i++) {
      const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
      const local = fromDateOnly(day);
      expect(local, day).toBeDefined();
      expect(toDateOnly(local as Date), day).toBe(day);
    }
  });

  it('handles the protocol bounds (years 1 and 9999, not 1901)', () => {
    expect(fromDateOnly(MIN_DATE)?.getFullYear()).toBe(1);
    expect(toDateOnly(fromDateOnly(MIN_DATE) as Date)).toBe(MIN_DATE);
    expect(toDateOnly(fromDateOnly(MAX_DATE) as Date)).toBe(MAX_DATE);
    expect(fromDateOnly('2026-02-30')).toBeUndefined();
    expect(fromDateOnly(null)).toBeUndefined();
  });

  it('formats in UTC: the label does not depend on the runtime timezone', () => {
    expect(createDateOnlyFormatter()('2026-12-04')).toBe('Dec 4, 2026');
    expect(createDateOnlyFormatter('es')('2026-12-04')).toBe('4 dic 2026');
    expect(createDateOnlyFormatter('en-US', { dateStyle: 'full' })(MAX_DATE)).toBe(
      'Friday, December 31, 9999',
    );
    expect(dateOnlyToUtc('2026-12-04')?.toISOString()).toBe('2026-12-04T00:00:00.000Z');
  });
});
