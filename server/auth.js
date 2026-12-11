import crypto from 'node:crypto';

const KEY_LENGTH = 64;

/** scrypt password hashing (no native dependencies). */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, KEY_LENGTH).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, salt, expected] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const derived = crypto.scryptSync(password, salt, KEY_LENGTH);
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (expectedBuffer.length !== derived.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, derived);
}

export function createSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Fields that are safe to send to the browser. */
export function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    walletBalanceKobo: user.walletBalanceKobo ?? 0,
    createdAt: user.createdAt,
  };
}
