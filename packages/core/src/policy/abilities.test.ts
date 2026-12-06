import { describe, expect, it } from 'vitest';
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
    close: (user, issue) => user.role === 'agent' && issue?.assigneeId === user.id,
    importCsv: () => false,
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

  it('allows a missing rule, or denies it in strict mode (fields stay writable)', async () => {
    expect(await checkAbility(policy, agent, 'deleteAny')).toBe(true);
    expect(await checkAbility(policy, agent, 'deleteAny', undefined, { strict: true })).toBe(false);
    expect(await checkAbility(policy, agent, 'action.reopen', open, { strict: true })).toBe(false);
    expect(await checkAbility(policy, agent, 'field.title', open, { strict: true })).toBe(true);
    expect(await checkAbility(undefined, agent, 'create')).toBe(true);
    expect(await checkAbility(undefined, agent, 'create', undefined, { strict: true })).toBe(false);
  });

  it('checks actions and fields by name', async () => {
    expect(await checkAbility(policy, agent, 'action.close', open)).toBe(true);
    expect(await checkAbility(policy, agent, 'action.close', { ...open, assigneeId: 9 })).toBe(
      false,
    );
    expect(await checkAbility(policy, viewer, 'field.priority')).toBe(false);
  });

  it('only allows `=== true`, and never reads inherited rules', async () => {
    const loose = { update: () => 'yes', actions: {} } as unknown as Policy;
    expect(await checkAbility(loose, agent, 'update', open)).toBe(false);
    expect(await checkAbility(loose, agent, 'action.toString', open, { strict: false })).toBe(true);
    expect(await checkAbility(loose, agent, 'action.toString', open, { strict: true })).toBe(false);
    const odd = { before: () => 'maybe' } as unknown as Policy;
    expect(await checkAbility(odd, agent, 'view', open)).toBe(false);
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
});

describe('evaluateResourceAbilities / evaluateRecordAbilities', () => {
  it('builds the abilities sent in GET /_me', async () => {
    const abilities = await evaluateResourceAbilities(policy, viewer, {
      softDeletes: true,
      actions: ['importCsv', 'assignToMe'],
    });
    expect(abilities).toEqual({
      viewAny: true,
      create: false,
      deleteAny: true,
      restoreAny: true,
      forceDeleteAny: true,
      actions: { importCsv: false, assignToMe: true },
      fields: { priority: false },
    });
    expect(resourceAbilitiesSchema.safeParse(abilities).success).toBe(true);
  });

  it('builds the `$abilities` of a record, with action visibility', async () => {
    const abilities = await evaluateRecordAbilities(policy, agent, open, {
      actions: ['close', 'reopen'],
      isActionVisible: (name) => name !== 'reopen',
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
  });
});

describe('client helpers', () => {
  it('answers `can` from the abilities received, denying what is missing', () => {
    const can = abilityChecker(
      { viewAny: true, create: false, deleteAny: true, actions: {}, fields: {} },
      { view: true, update: false, delete: true, actions: {} },
    );
    expect(can('create')).toBe(false);
    expect(can('deleteAny')).toBe(true);
    expect(can('update')).toBe(false);
    expect(can('delete')).toBe(true);
    expect(can('restore')).toBe(false);
    expect(abilityChecker(undefined)('view')).toBe(false);
  });

  it('treats a field without a rule as writable', () => {
    expect(canWriteField({ fields: { role: false } }, 'role')).toBe(false);
    expect(canWriteField({ fields: { role: false } }, 'name')).toBe(true);
    expect(canWriteField(undefined, 'name')).toBe(true);
    expect(canWriteField({ fields: {} }, '__proto__')).toBe(true);
  });
});
