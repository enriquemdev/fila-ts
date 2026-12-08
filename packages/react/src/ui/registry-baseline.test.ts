import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Guards for the shadcn upgrade path (WP1.4 review I7): every primitive has a registry baseline,
// and no unresolved registry style marker (`cn-*`) leaks into the package.
const pkg = join(import.meta.dirname, '../..');
const uiDir = join(pkg, 'src/ui');
const manifest = JSON.parse(readFileSync(join(pkg, 'registry-baseline/manifest.json'), 'utf8')) as {
  style: string;
  items: Record<string, string[]>;
};
const sources = readdirSync(uiDir).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));

/** fila-ts' own modules in src/ui (not from the registry). */
const OWN = new Set(['date-only.ts', 'date-picker.tsx', 'portal-container.ts']);

/** Markers the CLI drops or leaves inert (no CSS targets them in the host); kept as in upstream. */
const INERT_MARKERS = [
  /^cn-menu-target$/,
  /^cn-menu-translucent$/,
  /^cn-calendar-[\w-]+$/,
  /^cn-toast$/,
];

/** A module's source without comment lines (the `// fila-ts:` notes name the markers). */
const code = (file: string) =>
  readFileSync(join(uiDir, file), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
    .join('\n');

describe('registry baseline', () => {
  it('has a baseline item for every primitive module, and every mapped file exists', () => {
    const mapped = new Set(Object.values(manifest.items).flat());
    const unmapped = sources.filter((f) => !OWN.has(f) && !mapped.has(`src/ui/${f}`));
    expect(unmapped).toEqual([]);
    for (const [name, files] of Object.entries(manifest.items)) {
      const item = readFileSync(
        join(pkg, 'registry-baseline', manifest.style, `${name}.json`),
        'utf8',
      );
      expect(JSON.parse(item).name).toBe(name);
      for (const file of files) expect(sources).toContain(file.replace('src/ui/', ''));
    }
  });

  it('leaves no unresolved cn-* style marker outside the inert allowlist', () => {
    const leaks = sources.flatMap((file) =>
      [...code(file).matchAll(/(?<![\w-])cn-[a-z][\w-]*/g)]
        .map(([marker]) => marker)
        .filter((marker) => !INERT_MARKERS.some((re) => re.test(marker)))
        .map((marker) => `${file}: ${marker}`),
    );
    expect(leaks).toEqual([]);
  });
});
