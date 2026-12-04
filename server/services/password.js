import crypto from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(crypto.scrypt);
// One hash at a time bounds scrypt memory; reject excess work instead of an unbounded queue.
let hashing = 0;
async function derive(password, salt, options) {
  if (hashing >= 1) throw Object.assign(new Error('Authentication is busy. Please try again.'), { status: 503, code: 'AUTH_BUSY' });
  hashing += 1;
  try { return await scrypt(password, salt, 64, { ...options, maxmem: 160 * 1024 * 1024 }); }
  finally { hashing -= 1; }
}
export const CURRENT_HASH = 'scrypt$v2$131072$8$1$';
export async function passwordHash(password) {
  const salt = crypto.randomBytes(16);
  const key = await derive(password, salt, { N: 131072, r: 8, p: 1 });
  return `${CURRENT_HASH}${salt.toString('base64url')}$${key.toString('base64url')}`;
}
export async function verifyPassword(password, encoded) {
  const parts = encoded.split('$');
  const modern = parts[1] === 'v2';
  const saltText = modern ? parts[5] : parts[1];
  const keyText = modern ? parts[6] : parts[2];
  const expected = Buffer.from(keyText, 'base64url');
  const actual = await derive(password, Buffer.from(saltText, 'base64url'), {
    N: modern ? Number(parts[2]) : 16384, r: 8, p: 1
  });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
