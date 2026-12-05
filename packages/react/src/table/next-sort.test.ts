import { describe, expect, it } from 'vitest';
import { nextSort } from './table-query.ts';

describe('nextSort at the default sort', () => {
  const defaults = [{ field: 'createdAt', order: 'desc' as const }];

  it('a default desc column cycles asc → default in two clicks, with no dead third click (review WP1.5 I5)', () => {
    const asc = nextSort('createdAt', [], defaults);
    expect(asc).toEqual([{ field: 'createdAt', order: 'asc' }]);
    // Back to desc is the default: no explicit sort (so no `?sort=-createdAt` and no extra request).
    expect(nextSort('createdAt', asc, defaults)).toEqual([]);
    // A hand-written `?sort=-createdAt` (equal to the default) behaves like no sort.
    expect(nextSort('createdAt', defaults, defaults)).toEqual([
      { field: 'createdAt', order: 'asc' },
    ]);
  });

  it('an ascending default column still cycles in two clicks', () => {
    const byName = [{ field: 'name', order: 'asc' as const }];
    const desc = nextSort('name', [], byName);
    expect(desc).toEqual([{ field: 'name', order: 'desc' }]);
    expect(nextSort('name', desc, byName)).toEqual([]);
  });
});
