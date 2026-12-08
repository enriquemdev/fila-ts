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
import { COLOR_TOKENS } from '../../scripts/fila-tokens.mjs';

const pkg = join(import.meta.dirname, '../..');
const require = createRequire(import.meta.url);
let tmp: string;
let out: string;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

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
  const hosts = new Map<string, ReturnType<typeof buildHost>>();
  const hostUtilities = (folder: 'dist' | 'src') => {
    let host = hosts.get(folder);
    if (!host) {
      host = buildHost(folder);
      hosts.set(folder, host);
    }
    return host;
  };
  async function buildHost(folder: 'dist' | 'src') {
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
    // `source(none)`: scan only what the package's styles.css declares with @source. No host theme:
    // the package's own theme keys (`--color-fila-*`…) generate its utilities (WP2.11).
    const css = `@import "tailwindcss" source(none);\n@import "@fila-ts/react/styles.css";\n`;
    writeFileSync(join(host, 'globals.css'), css);

    const compiler = await compile(css, { base: host, onDependency: () => {} });
    const scanner = new Scanner({ sources: compiler.sources });
    const candidates = scanner.scan();
    const generated = compiler.build(candidates);
    // The utility selectors generated (one per rule), e.g. `.data-empty\:text-fila-muted-foreground`.
    const selectors = new Set(
      [...generated.matchAll(/^\s*(\.[^\s{,]+)[^{]*\{/gm)].flatMap(([, selector]) =>
        selector ? [selector] : [],
      ),
    );
    return { sources: compiler.sources, selectors, css: generated };
  }

  it('a host consuming dist/ (no src/) gets the package classes through @source', async () => {
    const fromDist = await hostUtilities('dist');
    expect(fromDist.sources.map((s) => s.pattern).length).toBeGreaterThan(0);
    for (const selector of [
      '.w-\\(--sidebar-width\\)',
      '.data-empty\\:text-fila-muted-foreground',
      '.font-fila-heading',
      '.bg-fila-sidebar',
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
  it('reads only --fila-* tokens and scopes every rule of its own (WP2.11)', async () => {
    const { css } = await hostUtilities('dist');
    // Utilities read the namespaced tokens where they apply (`@theme inline`).
    expect(css).toMatch(/\.bg-fila-primary\s*\{\s*background-color:\s*var\(--fila-primary\);/);
    expect(css).toMatch(/\.rounded-fila-lg\s*\{\s*border-radius:\s*var\(--fila-radius\);/);
    // No read of a host's shadcn token (`--primary`, `--muted`, `--radius`, `--sidebar-border`…).
    const shadcn = new RegExp(
      `var\\(--(?:${COLOR_TOKENS.join('|')}|radius(?:-(?:sm|md|lg|xl|2xl|3xl|4xl))?|font-heading)\\)`,
      'g',
    );
    expect(css.match(shadcn) ?? []).toEqual([]);

    // styles.css alone (Tailwind's own preflight and utilities aside): tokens only on `:root`/`.dark`
    // (zero specificity), every other selector inside `[data-fila-scope]`/`[data-fila-density]`.
    const own = readFileSync(join(pkg, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...own.matchAll(/(?:^|[;{}])\s*([^;{}@]+?)\s*\{/g)]
      .map(([, selector]) => selector?.replace(/\s+/g, ' ').trim() ?? '')
      .filter((selector) => selector !== '' && !selector.startsWith('--'));
    expect(selectors.length).toBeGreaterThan(10);
    const unscoped = selectors
      .flatMap((selector) => selector.split(/,(?![^(]*\))/).map((part) => part.trim()))
      .filter(
        (part) =>
          part !== ':where(:root)' &&
          part !== ':where(.dark)' &&
          !/^\[data-fila-(scope|density)/.test(part),
      );
    expect(unscoped).toEqual([]);
  }, 60_000);
});
