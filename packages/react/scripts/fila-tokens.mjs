#!/usr/bin/env node
// Namespaced design tokens (WP2.11): the package's classes read `--fila-*` tokens through its own
// Tailwind theme keys (`bg-fila-primary`, `rounded-fila-lg`, `font-fila-heading`; styles.css), never
// the host's shadcn tokens (`--primary`, `--muted`, `--radius`…), which a host may define with other
// meanings. `namespaceTokens` rewrites shadcn class names and `var(--token)` references; the
// registry script applies it to upstream code, so `registry:local` only shows our own edits.
//
//   node scripts/fila-tokens.mjs           rewrite src/**/*.{ts,tsx} in place
//   node scripts/fila-tokens.mjs --check   list un-namespaced tokens; exit 1 if any (CI, merges)
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** shadcn color tokens (theme `--color-*` keys) the primitives use. */
export const COLOR_TOKENS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'border',
  'input',
  'ring',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'sidebar',
  'sidebar-foreground',
  'sidebar-primary',
  'sidebar-primary-foreground',
  'sidebar-accent',
  'sidebar-accent-foreground',
  'sidebar-border',
  'sidebar-ring',
];

/** shadcn radius scale: `--radius-<size>` = `--radius` × factor. */
export const RADIUS_FACTORS = {
  sm: '0.6',
  md: '0.8',
  lg: '1',
  xl: '1.4',
  '2xl': '1.8',
  '3xl': '2.2',
  '4xl': '2.6',
};

/** Tailwind utilities that take a color. */
const COLOR_UTILITIES = [
  'bg',
  'text',
  'border',
  'border-x',
  'border-y',
  'border-t',
  'border-r',
  'border-b',
  'border-l',
  'border-s',
  'border-e',
  'ring',
  'ring-offset',
  'inset-ring',
  'outline',
  'fill',
  'stroke',
  'from',
  'via',
  'to',
  'decoration',
  'divide',
  'placeholder',
  'caret',
  'shadow',
  'inset-shadow',
];

const alternation = (items) =>
  [...items]
    .sort((a, b) => b.length - a.length)
    .map((item) => item.replaceAll('-', '\\-'))
    .join('|');

const TOKENS = alternation(COLOR_TOKENS);
const SIZES = alternation(Object.keys(RADIUS_FACTORS));
const RADIUS_SIDES = '(?:-(?:tl|tr|br|bl|ss|se|es|ee|t|r|b|l|s|e))?';

// Class boundaries: not preceded/followed by a word character or `-` (variants end in `:`).
const colorClass = () =>
  new RegExp(`(?<![\\w-])(${alternation(COLOR_UTILITIES)})-(${TOKENS})(?![\\w-])`, 'g');
const radiusClass = () =>
  new RegExp(`(?<![\\w-])(rounded${RADIUS_SIDES})-(${SIZES})(?![\\w-])`, 'g');
const fontClass = () => /(?<![\w-])font-heading(?![\w-])/g;
const colorVar = () => new RegExp(`var\\(--(${TOKENS})\\)`, 'g');
const radiusVar = () => new RegExp(`var\\(--radius(?:-(${SIZES}))?\\)`, 'g');
const fontVar = () => /var\(--font-heading\)/g;

/** Rewrites shadcn token classes and `var(--token)` references to fila's namespaced ones. */
export function namespaceTokens(source) {
  return source
    .replace(colorClass(), '$1-fila-$2')
    .replace(radiusClass(), '$1-fila-$2')
    .replace(fontClass(), 'font-fila-heading')
    .replace(colorVar(), 'var(--fila-$1)')
    .replace(radiusVar(), (_, size) =>
      size === undefined || RADIUS_FACTORS[size] === '1'
        ? 'var(--fila-radius)'
        : `calc(var(--fila-radius)*${RADIUS_FACTORS[size]})`,
    )
    .replace(fontVar(), 'var(--fila-font-heading)');
}

/** Un-namespaced token references left in a source (empty when clean). */
export function findUnnamespacedTokens(source) {
  return [colorClass(), radiusClass(), fontClass(), colorVar(), radiusVar(), fontVar()].flatMap(
    (re) => [...source.matchAll(re)].map(([match]) => match),
  );
}

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    // Tests quote the old names on purpose (fixtures of the rewrite and of the built-CSS check).
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const check = process.argv.includes('--check');
  let found = 0;
  for (const file of sourceFiles(join(pkg, 'src'))) {
    const source = readFileSync(file, 'utf8');
    if (check) {
      for (const match of findUnnamespacedTokens(source)) {
        found += 1;
        console.log(`${relative(pkg, file)}: ${match}`);
      }
    } else {
      const next = namespaceTokens(source);
      if (next !== source) {
        writeFileSync(file, next);
        console.log(`rewrote ${relative(pkg, file)}`);
      }
    }
  }
  if (check && found > 0) {
    console.error(`\n${found} un-namespaced token(s). Run: node scripts/fila-tokens.mjs`);
    process.exitCode = 1;
  }
}
