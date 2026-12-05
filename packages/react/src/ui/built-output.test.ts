// Built-output smoke test (WP1.4 review I8): the other tests import `src/`; this one builds the
// package with tsdown (into a temp dir, so it never races `turbo build` over `dist/`) and checks
// what a host actually consumes from npm:
// - every `"use client"` module keeps its directive in the output (rolldown drops it when bundling);
// - a host whose stylesheet adds `@import "@fila-ts/react/styles.css"` gets the package's Tailwind
//   classes from `dist/` alone (`src/` absent), the same rules it would get from the sources.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const pkg = join(import.meta.dirname, '../..');
const require = createRequire(import.meta.url);
let tmp: string;
let out: string;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

const TOKENS = [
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
  'border',
  'input',
  'ring',
  'sidebar',
  'sidebar-foreground',
  'sidebar-primary',
  'sidebar-primary-foreground',
  'sidebar-accent',
  'sidebar-accent-foreground',
  'sidebar-border',
  'sidebar-ring',
];
const HOST_THEME = `@theme inline {
${TOKENS.map((t) => `  --color-${t}: var(--${t});`).join('\n')}
  --font-heading: var(--font-sans);
  --radius-lg: var(--radius);
}
`;

const USE_CLIENT = /^\s*(['"])use client\1;?/;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'fila-react-built-'));
  out = join(tmp, 'dist');
  const result = spawnSync('pnpm', ['exec', 'tsdown', '--out-dir', out, '--no-dts'], {
    cwd: pkg,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`tsdown failed:\n${result.stdout}\n${result.stderr}`);
}, 60_000);

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

/** Calls of React APIs that only exist in client components (they break under `react-server`). */
const CLIENT_API =
  /(?<![\w.])(?:React\.)?(useState|useReducer|useEffect|useLayoutEffect|useRef|useContext|createContext|useSyncExternalStore|useTransition|useDeferredValue|useImperativeHandle)\s*[(<]/;

describe('built output (tsdown)', () => {
  it('declares "use client" in every module that calls a client-only React API (review I6)', () => {
    const missing = walk(join(pkg, 'src'))
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => {
        const source = readFileSync(f, 'utf8');
        const code = source
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
          .join('\n');
        return CLIENT_API.test(code) && !USE_CLIENT.test(source);
      })
      .map((f) => relative(pkg, f));
    expect(missing).toEqual([]);
  });

  it('keeps "use client" on exactly the modules that declare it', () => {
    const sources = walk(join(pkg, 'src')).filter(
      (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
    );
    const client = sources.filter((f) => USE_CLIENT.test(readFileSync(f, 'utf8')));
    expect(client.length).toBeGreaterThan(30);

    const mismatches: string[] = [];
    for (const source of sources) {
      const built = join(out, relative(join(pkg, 'src'), source).replace(/\.tsx?$/, '.js'));
      let code: string;
      try {
        code = readFileSync(built, 'utf8');
      } catch {
        continue; // type-only modules emit no JS
      }
      if (USE_CLIENT.test(code) !== client.includes(source)) mismatches.push(relative(pkg, built));
    }
    expect(mismatches).toEqual([]);
    expect(USE_CLIENT.test(readFileSync(join(out, 'index.js'), 'utf8'))).toBe(false);
    expect(USE_CLIENT.test(readFileSync(join(out, 'ui/sidebar.js'), 'utf8'))).toBe(true);
  });

  /** A host app with the package in node_modules holding only `folder` (`dist` or `src`). */
  async function hostUtilities(folder: 'dist' | 'src') {
    const host = join(tmp, `host-${folder}`);
    const installed = join(host, 'node_modules/@fila-ts/react');
    mkdirSync(installed, { recursive: true });
    cpSync(join(pkg, 'package.json'), join(installed, 'package.json'));
    cpSync(join(pkg, 'styles.css'), join(installed, 'styles.css'));
    cpSync(folder === 'dist' ? out : join(pkg, 'src'), join(installed, folder), {
      recursive: true,
      filter: (f) => !/\.test\.tsx?$/.test(f),
    });
    const tailwind = dirname(require.resolve('tailwindcss/package.json'));
    symlinkSync(tailwind, join(host, 'node_modules/tailwindcss'), 'dir');
    // `source(none)`: scan only what the package's styles.css declares with @source. The theme
    // mapping is the one `shadcn init` writes (README "Theme tokens").
    const css = `@import "tailwindcss" source(none);\n@import "@fila-ts/react/styles.css";\n${HOST_THEME}`;
    writeFileSync(join(host, 'globals.css'), css);

    const compiler = await compile(css, { base: host, onDependency: () => {} });
    const scanner = new Scanner({ sources: compiler.sources });
    const candidates = scanner.scan();
    const generated = compiler.build(candidates);
    // The utility selectors generated (one per rule), e.g. `.data-empty\:text-muted-foreground`.
    const selectors = new Set(
      [...generated.matchAll(/^\s*(\.[^\s{,]+)[^{]*\{/gm)].flatMap(([, selector]) =>
        selector ? [selector] : [],
      ),
    );
    return { sources: compiler.sources, selectors };
  }

  it('a host consuming dist/ (no src/) gets the package classes through @source', async () => {
    const fromDist = await hostUtilities('dist');
    expect(fromDist.sources.map((s) => s.pattern).length).toBeGreaterThan(0);
    for (const selector of [
      '.w-\\(--sidebar-width\\)',
      '.data-empty\\:text-muted-foreground',
      '.font-heading',
      '.bg-sidebar',
    ]) {
      expect(
        [...fromDist.selectors].some((s) => s.startsWith(selector)),
        selector,
      ).toBe(true);
    }
    expect(fromDist.selectors.size).toBeGreaterThan(500);

    // Same rules as from the sources, except utilities that only appear in source comments.
    const fromSrc = await hostUtilities('src');
    const missing = [...fromSrc.selectors].filter((s) => !fromDist.selectors.has(s));
    expect(missing.filter((s) => s !== '.container')).toEqual([]);
  }, 60_000);
});
