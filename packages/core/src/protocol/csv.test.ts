import { describe, expect, it } from 'vitest';
import {
  CSV_BOM,
  currencyFractionDigits,
  encodeCsvCell,
  encodeCsvRow,
  neutralizeFormula,
  quoteCsvField,
  roundDecimalString,
} from './csv.ts';

describe('CSV encoding (docs/protocol.md §20.4)', () => {
  it('quotes fields with quotes, commas, CR or LF and doubles inner quotes (RFC 4180)', () => {
    expect(quoteCsvField('plain')).toBe('plain');
    expect(quoteCsvField('a,b')).toBe('"a,b"');
    expect(quoteCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(quoteCsvField('line\nbreak')).toBe('"line\nbreak"');
    expect(quoteCsvField('cr\rhere')).toBe('"cr\rhere"');
    expect(quoteCsvField('crlf\r\n')).toBe('"crlf\r\n"');
    expect(quoteCsvField('"')).toBe('""""');
    expect(quoteCsvField('')).toBe('');
    // Spaces and semicolons need no quoting.
    expect(quoteCsvField(' padded ; x ')).toBe(' padded ; x ');
  });

  it('ends every row with CRLF and separates cells with commas', () => {
    expect(encodeCsvRow(['a', 'b,c', ''])).toBe('a,"b,c",\r\n');
    expect(encodeCsvRow([])).toBe('\r\n');
    expect(CSV_BOM).toBe('\uFEFF');
  });

  it.each([
    ['=1+1', "'=1+1"],
    ['=HYPERLINK("http://evil","x")', `"'=HYPERLINK(""http://evil"",""x"")"`],
    ['+cmd', "'+cmd"],
    ["-2+3+cmd|' /C calc'!A0", `'-2+3+cmd|' /C calc'!A0`],
    ['@SUM(A1:A2)', "'@SUM(A1:A2)"],
    ['\t=1', "'\t=1"],
    ['\r=1', `"'\r=1"`],
    ['-', "'-"],
    ['--1', "'--1"],
    ['- 1', "'- 1"],
    ['-1,5', `"'-1,5"`],
    // Full-width forms, which some spreadsheets fold to ASCII (review WP2.10 N4).
    ['\uFF1D1+1', "'\uFF1D1+1"],
    ['\uFF0Bcmd', "'\uFF0Bcmd"],
    ['\uFF0D2+3', "'\uFF0D2+3"],
    ['\uFF20SUM(A1)', "'\uFF20SUM(A1)"],
  ])('neutralizes the formula %j', (input, encoded) => {
    expect(encodeCsvCell(input)).toBe(encoded);
  });

  it.each(['-12.5', '-0', '-1', '-1e-7', '-3E+10', '42', '0.5'])(
    'keeps the number literal %j numeric',
    (value) => {
      expect(neutralizeFormula(value)).toBe(value);
    },
  );

  it('a cell without the guard is only quoted (formulaGuard: false, review WP2.10 M2)', () => {
    expect(encodeCsvCell('+1 801 555 0100', false)).toBe('+1 801 555 0100');
    expect(encodeCsvCell('=a,b', false)).toBe('"=a,b"');
    expect(encodeCsvRow(['+1', '+1'], [false])).toBe("+1,'+1\r\n");
  });

  it('leaves other text alone (a formula character inside is harmless)', () => {
    expect(neutralizeFormula('a=b')).toBe('a=b');
    expect(neutralizeFormula('user@example.com')).toBe('user@example.com');
    expect(neutralizeFormula(' =1')).toBe(' =1');
  });

  it('keeps unicode as is (UTF-8 is the writer’s job)', () => {
    expect(encodeCsvCell('Ñandú 🦤 日本')).toBe('Ñandú 🦤 日本');
    expect(encodeCsvCell('é,ü')).toBe('"é,ü"');
  });

  it.each([
    ['2.345', 2, '2.35'],
    ['2.344', 2, '2.34'],
    ['-2.345', 2, '-2.35'],
    ['9.995', 2, '10.00'],
    ['-0.004', 2, '0.00'],
    ['7', 2, '7.00'],
    ['0.5', 0, '1'],
    ['-0.5', 0, '-1'],
    ['123456789012345678901.123456789', 3, '123456789012345678901.123'],
    ['49.9', 2, '49.90'],
    ['not a number', 2, 'not a number'],
  ])('rounds the decimal %s to %i digits exactly', (value, digits, expected) => {
    expect(roundDecimalString(value, digits)).toBe(expected);
  });

  it('knows the fraction digits of currencies', () => {
    expect(currencyFractionDigits('EUR')).toBe(2);
    expect(currencyFractionDigits('JPY')).toBe(0);
    expect(currencyFractionDigits('BHD')).toBe(3);
    expect(currencyFractionDigits('nope!')).toBe(2);
  });
});
