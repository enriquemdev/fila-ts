/** Configurable page cap (docs/protocol.md §20.10): resource > module/panel > MAX_PER_PAGE. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { actionEnvelopeSchema } from '../protocol/actions.ts';
import { bulkRequestSchema, intId } from '../protocol/ids.ts';
import { HARD_MAX_PER_PAGE, MAX_BULK_IDS, MAX_PER_PAGE } from '../protocol/limits.ts';
import { parseListQuery } from '../protocol/query-string.ts';
import { defineResource, ResourceDefinitionError } from './define-resource.ts';
import { deriveWhitelist, resolveMaxPerPage } from './whitelist.ts';

function things(table: Record<string, unknown> = {}) {
  return defineResource('things', {
    model: 'Thing',
    schema: z.object({ id: z.number(), name: z.string() }),
    input: z.object({ name: z.string() }),
    table: { columns: [{ type: 'text', field: 'name' }], ...table },
  });
}

function issuesOf(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return [...error.issues];
    throw error;
  }
  return [];
}

const perPage = (whitelist: ReturnType<typeof deriveWhitelist>, value: number) =>
  parseListQuery(new URLSearchParams({ perPage: String(value) }), whitelist);

describe('page cap', () => {
  it('defaults to MAX_PER_PAGE', () => {
    const whitelist = deriveWhitelist(things());
    expect(whitelist.perPage.max).toBe(MAX_PER_PAGE);
    expect(perPage(whitelist, 100).ok).toBe(true);
    const over = perPage(whitelist, 101);
    expect(!over.ok && over.error.errors?.perPage).toEqual([
      'Must be an integer between 1 and 100',
    ]);
  });

  it('takes the module/panel cap, and the resource cap wins over it', () => {
    const module = deriveWhitelist(things(), undefined, { maxPerPage: 500 });
    expect(module.perPage.max).toBe(500);
    expect(perPage(module, 500).ok).toBe(true);
    expect(perPage(module, 501).ok).toBe(false);
    const own = deriveWhitelist(things({ maxPerPage: 250, perPageOptions: [50, 250] }), undefined, {
      maxPerPage: 500,
    });
    expect(own.perPage.max).toBe(250);
    expect(perPage(own, 251).ok).toBe(false);
    expect(resolveMaxPerPage(things({ maxPerPage: 20, perPageOptions: [20] }), 900)).toBe(20);
    expect(resolveMaxPerPage(things(), 900)).toBe(900);
    expect(resolveMaxPerPage(things())).toBe(MAX_PER_PAGE);
  });

  it('may lower the cap below the default', () => {
    const small = deriveWhitelist(things({ maxPerPage: 25, perPageOptions: [10, 25] }));
    expect(perPage(small, 26).ok).toBe(false);
  });

  it('checks options and the default against the effective cap', () => {
    const resource = things({ perPageOptions: [10, 500], defaultPerPage: 10 });
    expect(issuesOf(() => deriveWhitelist(resource))).toEqual([
      'table.perPageOptions 500 exceed the page cap 100 (set table.maxPerPage or the module/panel maxPerPage)',
    ]);
    expect(issuesOf(() => deriveWhitelist(resource, undefined, { maxPerPage: 500 }))).toEqual([]);
    expect(issuesOf(() => deriveWhitelist(things(), undefined, { maxPerPage: 0 }))).toEqual([
      `maxPerPage 0 must be an integer between 1 and ${HARD_MAX_PER_PAGE}`,
    ]);
    expect(
      issuesOf(() => deriveWhitelist(things(), undefined, { maxPerPage: HARD_MAX_PER_PAGE + 1 })),
    ).toHaveLength(1);
  });

  it('lets bulk envelopes follow the cap (a selection is one page at most)', () => {
    const ids = (n: number) => ({ ids: Array.from({ length: n }, (_, i) => i + 1) });
    expect(bulkRequestSchema(intId()).safeParse(ids(MAX_BULK_IDS + 1)).success).toBe(false);
    expect(bulkRequestSchema(intId(), { maxIds: 500 }).safeParse(ids(500)).success).toBe(true);
    const tooMany = bulkRequestSchema(intId(), { maxIds: 500 }).safeParse(ids(501));
    expect(tooMany.success).toBe(false);
    expect(tooMany.error?.issues[0]?.message).toBe('At most 500 records per bulk action');
    const action = actionEnvelopeSchema('bulk', intId(), { maxIds: 300 });
    expect(action.safeParse(ids(300)).success).toBe(true);
    expect(action.safeParse(ids(301)).success).toBe(false);
  });
});
