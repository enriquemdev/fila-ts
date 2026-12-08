/**
 * The server half of `users` (WP2.9): the virtual `password` (docs/protocol.md §19.1) is hashed
 * into `passwordHash` inside the write transaction, and the "Set password" action does the same.
 * Neither the password nor its hash ever leaves the API: the record schema does not select it.
 */
import { users } from '@fila-ts/example-resources';
import { type ActionHandlers, defineResourceServer, type ResourceHooks } from '@fila-ts/nest';
import type { DemoUser } from './demo-user.js';
import { hashPassword } from './passwords.js';
import { userPolicy } from './policies.js';

/** The virtual password of a write, if the body sent one (validated by the input schema). */
function passwordOf(virtual: Readonly<Record<string, unknown>>): string | undefined {
  return typeof virtual.password === 'string' ? virtual.password : undefined;
}

export const userHooks: ResourceHooks<typeof users, DemoUser> = {
  async beforeCreate(data, { virtual }) {
    const password = passwordOf(virtual);
    return password === undefined ? data : { ...data, passwordHash: await hashPassword(password) };
  },
  // Absent password → unchanged: `virtual` has no key, so the hash is not touched.
  async beforeUpdate(data, { virtual }) {
    const password = passwordOf(virtual);
    return password === undefined ? data : { ...data, passwordHash: await hashPassword(password) };
  },
};

export const userActions: ActionHandlers<typeof users, DemoUser> = {
  // `passwordConfirmation` was checked and dropped by the server before this runs (§19.2).
  setPassword: async ({ tx, record, data }) => {
    await tx.user.update({
      where: { id: record.id },
      data: { passwordHash: await hashPassword(data.password) },
    });
  },
};

export const userServer = defineResourceServer<typeof users, DemoUser>(users, {
  policy: userPolicy,
  hooks: userHooks,
  actions: userActions,
});
