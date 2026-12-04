import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { describeZodField } from '../resource/introspect.ts';
import { MAX_STRING_LENGTH } from './limits.ts';
import {
  decimalString,
  escapeLike,
  findNulPath,
  parseTemporal,
  protocolBoolean,
  protocolDate,
  protocolDateTime,
  protocolDecimal,
  protocolNumber,
  protocolString,
  splitSearchTerms,
} from './values.ts';

const accepts = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

describe('protocolString', () => {
  it.each([
    ['plain', 'hello', true],
    ['empty', '', true],
    ['max length', 'x'.repeat(MAX_STRING_LENGTH), true],
    ['too long', 'x'.repeat(MAX_STRING_LENGTH + 1), false],
    ['NUL', 'a\u0000b', false],
    ['other control chars', 'a\tb\n', true],
    ['emoji', '👋 ñ', true],
    ['number', 5, false],
  ])('%s', (_label, value, ok) => {
    expect(accepts(protocolString(), value)).toBe(ok);
  });

  it('takes a custom max and stays a chainable ZodString', () => {
    const name = protocolString({ max: 5 }).trim().min(2);
    expect(name.parse(' abc ')).toBe('abc');
    // Checks run in order: `max` applies to the raw input, before `.trim()`.
    expect(accepts(name, '  abc ')).toBe(false);
    expect(accepts(name, 'abcdef')).toBe(false);
    expect(accepts(name, 'a\u0000')).toBe(false);
  });
});

describe('protocolDate', () => {
  it.each([
    ['2026-11-01', true],
    ['2024-02-29', true],
    ['2026-02-29', false],
    ['2026-02-30', false],
    ['0001-01-01', true],
    ['0000-01-01', false],
    ['9999-12-31', true],
    ['10000-01-01', false],
    ['2026-1-1', false],
    ['2026-11-01T00:00:00Z', false],
    [' 2026-11-01', false],
    [20261101, false],
  ])('%j → %s', (value, ok) => {
    expect(accepts(protocolDate(), value)).toBe(ok);
  });
});

describe('protocolDateTime', () => {
  it.each([
    ['2026-11-01T10:00:00Z', true],
    ['2026-11-01T10:00:00.123Z', true],
    ['2026-11-01T10:00:00.123456789+01:00', true],
    ['2026-11-01T10:00:00-05:30', true],
    ['2026-11-01T10:00:00', false], // no offset
    ['2026-11-01T10:00Z', false], // no seconds
    ['2026-11-01 10:00:00Z', false],
    ['2026-11-01T10:00:00+0100', false],
    ['2026-11-01T24:00:00Z', false],
    ['2026-02-30T10:00:00Z', false],
    ['2026-11-01', false],
    ['0001-01-01T00:00:00Z', true],
    ['0001-01-01T00:30:00+01:00', false], // 0000-12-31 in UTC
    ['0000-06-01T00:00:00Z', false],
    ['9999-12-31T23:59:59.999Z', true],
    ['9999-12-31T23:00:00-02:00', false], // 10000-01-01 in UTC
  ])('%j → %s', (value, ok) => {
    expect(accepts(protocolDateTime(), value)).toBe(ok);
  });
});

describe('protocolNumber', () => {
  it.each([
    ['float', 1.5, 1.5],
    ['float', '1.5', 1.5],
    ['float', '-0.25', -0.25],
    ['float', '0', 0],
    ['float', 0, 0],
    ['float', '1e3', undefined],
    ['float', '0x10', undefined],
    ['float', ' 1', undefined],
    ['float', '+1', undefined],
    ['float', '01', undefined],
    ['float', '1.', undefined],
    ['float', '.5', undefined],
    ['float', '', undefined],
    ['float', 'NaN', undefined],
    ['float', Number.NaN, undefined],
    ['float', Number.POSITIVE_INFINITY, undefined],
    ['float', true, undefined],
    ['float', [1], undefined],
    ['int', 7, 7],
    ['int', '7', 7],
    ['int', 1.5, undefined],
    ['int', '1.5', undefined],
    ['int', 2_147_483_647, 2_147_483_647],
    ['int', 2_147_483_648, undefined],
    ['int', -2_147_483_648, -2_147_483_648],
    ['int', 3_000_000_000, undefined],
    ['bigint', 3_000_000_000, 3_000_000_000],
    ['bigint', Number.MAX_SAFE_INTEGER + 1, undefined],
  ] as const)('%s %j → %j', (kind, value, expected) => {
    const result = protocolNumber(kind).safeParse(value);
    expect(result.success ? result.data : undefined).toBe(expected);
  });
});

describe('protocolDecimal', () => {
  it.each([
    ['49.90', '49.9'],
    [49.9, '49.9'],
    ['12345678901234567890.12', '12345678901234567890.12'],
    ['0.10', '0.1'],
    ['10', '10'],
    ['10.000', '10'],
    ['-0', '0'],
    ['-0.0', '0'],
    ['-1.50', '-1.5'],
    [0, '0'],
    [1e19, '10000000000000000000'],
    [1e20, undefined], // 21 integer digits
    [1e21, undefined],
    ['1e3', undefined],
    ['01', undefined],
    ['+1', undefined],
    [' 1', undefined],
    ['1.', undefined],
    ['', undefined],
    [Number.NaN, undefined],
    [Number.POSITIVE_INFINITY, undefined],
    [true, undefined],
  ] as const)('%j → %j', (value, expected) => {
    const result = protocolDecimal().safeParse(value);
    expect(result.success ? result.data : undefined).toBe(expected);
  });
});

describe('protocolBoolean', () => {
  it.each([
    [true, true],
    [false, false],
    ['true', true],
    ['false', false],
    ['TRUE', undefined],
    ['1', undefined],
    [1, undefined],
    ['', undefined],
  ])('%j → %j', (value, expected) => {
    const result = protocolBoolean().safeParse(value);
    expect(result.success ? result.data : undefined).toBe(expected);
  });
});

describe('decimalString', () => {
  it('accepts numeric strings and is described as a decimal number', () => {
    expect(accepts(decimalString(), '49.9')).toBe(true);
    expect(accepts(decimalString(), '-3')).toBe(true);
    expect(accepts(decimalString(), '1e3')).toBe(false);
    expect(describeZodField(decimalString())).toEqual({
      type: 'number',
      numberKind: 'decimal',
      nullable: false,
    });
    expect(describeZodField(decimalString().nullable())).toMatchObject({
      type: 'number',
      nullable: true,
    });
  });
});

describe('escapeLike', () => {
  it.each([
    ['plain', 'plain'],
    ['100%', '100\\%'],
    ['a_b', 'a\\_b'],
    ['back\\slash', 'back\\\\slash'],
    ['%_\\', '\\%\\_\\\\'],
  ])('%j → %j', (value, expected) => {
    expect(escapeLike(value)).toBe(expected);
  });
});

describe('splitSearchTerms', () => {
  it.each([
    ['  ada   lovelace ', true, ['ada', 'lovelace']],
    ['Ada ada ADA', true, ['Ada']],
    ['ada lovelace', false, ['ada lovelace']],
    ['   ', true, []],
    ['', false, []],
    ['tab\tand\nnewline', true, ['tab', 'and', 'newline']],
  ] as const)('%j (split %s)', (value, split, expected) => {
    expect(splitSearchTerms(value, split)).toEqual(expected);
  });
});

describe('parseTemporal', () => {
  it('turns a date into the whole UTC day', () => {
    expect(parseTemporal('2026-11-01')).toEqual({
      kind: 'day',
      start: new Date('2026-11-01T00:00:00.000Z'),
      end: new Date('2026-11-02T00:00:00.000Z'),
    });
  });

  it('turns a date-time into an instant', () => {
    expect(parseTemporal('2026-11-01T10:00:00.000Z')).toEqual({
      kind: 'instant',
      at: new Date('2026-11-01T10:00:00.000Z'),
    });
  });

  it('handles the last day of the range', () => {
    const value = parseTemporal('9999-12-31');
    expect(value.kind === 'day' && value.end.toISOString()).toBe('+010000-01-01T00:00:00.000Z');
  });
});

describe('findNulPath', () => {
  it.each([
    [{ name: 'ok', tags: ['a', 'b'] }, undefined],
    [{ name: 'a\u0000' }, ['name']],
    [{ items: [{ note: 'x' }, { note: '\u0000' }] }, ['items', 1, 'note']],
    [{ 'bad\u0000key': 1 }, ['bad\u0000key']],
    ['\u0000', []],
    [42, undefined],
    [null, undefined],
  ])('%j → %j', (value, expected) => {
    expect(findNulPath(value)).toEqual(expected);
  });

  it('fails closed beyond maxDepth instead of recursing forever', () => {
    let deep: unknown = 'clean';
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(findNulPath(deep)).toHaveLength(32);
    expect(findNulPath(deep, 200)).toBeUndefined();
  });
});
