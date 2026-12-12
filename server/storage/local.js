import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { R2_REQUIRED_ENV } from './r2.js';
import { DEFAULT_URL_TTL_SECONDS } from './r2.js';

/**
 * Local filesystem storage — development fallback only.
 *
 * Used when R2 credentials are absent so uploads still work locally. Files are
 * NOT publicly readable: downloads go through HMAC-signed, time-limited URLs, and
 * `health()` reports that the storage is ephemeral (AppJet's free plan has no
 * persistent disk), so the app never pretends this is permanent.
 */

export function createLocalStorage({ rootDir = null, signingSecret = null } = {}) {
  const root = rootDir || path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'media');
  const secret = signingSecret || process.env.MEDIA_SIGNING_SECRET || randomUUID();

  function resolveKey(key) {
    const target = path.resolve(root, String(key));
    if (!target.startsWith(path.resolve(root) + path.sep)) {
      throw new Error('Invalid storage key.');
    }
    return target;
  }

  const signatureFor = (key, expiresAtSeconds) => createHmac('sha256', secret).update(`${key}:${expiresAtSeconds}`).digest('hex');

  return {
    mode: 'local',
    driver: 'filesystem',
    persistence: 'ephemeral',
    private: true,

    async health() {
      return {
        mode: 'local',
        driver: 'filesystem',
        configured: false,
        connected: true,
        private: true,
        persistence: 'ephemeral',
        bucket: null,
        missing: [...R2_REQUIRED_ENV],
        error: null,
        note: 'Local disk fallback. Add the R2_* variables for permanent, private object storage.',
      };
    },

    async putObject({ key, body, contentType = 'application/octet-stream' }) {
      const target = resolveKey(key);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, body);
      /* Sidecar metadata so downloads keep the real content type. */
      await fs.writeFile(`${target}.meta.json`, JSON.stringify({ contentType }), 'utf8');
      return { key };
    },

    async getObject({ key }) {
      const target = resolveKey(key);
      const body = await fs.readFile(target);
      let contentType = 'application/octet-stream';
      try {
        const meta = JSON.parse(await fs.readFile(`${target}.meta.json`, 'utf8'));
        if (typeof meta?.contentType === 'string') contentType = meta.contentType;
      } catch {
        /* metadata missing — fall back to a generic binary type */
      }
      return { body, contentType };
    },

    async deleteObject({ key }) {
      try {
        await fs.unlink(resolveKey(key));
        await fs.unlink(`${resolveKey(key)}.meta.json`).catch(() => {});
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    },

    async signedGetUrl({ key, expiresInSeconds = DEFAULT_URL_TTL_SECONDS, filename = null }) {
      const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
      const params = new URLSearchParams({ key, exp: String(expires), sig: signatureFor(key, expires) });
      if (filename) params.set('filename', filename);
      return {
        url: `/api/files/local?${params.toString()}`,
        expiresInSeconds,
        expiresAt: new Date(expires * 1000).toISOString(),
        provider: 'local',
      };
    },

    /** Used by the /api/files/local route to authorise a signed download. */
    verifySignature({ key, exp, sig }) {
      const expires = Number(exp);
      if (!key || !sig || !Number.isFinite(expires)) return { ok: false, reason: 'malformed' };
      if (expires * 1000 < Date.now()) return { ok: false, reason: 'expired' };
      const expected = Buffer.from(signatureFor(key, expires));
      const provided = Buffer.from(String(sig));
      if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
        return { ok: false, reason: 'bad_signature' };
      }
      return { ok: true };
    },
  };
}
