import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { FilaModuleOptions } from '../contracts.ts';
import { FilaGuard } from './fila.guard.ts';

function contextOf(request: object): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

function guardFor(getUser: unknown): FilaGuard {
  return new FilaGuard({ prisma: {}, getUser } as unknown as FilaModuleOptions);
}

describe('FilaGuard: getUser fails closed (docs/protocol.md §11.1, Gate F1 I2)', () => {
  // `false` is what the Passport pattern `req.isAuthenticated() && req.user` returns without a session.
  it.each([null, undefined, false, 0, '', Number.NaN, 0n])(
    'rejects %o with 401 unauthorized',
    async (value) => {
      const guard = guardFor(() => value);
      await expect(guard.canActivate(contextOf({ method: 'GET' }))).rejects.toMatchObject({
        status: 401,
        response: { code: 'unauthorized' },
      });
    },
  );

  it('rejects an async getUser that resolves to a falsy value', async () => {
    const guard = guardFor(async () => false);
    await expect(guard.canActivate(contextOf({ method: 'GET' }))).rejects.toMatchObject({
      status: 401,
    });
  });

  it('accepts an object user', async () => {
    const guard = guardFor(() => ({ id: 1 }));
    await expect(guard.canActivate(contextOf({ method: 'GET' }))).resolves.toBe(true);
  });
});
