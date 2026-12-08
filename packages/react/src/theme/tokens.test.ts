import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findUnnamespacedTokens, namespaceTokens } from '../../scripts/fila-tokens.mjs';

const pkg = join(import.meta.dirname, '../..');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

describe('namespaced tokens (WP2.11)', () => {
  it('rewrites shadcn token classes and var() references', () => {
    expect(
      namespaceTokens(
        "cn('bg-primary/80 text-primary-foreground hover:bg-muted dark:border-input ring-offset-background [&_svg]:text-muted-foreground')",
      ),
    ).toBe(
      "cn('bg-fila-primary/80 text-fila-primary-foreground hover:bg-fila-muted dark:border-fila-input ring-offset-fila-background [&_svg]:text-fila-muted-foreground')",
    );
    expect(namespaceTokens('rounded-lg rounded-t-xl rounded-xs rounded font-heading')).toBe(
      'rounded-fila-lg rounded-t-fila-xl rounded-xs rounded font-fila-heading',
    );
    expect(
      namespaceTokens(
        'bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] rounded-[min(var(--radius-md),10px)] var(--radius)',
      ),
    ).toBe(
      'bg-[color-mix(in_oklch,var(--fila-secondary),var(--fila-foreground)_5%)] rounded-[min(calc(var(--fila-radius)*0.8),10px)] var(--fila-radius)',
    );
    // Not tokens: other utilities, other variables, already namespaced classes.
    for (const untouched of [
      'text-sm border border-b-2 ring-3 bg-black/10 text-white',
      'w-(--sidebar-width) var(--sidebar-width) var(--available-height)',
      'bg-fila-primary text-fila-muted-foreground rounded-fila-md',
      'data-[slot=input-group]:border-0 is-primary bg-primary-500',
    ]) {
      expect(namespaceTokens(untouched)).toBe(untouched);
    }
  });

  it('leaves no un-namespaced token in the package sources', () => {
    const leaks = walk(join(pkg, 'src'))
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .flatMap((file) =>
        findUnnamespacedTokens(readFileSync(file, 'utf8')).map(
          (token) => `${relative(pkg, file)}: ${token}`,
        ),
      );
    // Fix with `node scripts/fila-tokens.mjs` (rewrites src/ in place).
    expect(leaks).toEqual([]);
  });
});
