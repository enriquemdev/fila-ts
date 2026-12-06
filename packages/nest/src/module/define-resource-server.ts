import type { AnyResource } from '@fila-ts/core';
import type { FilaUser, ResourceServer, ResourceServerOptions, WhereInput } from '../contracts.ts';

/**
 * The server half of a resource: its `scope`, hooks and whether `FilaModule` generates its
 * controller (docs/protocol.md §11). Lives in the API, never in the shared resource package.
 *
 * ```ts
 * export const orderServer = defineResourceServer<typeof orders, AppUser, Prisma.OrderWhereInput>(
 *   orders,
 *   {
 *     scope: ({ user }) => (user.isAdmin ? undefined : { customer: { ownerId: user.id } }),
 *     hooks: { beforeCreate: (data, { user }) => ({ ...data, createdById: user.id }) },
 *   },
 * );
 * ```
 */
export function defineResourceServer<
  R extends AnyResource,
  TUser = FilaUser,
  TWhere extends object = WhereInput,
>(
  resource: R,
  options: ResourceServerOptions<R, NoInfer<TUser>, NoInfer<TWhere>> = {},
): ResourceServer<R, TUser, TWhere> {
  // Fase 2 contracts (WP2.0) without an implementation yet: fail loudly instead of ignoring a
  // policy the host believes is enforced.
  for (const [key, lane] of [
    ['policy', 'WP2.1'],
    ['actions', 'WP2.2'],
  ] as const) {
    if (options[key] !== undefined) {
      throw new Error(
        `defineResourceServer(${resource.name}): \`${key}\` is not implemented yet (${lane}); it would be ignored`,
      );
    }
  }
  return Object.freeze({
    kind: 'resourceServer',
    resource,
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.hooks
      ? {
          // A hook set to `undefined` is a hook that is off: drop the key.
          hooks: Object.freeze(
            Object.fromEntries(Object.entries(options.hooks).filter(([, fn]) => fn !== undefined)),
          ),
        }
      : {}),
    ...(options.listRecordAbilities === undefined
      ? {}
      : { listRecordAbilities: options.listRecordAbilities }),
    ...(options.controller === undefined ? {} : { controller: options.controller }),
  });
}

/** Whether a module entry is a `ResourceServer` (otherwise it should be a bare resource). */
export function isResourceServer(
  value: unknown,
): value is ResourceServer<AnyResource, never, object> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'resourceServer'
  );
}
