import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { issues } from '../test/fixtures-f2.ts';
import {
  ABILITIES_KEY,
  abilityChecker,
  canWriteField,
  checkAbility,
  evaluateRecordAbilities,
  evaluateResourceAbilities,
  getRecordAbilities,
  type ResourcePolicy,
  recordAbilitiesSchema,
  resourceAbilitiesSchema,
} from './abilities.ts';

interface User {
  readonly id: number;
  readonly role: 'admin' | 'agent' | 'viewer';
}
type Policy = ResourcePolicy<typeof issues, User>;

const admin: User = { id: 1, role: 'admin' };
const agent: User = { id: 2, role: 'agent' };
const viewer: User = { id: 3, role: 'viewer' };

const open = {
  id: 10,
  title: 'Broken',
  status: 'open',
  priority: 1,
  reason: null,
  assigneeId: 2,
  deletedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
} as const;
const closed = { ...open, id: 11, status: 'closed' } as const;

const policy: Policy = {
  before: (user) => (user.role === 'admin' ? true : undefined),
  viewAny: () => true,
  create: (user) => user.role === 'agent',
  view: () => true,
  update: (user, issue) => user.role === 'agent' && issue.status !== 'closed',
  delete: () => false,
  actions: {
    // Row action: `issue` is non-optional.
    close: (user, issue) => user.role === 'agent' && issue.assigneeId === user.id,
    // Header action: user only.
    importCsv: (user) => user.role === 'agent',
    // Bulk action: split gate (`any`) and per-record (`record`) rules.
    assignToMe: {
      any: (user) => user.role === 'agent',
      record: (user, issue) => user.role === 'agent' && issue.status !== 'closed',
    },
  },
  fields: { priority: (user) => user.role !== 'viewer' },
};

describe('checkAbility', () => {
  it('lets `before` decide first, then the rule', async () => {
    expect(await checkAbility(policy, admin, 'delete', open)).toBe(true);
    expect(await checkAbility(policy, agent, 'delete', open)).toBe(false);
    expect(await checkAbility(policy, agent, 'update', open)).toBe(true);
    expect(await checkAbility(policy, agent, 'update', closed)).toBe(false);
  });

  it('fails closed when policy exists and a rule is missing, allows without policy unless strict, and keeps fields opt-in (I1)', async () => {
    // Policy present, operation/action rule missing -> DENY even when strict is false.
    expect(await checkAbility(policy, agent, 'deleteAny')).toBe(false);
    expect(await checkAbility(policy, agent, 'deleteAny', undefined, { strict: true })).toBe(false);
    expect(await checkAbility(policy, agent, 'action.reopen', open)).toBe(false);
    expect(await checkAbility(policy, agent, 'action.reopen', open, { strict: true })).toBe(false);
    // `before: () => true` still grants missing operations on a policy.
    expect(await checkAbility(policy, admin, 'deleteAny')).toBe(true);
    expect(await checkAbility(policy, admin, 'action.reopen', open)).toBe(true);
    // `policy.fields` is opt-in everywhere: missing field rule is always writable, even in strict mode or without policy.
    expect(await checkAbility(policy, agent, 'field.title', open)).toBe(true);
    expect(await checkAbility(policy, agent, 'field.title', open, { strict: true })).toBe(true);
    expect(await checkAbility(undefined, agent, 'field.title')).toBe(true);
    expect(await checkAbility(undefined, agent, 'field.title', open, { strict: true })).toBe(true);
    // No policy on resource: allow unless strictPolicies: true.
    expect(await checkAbility(undefined, agent, 'create')).toBe(true);
    expect(await checkAbility(undefined, agent, 'action.close', open)).toBe(true);
    expect(await checkAbility(undefined, agent, 'create', undefined, { strict: true })).toBe(false);
    expect(await checkAbility(undefined, agent, 'action.close', open, { strict: true })).toBe(
      false,
    );
  });

  it('checks actions by kind (header, row, bulk function and bulk { any, record }) and fields by name (B2)', async () => {
    // Header
    expect(await checkAbility(policy, agent, 'action.importCsv')).toBe(true);
    expect(await checkAbility(policy, viewer, 'action.importCsv')).toBe(false);
    // Row
    expect(await checkAbility(policy, agent, 'action.close', open)).toBe(true);
    expect(await checkAbility(policy, agent, 'action.close', { ...open, assigneeId: 9 })).toBe(
      false,
    );
    // Bulk `{ any, record }`
    expect(await checkAbility(policy, agent, 'action.assignToMe')).toBe(true);
    expect(await checkAbility(policy, viewer, 'action.assignToMe')).toBe(false);
    expect(await checkAbility(policy, agent, 'action.assignToMe', open)).toBe(true);
    expect(await checkAbility(policy, agent, 'action.assignToMe', closed)).toBe(false);
    // Bulk simple function form `(user) => boolean`
    const simpleBulk: Policy = {
      actions: { assignToMe: (user) => user.role === 'agent' },
    };
    expect(await checkAbility(simpleBulk, agent, 'action.assignToMe')).toBe(true);
    expect(await checkAbility(simpleBulk, agent, 'action.assignToMe', closed)).toBe(true);
    expect(await checkAbility(simpleBulk, viewer, 'action.assignToMe')).toBe(false);
    // Malformed bulk object missing `any` or `record` fails closed.
    const incompleteBulk = {
      actions: { assignToMe: { record: () => true } },
    } as unknown as Policy;
    expect(await checkAbility(incompleteBulk, agent, 'action.assignToMe')).toBe(false);
    expect(await checkAbility(incompleteBulk, agent, 'action.assignToMe', open)).toBe(true);
    // Field
    expect(await checkAbility(policy, viewer, 'field.priority')).toBe(false);
  });

  it('only allows `=== true`, never reads inherited rules, and never calls `before` twice (N2)', async () => {
    const loose = { update: () => 'yes', actions: {} } as unknown as Policy;
    expect(await checkAbility(loose, agent, 'update', open)).toBe(false);
    expect(await checkAbility(loose, agent, 'action.toString', open, { strict: false })).toBe(
      false,
    );
    expect(await checkAbility(loose, agent, 'action.toString', open, { strict: true })).toBe(false);
    const odd = { before: () => 'maybe' } as unknown as Policy;
    expect(await checkAbility(odd, agent, 'view', open)).toBe(false);
    // N2: check = 'before' must not invoke policy.before a second time.
    const beforeSpy = vi.fn(() => undefined);
    const spyPolicy = { before: beforeSpy } as unknown as Policy;
    expect(await checkAbility(spyPolicy, agent, 'before' as never)).toBe(false);
    expect(beforeSpy).toHaveBeenCalledTimes(1);
    expect(await checkAbility(undefined, agent, 'before' as never)).toBe(false);
  });

  it('awaits async rules and propagates their errors', async () => {
    const asyncPolicy: Policy = {
      view: async () => true,
      update: async () => {
        throw new Error('db down');
      },
    };
    expect(await checkAbility(asyncPolicy, agent, 'view', open)).toBe(true);
    await expect(checkAbility(asyncPolicy, agent, 'update', open)).rejects.toThrow('db down');
  });

  it('discriminates policy.actions signatures by kind at compile time (B2)', () => {
    const typed: Policy = {
      actions: {
        // Header: user only (2nd argument rejected).
        // @ts-expect-error header action policy takes only (user)
        importCsv: (_user, _extra) => true,
        // Row: record is guaranteed (not undefined).
        close: (user, issue) => {
          expectTypeOf(issue.status).toEqualTypeOf<'open' | 'pending' | 'closed'>();
          return user.id === issue.assigneeId;
        },
        // Bulk: function(user) or { any, record } — 2-arg function rejected.
        // @ts-expect-error bulk action policy takes (user) or { any, record }
        assignToMe: (_user, _issue) => true,
      },
    };
    expect(typed.actions).toBeDefined();
  });
});

describe('evaluateResourceAbilities / evaluateRecordAbilities', () => {
  it('builds GET /_me abilities: fail closed for missing rules, evaluates header visible with `can`, skips bulk visible (B2, I1)', async () => {
    const visibleCalls: string[] = [];
    const abilities = await evaluateResourceAbilities(policy, agent, {
      softDeletes: true,
      headerActions: ['importCsv'],
      bulkActions: ['assignToMe'],
      isActionVisible: (name, can) => {
        visibleCalls.push(name);
        // Built-in `create` is already evaluated before `isActionVisible` runs!
        return name === 'importCsv' && can('create');
      },
    });
    expect(visibleCalls).toEqual(['importCsv']);
    expect(abilities).toEqual({
      viewAny: true,
      create: true,
      deleteAny: false,
      restoreAny: false,
      forceDeleteAny: false,
      actions: { importCsv: true, assignToMe: true },
      fields: { priority: true },
    });
    expect(resourceAbilitiesSchema.safeParse(abilities).success).toBe(true);

    // When `create` is false (viewer) or header `visible` returns false, header action is false.
    const viewerAbilities = await evaluateResourceAbilities(policy, viewer, {
      softDeletes: true,
      headerActions: ['importCsv'],
      bulkActions: ['assignToMe'],
      isActionVisible: (_name, can) => can('create'),
    });
    expect(viewerAbilities).toEqual({
      viewAny: true,
      create: false,
      deleteAny: false,
      restoreAny: false,
      forceDeleteAny: false,
      actions: { importCsv: false, assignToMe: false },
      fields: { priority: false },
    });

    // Header action allowed by policy but hidden by `visible` -> false in `_me`.
    const hiddenHeader = await evaluateResourceAbilities(policy, agent, {
      headerActions: ['importCsv'],
      isActionVisible: () => false,
    });
    expect(hiddenHeader.actions.importCsv).toBe(false);
  });

  it('evaluates built-in record abilities before `isActionVisible` so `can` works without deadlock (B2)', async () => {
    const resourceAbilities = await evaluateResourceAbilities(policy, agent, {
      headerActions: ['importCsv'],
      bulkActions: ['assignToMe'],
    });
    const abilities = await evaluateRecordAbilities(policy, agent, open, {
      actions: ['close', 'reopen'],
      resourceAbilities,
      isActionVisible: (name, can) => {
        // Both record abilities (`update`) and resource abilities (`create`) are live here.
        if (name === 'close') return can('update') && can('create');
        return false;
      },
      fields: true,
    });
    expect(abilities).toEqual({
      view: true,
      update: true,
      delete: false,
      actions: { close: true, reopen: false },
      fields: { priority: true },
    });
    expect(recordAbilitiesSchema.safeParse(abilities).success).toBe(true);
    const record = { ...open, [ABILITIES_KEY]: abilities };
    expect(getRecordAbilities(record)).toEqual(abilities);
    expect(getRecordAbilities(open)).toBeUndefined();
    expect(getRecordAbilities({ [ABILITIES_KEY]: { view: 'yes' } })).toBeUndefined();

    // Closed issue: `update` is false, so `can('update')` inside `isActionVisible` returns false.
    const closedAbilities = await evaluateRecordAbilities(policy, agent, closed, {
      actions: ['close'],
      isActionVisible: (_name, can) => can('update'),
    });
    expect(closedAbilities.update).toBe(false);
    expect(closedAbilities.actions.close).toBe(false);
  });

  it('combines the policy with the trash state: trashed → no update/delete/actions, active → no restore/forceDelete (WP2.6 M1)', async () => {
    const calls: string[] = [];
    const spy: Policy = {
      before: (_user, check) => {
        calls.push(check);
        return true;
      },
    };
    const trashed = { ...open, deletedAt: '2026-02-01T00:00:00.000Z' };
    const inTrash = await evaluateRecordAbilities(spy, admin, trashed, {
      softDeletes: true,
      trashed: true,
      actions: ['close'],
      isActionVisible: () => true,
    });
    expect(inTrash).toEqual({
      view: true,
      update: false,
      delete: false,
      restore: true,
      forceDelete: true,
      actions: { close: false },
    });
    // The rules that cannot apply are not called.
    expect(calls).toEqual(['view', 'restore', 'forceDelete']);

    calls.length = 0;
    const active = await evaluateRecordAbilities(spy, admin, open, {
      softDeletes: true,
      trashed: false,
      actions: ['close'],
      isActionVisible: (_name, can) => can('update') && !can('restore'),
    });
    expect(active).toEqual({
      view: true,
      update: true,
      delete: true,
      restore: false,
      forceDelete: false,
      actions: { close: true },
    });
    expect(calls).toEqual(['view', 'update', 'delete', 'action.close']);

    // Unknown state (`trashed` omitted) or no soft deletes: the policy alone, as before.
    const unknown = await evaluateRecordAbilities(spy, admin, open, { softDeletes: true });
    expect(unknown).toMatchObject({ update: true, delete: true, restore: true, forceDelete: true });
    const plain = await evaluateRecordAbilities(spy, admin, open, { trashed: true });
    expect(plain).toEqual({ view: true, update: true, delete: true, actions: {} });
  });
});

describe('client helpers', () => {
  it('answers `can` from the abilities received, with optional optimistic fallback for lists without $abilities (I7)', () => {
    const res = { viewAny: true, create: false, deleteAny: true, actions: {}, fields: {} };
    const can = abilityChecker(res, { view: true, update: false, delete: true, actions: {} });
    expect(can('create')).toBe(false);
    expect(can('deleteAny')).toBe(true);
    expect(can('update')).toBe(false);
    expect(can('delete')).toBe(true);
    expect(can('restore')).toBe(false);
    expect(abilityChecker(undefined)('view')).toBe(false);
    expect(abilityChecker(res, undefined)('update')).toBe(false);

    // Optimistic list fallback when `listRecordAbilities: false` omits `$abilities` on rows.
    const optimistic = abilityChecker(res, undefined, { fallbackRecordAbilities: true });
    expect(optimistic('view')).toBe(true);
    expect(optimistic('update')).toBe(true);
    expect(optimistic('delete')).toBe(true);
    // Resource abilities still come from `res`.
    expect(optimistic('create')).toBe(false);
    expect(optimistic('deleteAny')).toBe(true);
    // When `$abilities` IS present, it always wins over the fallback.
    const present = abilityChecker(
      res,
      { view: true, update: false, delete: false, actions: {} },
      { fallbackRecordAbilities: true },
    );
    expect(present('update')).toBe(false);
  });

  it('treats a field without a rule as writable', () => {
    expect(canWriteField({ fields: { role: false } }, 'role')).toBe(false);
    expect(canWriteField({ fields: { role: false } }, 'name')).toBe(true);
    expect(canWriteField(undefined, 'name')).toBe(true);
    expect(canWriteField({ fields: {} }, '__proto__')).toBe(true);
  });
});

describe('export ability (docs/protocol.md §20.2)', () => {
  const user = { role: 'viewer' };

  it('follows the built-in rules: allowed without a policy, denied by strict and by a policy without it', async () => {
    expect(await checkAbility(undefined, user, 'export')).toBe(true);
    expect(await checkAbility(undefined, user, 'export', undefined, { strict: true })).toBe(false);
    expect(await checkAbility({ viewAny: () => true }, user, 'export')).toBe(false);
    expect(await checkAbility({ export: () => true }, user, 'export')).toBe(true);
    expect(await checkAbility({ before: () => true }, user, 'export')).toBe(true);
    expect(await checkAbility({ export: () => true, before: () => false }, user, 'export')).toBe(
      false,
    );
  });

  it('is in GET /_me only for exportable resources, as viewAny && export', async () => {
    const plain = await evaluateResourceAbilities(undefined, user);
    expect(plain).not.toHaveProperty('export');
    expect(resourceAbilitiesSchema.safeParse(plain).success).toBe(true);
    const allowed = await evaluateResourceAbilities(undefined, user, { exportable: true });
    expect(allowed.export).toBe(true);
    expect(resourceAbilitiesSchema.safeParse(allowed).success).toBe(true);
    const noList = await evaluateResourceAbilities(
      { viewAny: () => false, export: () => true },
      user,
      { exportable: true },
    );
    expect(noList.export).toBe(false);
    const noRule = await evaluateResourceAbilities({ viewAny: () => true }, user, {
      exportable: true,
    });
    expect(noRule.export).toBe(false);
    expect(abilityChecker(allowed)('export')).toBe(true);
    expect(abilityChecker(plain)('export')).toBe(false);
  });
});
