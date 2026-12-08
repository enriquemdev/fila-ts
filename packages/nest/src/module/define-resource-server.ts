import type { AnyResource } from '@fila-ts/core';
import type { FilaUser, ResourceServer, ResourceServerOptions, WhereInput } from '../contracts.ts';

/**
 * The server half of a resource: its `scope`, hooks, `policy`, action handlers and whether `FilaModule` generates its
 * controller (docs/protocol.md §11, §12). Lives in the API, never in the shared resource package.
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
  return Object.freeze({
    kind: 'resourceServer',
    resource,
    ...(options.scope ? { scope: options.scope } : {}),
    // Per-relation options scopes (WP2.9), checked at startup (`checkRelationServers`).
    ...(options.relations === undefined
      ? {}
      : { relations: Object.freeze({ ...options.relations }) }),
    ...(options.hooks
      ? {
          // A hook set to `undefined` is a hook that is off: drop the key.
          hooks: Object.freeze(
            Object.fromEntries(Object.entries(options.hooks).filter(([, fn]) => fn !== undefined)),
          ),
        }
      : {}),
    // Kept as is (not copied): rules are called with the policy as `this`. Checked at startup
    // (`buildRegistry`), enforced on every request (docs/protocol.md §12).
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    // Handlers of the custom actions (WP2.2): one per action, checked at startup (`buildRegistry`).
    ...(options.actions === undefined ? {} : { actions: Object.freeze({ ...options.actions }) }),
    ...(options.listRecordAbilities === undefined
      ? {}
      : { listRecordAbilities: options.listRecordAbilities }),
    ...(options.controller === undefined ? {} : { controller: options.controller }),
    // CSV export (WP2.10, docs/protocol.md §20): checked at startup (`buildRegistry`).
    ...(options.export === undefined ? {} : { export: options.export }),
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
