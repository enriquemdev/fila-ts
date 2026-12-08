/**
 * Password hashing of the example API (WP2.9): `node:crypto` scrypt, no native dependency.
 *
 * Stored format (the users record never selects it): `scrypt$<N>$<r>$<p>$<salt hex>$<key hex>`.
 * The cost parameters travel with each hash, so they can be raised later without breaking stored
 * hashes; new hashes use the OWASP minimum for scrypt (N=2^17, r=8, p=1). `verifyPassword` parses
 * the stored value strictly and fails closed: anything malformed, or with parameters outside the
 * accepted range (a crafted hash must not make verification allocate gigabytes), is `false`.
 */
import {
  randomBytes,
  type ScryptOptions,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';

const SALT_BYTES = 16;
const KEY_BYTES = 64;

/** Cost of new hashes: OWASP Password Storage Cheat Sheet minimum for scrypt. */
export const SCRYPT_PARAMS = Object.freeze({ N: 2 ** 17, r: 8, p: 1 });

/** Parameters accepted when verifying (older or newer hashes, never absurd ones). */
const MIN_LOG2_N = 14;
const MAX_LOG2_N = 20;
const MAX_R = 16;
const MAX_P = 4;

const STORED = new RegExp(
  `^scrypt\\$(\\d{1,8})\\$(\\d{1,2})\\$(\\d{1,2})\\$([0-9a-f]{${SALT_BYTES * 2}})\\$([0-9a-f]{${KEY_BYTES * 2}})$`,
);

interface Params {
  readonly N: number;
  readonly r: number;
  readonly p: number;
}

function scrypt(password: string, salt: Buffer, params: Params): Promise<Buffer> {
  // scrypt needs about 128 * N * r bytes; leave headroom over Node's 32 MiB default.
  const options: ScryptOptions = { ...params, maxmem: 2 * 128 * params.N * params.r };
  return new Promise((resolve, reject) => {
    scryptCallback(password.normalize('NFKC'), salt, KEY_BYTES, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

function acceptedParams(N: number, r: number, p: number): boolean {
  const log2N = Math.log2(N);
  return (
    Number.isInteger(log2N) &&
    log2N >= MIN_LOG2_N &&
    log2N <= MAX_LOG2_N &&
    r >= 1 &&
    r <= MAX_R &&
    p >= 1 &&
    p <= MAX_P
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt, SCRYPT_PARAMS);
  const { N, r, p } = SCRYPT_PARAMS;
  return ['scrypt', N, r, p, salt.toString('hex'), key.toString('hex')].join('$');
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const match = STORED.exec(stored ?? '');
  if (!match) return false;
  const [, n = '', r = '', p = '', saltHex = '', keyHex = ''] = match;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  if (!acceptedParams(params.N, params.r, params.p)) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const salt = Buffer.from(saltHex, 'hex');
  if (expected.length !== KEY_BYTES || salt.length !== SALT_BYTES) return false;
  const key = await scrypt(password, salt, params);
  return key.length === expected.length && timingSafeEqual(key, expected);
}
