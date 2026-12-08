/**
 * The example's password hashing (WP2.9, review fixes M1/M4): versioned scrypt format with the cost
 * parameters inside, OWASP minimum for new hashes, strict parsing that fails closed.
 */
import { randomBytes, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, SCRYPT_PARAMS, verifyPassword } from './passwords.js';

/** A hash in the stored format with chosen parameters (what an older or newer version wrote). */
function legacy(password: string, N: number, r: number, p: number): string {
  const salt = randomBytes(16);
  const key = scryptSync(password.normalize('NFKC'), salt, 64, { N, r, p, maxmem: 256 * N * r });
  return ['scrypt', N, r, p, salt.toString('hex'), key.toString('hex')].join('$');
}

describe('example password hashing', () => {
  it('new hashes use the OWASP minimum (N=2^17, r=8, p=1) and store it', async () => {
    expect(SCRYPT_PARAMS).toEqual({ N: 131072, r: 8, p: 1 });
    const stored = await hashPassword('correct horse battery');
    expect(stored.split('$').slice(0, 4)).toEqual(['scrypt', '131072', '8', '1']);
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
  });

  it('verifies with the parameters stored in the hash (cost can change over time)', async () => {
    expect(await verifyPassword('old one', legacy('old one', 2 ** 14, 8, 1))).toBe(true);
    expect(await verifyPassword('old ONE', legacy('old one', 2 ** 14, 8, 1))).toBe(false);
  });

  it('fails closed on malformed hashes and out-of-range parameters', async () => {
    const good = await hashPassword('secret value');
    const [, , , , salt, key] = good.split('$');
    const cases = [
      '',
      'scrypt',
      `scrypt$${salt}$${key}`, // the pre-review format, without parameters
      `scrypt$131072$8$1$${salt}$${key?.slice(2)}`, // short key
      `scrypt$131072$8$1$${salt?.slice(2)}$${key}`, // short salt
      `scrypt$131072$8$1$${salt?.toUpperCase()}$${key}`, // not lower-case hex
      `scrypt$131072$8$1$${salt}$${key}$`, // trailing separator
      `scrypt$100000$8$1$${salt}$${key}`, // N not a power of two
      `scrypt$8192$8$1$${salt}$${key}`, // N too small
      `scrypt$2097152$8$1$${salt}$${key}`, // N too large (memory)
      `scrypt$131072$0$1$${salt}$${key}`,
      `scrypt$131072$99$1$${salt}$${key}`,
      `scrypt$131072$8$9$${salt}$${key}`,
      `bcrypt$131072$8$1$${salt}$${key}`,
    ];
    for (const stored of cases) {
      expect(await verifyPassword('secret value', stored), stored).toBe(false);
    }
  });
});
