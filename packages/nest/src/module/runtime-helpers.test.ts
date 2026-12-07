/** The helpers shared by the resource, actions and relations services (WP2.2 review M6). */
import { defineResource } from '@fila-ts/core';
import type { ExecutionContext, HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { FilaModuleOptions, PrismaClientLike } from '../contracts.ts';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import { defineResourceServer } from './define-resource-server.ts';
import { buildRegistry } from './registry.ts';
import { setRequestUser } from './request.ts';
import type { FilaCall } from './resource.service.ts';
import {
  delegateOf,
  hookContext,
  notFound,
  parseId,
  policySubject,
  resolveScope,
  runRecordHook,
  runTransaction,
  runtimeOf,
} from './runtime-helpers.ts';

const teams = defineResource('teams', {
  model: 'Team',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), code: z.string().nullable() }),
  input: z.object({ name: z.string(), code: z.string().nullable() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
});

function setup(scope?: (context: { user: unknown }) => unknown) {
  const afterSave = vi.fn();
  const registry = buildRegistry({
    resources: [
      defineResourceServer(teams, {
        ...(scope ? { scope: scope as never } : {}),
        hooks: { afterSave },
      }),
    ],
    metadata: fixtureMetadata,
  });
  const request = {};
  setRequestUser(request, { id: 7 });
  const call: FilaCall = { request, execution: {} as ExecutionContext } as FilaCall;
  return { runtime: runtimeOf(registry, 'teams'), registry, call, afterSave };
}

describe('runtime helpers', () => {
  it('runtimeOf throws for an unknown resource', () => {
    const { registry } = setup();
    expect(() => runtimeOf(registry, 'nope')).toThrow('Unknown fila resource "nope"');
  });

  it('policySubject reads the user and strictPolicies', () => {
    const { call } = setup();
    expect(policySubject(call, { strictPolicies: true } as FilaModuleOptions)).toEqual({
      user: { id: 7 },
      strict: true,
    });
  });

  it('resolveScope passes the context and fails closed on a malformed where', async () => {
    const seen: unknown[] = [];
    const ok = setup((context) => {
      seen.push(context);
      return { name: 'a' };
    });
    expect(await resolveScope(ok.runtime, ok.call, 'action')).toEqual({ name: 'a' });
    expect(seen[0]).toMatchObject({ user: { id: 7 }, resource: 'teams', operation: 'action' });
    const bad = setup(() => 'not a where');
    await expect(resolveScope(bad.runtime, bad.call, 'list')).rejects.toThrow();
    const none = setup();
    expect(await resolveScope(none.runtime, none.call, 'list')).toBeUndefined();
  });

  it('runTransaction merges the module options and the isolation level', async () => {
    const $transaction = vi.fn(async (run: (tx: unknown) => Promise<unknown>, _options?: unknown) =>
      run('tx'),
    );
    const options = {
      prisma: { $transaction } as unknown as PrismaClientLike,
      transaction: { timeout: 9 },
    } as FilaModuleOptions;
    expect(await runTransaction(options, async (tx) => tx, 'RepeatableRead')).toBe('tx');
    expect($transaction.mock.calls[0]?.[1]).toEqual({
      timeout: 9,
      isolationLevel: 'RepeatableRead',
    });
    await runTransaction(options, async () => 1);
    expect($transaction.mock.calls[1]?.[1]).toEqual({ timeout: 9 });
  });

  it('hookContext and runRecordHook call the resource hook with tx', async () => {
    const { runtime, call, afterSave } = setup();
    const context = hookContext(runtime, call, 'update', 'tx');
    expect(context).toMatchObject({
      user: { id: 7 },
      resource: 'teams',
      operation: 'update',
      tx: 'tx',
    });
    await runRecordHook(runtime, 'afterSave', { id: 1 }, context);
    expect(afterSave).toHaveBeenCalledWith({ id: 1 }, context);
    await runRecordHook(runtime, 'afterDelete', { id: 1 }, context); // absent: no-op
  });

  it('delegateOf, parseId and notFound', () => {
    const { runtime } = setup();
    const team = { findMany: () => [] };
    expect(delegateOf({ [runtime.delegate]: team }, runtime)).toBe(team);
    expect(() => delegateOf({}, runtime)).toThrow('No Prisma delegate');
    expect(delegateOf({}, runtime, false)).toBeUndefined();
    expect(parseId(runtime, '12')).toBe(12);
    let error: unknown;
    try {
      parseId(runtime, 'x');
    } catch (caught) {
      error = caught;
    }
    expect((error as HttpException).getStatus()).toBe(404);
    expect((notFound(runtime) as HttpException).getResponse()).toMatchObject({
      message: 'Team not found',
    });
  });
});
