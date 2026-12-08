/**
 * CSV encoding of the export (docs/protocol.md §20.4): RFC 4180 quoting, CRLF line endings, an
 * optional UTF-8 BOM, and OWASP's CSV-injection neutralization. Pure string functions, shared by the
 * server (which writes the file) and tests; no I/O.
 */

/** UTF-8 byte order mark: Excel only reads a CSV as UTF-8 when the file starts with it. */
export const CSV_BOM = '\uFEFF';
/** Line ending of every row, the header and the last one included (RFC 4180). */
export const CSV_EOL = '\r\n';
/** Field separator. */
export const CSV_DELIMITER = ',';

/** A cell that is exactly a decimal number literal: it cannot carry a formula (`-12.5`, `1e-7`). */
const NUMERIC_LITERAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/**
 * First characters a spreadsheet may read as the start of a formula (OWASP CSV Injection), and their
 * full-width forms (`＝＋－＠`), which some spreadsheets fold to ASCII on input.
 */
const FORMULA_TRIGGERS: ReadonlySet<string> = new Set([
  '=',
  '+',
  '-',
  '@',
  '\t',
  '\r',
  '\uFF1D',
  '\uFF0B',
  '\uFF0D',
  '\uFF20',
]);

/**
 * Neutralizes a cell that a spreadsheet could evaluate as a formula (`=HYPERLINK(…)`, `@SUM(…)`,
 * `+cmd|' /C calc'!A0`): when it starts with `=`, `+`, `-`, `@` (or their full-width forms), a tab
 * or a CR, it gets a leading `'`. A cell that is a plain decimal number literal is kept (a negative
 * amount stays a number); nothing else is changed.
 *
 * The `'` is **visible**: typed into a cell it is Excel's text prefix, but in an opened CSV Excel,
 * LibreOffice and Numbers show it as part of the value (`'+1 801 555 0100`). That is the price of
 * never evaluating the cell; a column of values validated on write may opt out (`formulaGuard:
 * false` on an export column, docs/protocol.md §20.4).
 */
export function neutralizeFormula(text: string): string {
  if (text === '' || !FORMULA_TRIGGERS.has(text.charAt(0))) return text;
  return NUMERIC_LITERAL.test(text) ? text : `'${text}`;
}

/** RFC 4180: a field with `"`, `,`, CR or LF goes between double quotes, with its `"` doubled. */
export function quoteCsvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** One cell as written to the file: neutralized (unless `guard` is `false`), then quoted. */
export function encodeCsvCell(text: string, guard = true): string {
  return quoteCsvField(guard ? neutralizeFormula(text) : text);
}

/**
 * One row (or the header) with its CRLF. `guards[i] === false` writes cell `i` without the formula
 * guard (still quoted); every other cell is neutralized.
 */
export function encodeCsvRow(cells: readonly string[], guards?: readonly boolean[]): string {
  return `${cells.map((cell, i) => encodeCsvCell(cell, guards?.[i] !== false)).join(CSV_DELIMITER)}${CSV_EOL}`;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * Rounds a decimal string to `digits` fraction digits **exactly** (string arithmetic, never through
 * a JS `number`), half away from zero, and pads with zeros: `("2.345", 2)` → `"2.35"`,
 * `("-0.004", 2)` → `"0.00"`, `("7", 2)` → `"7.00"`. A value that is not a plain decimal is
 * returned unchanged.
 */
export function roundDecimalString(value: string, digits: number): string {
  const match = DECIMAL.exec(value);
  if (!match || !Number.isInteger(digits) || digits < 0 || digits > 20) return value;
  const negative = match[1] === '-';
  const integer = match[2] ?? '0';
  const fraction = match[3] ?? '';
  let kept = (integer + fraction.slice(0, digits).padEnd(digits, '0')).split('').map(Number);
  if (Number(fraction.charAt(digits) || '0') >= 5) {
    let index = kept.length - 1;
    while (index >= 0) {
      const next = (kept[index] ?? 0) + 1;
      if (next < 10) {
        kept[index] = next;
        break;
      }
      kept[index] = 0;
      index--;
    }
    if (index < 0) kept = [1, ...kept];
  }
  const all = kept.join('');
  const intPart = (all.slice(0, all.length - digits) || '0').replace(/^0+(?=\d)/, '');
  const fracPart = all.slice(all.length - digits);
  const text = digits > 0 ? `${intPart}.${fracPart}` : intPart;
  return negative && /[1-9]/.test(text) ? `-${text}` : text;
}

/** Fraction digits of an ISO 4217 currency (`EUR` 2, `JPY` 0); 2 when `Intl` does not know it. */
export function currencyFractionDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}
