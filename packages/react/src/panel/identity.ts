import type { ShellUser } from '../layout/types.ts';

function text(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed !== '' ? trimmed : undefined;
  }
  return undefined;
}

/**
 * Default mapping of a Refine identity (`authProvider.getIdentity()`) to the shell's user menu:
 * `name` (else `fullName`, `email`, `id`), `email`, `avatarUrl` (else `avatar`). Anything that is not
 * an object, or has nothing to show as a name, gives `undefined` (no user menu).
 */
export function defaultIdentityToUser(identity: unknown): ShellUser | undefined {
  if (typeof identity !== 'object' || identity === null) return undefined;
  const record = identity as Record<string, unknown>;
  const email = text(record.email);
  const name = text(record.name) ?? text(record.fullName) ?? email ?? text(record.id);
  if (name === undefined) return undefined;
  const avatarUrl = text(record.avatarUrl) ?? text(record.avatar);
  return {
    name,
    ...(email === undefined ? {} : { email }),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
  };
}
