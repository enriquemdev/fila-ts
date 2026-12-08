/**
 * Review WP2.9 (docs/reviews/wp2.9.md): the example's password helpers, which `usage.md` tells a
 * host to copy. `it.fails` = a finding.
 */
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';

describe('review WP2.9: example password hashing', () => {
  it('pinned: per-user salt, timing-safe comparison, NFKC on both sides', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    // Format updated by the M4 fix: the cost parameters are stored with the hash.
    expect(a).toMatch(/^scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse batterz', a)).toBe(false);
    expect(await verifyPassword('Café secret', await hashPassword('Café secret'))).toBe(true);
    expect(await verifyPassword('anything', null)).toBe(false);
  });

  // M1: `Buffer.from(keyHex, 'hex')` of a malformed key is empty; scrypt with keylen 0 returns an
  // empty buffer and `timingSafeEqual(empty, empty)` is true: ANY password verifies against a
  // truncated or corrupted stored hash. Fail closed: require the exact format/lengths.
  it('M1: verifyPassword fails closed on a malformed stored hash', async () => {
    for (const stored of ['scrypt$aa$zz', 'scrypt$00$0', 'scrypt$zz$zz', 'scrypt$aa$a']) {
      expect(await verifyPassword('any password at all', stored), stored).toBe(false);
    }
  });
});
