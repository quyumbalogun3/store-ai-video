import { createLocalStorage } from './local.js';
import { createR2Storage, r2Config, R2_REQUIRED_ENV, DEFAULT_URL_TTL_SECONDS } from './r2.js';

/**
 * Storage selection.
 *
 * R2 credentials present → private Cloudflare R2 bucket with presigned URLs.
 * Otherwise              → local disk fallback with HMAC-signed URLs.
 *
 * Both are private: there is no public object URL in either mode.
 */

let singleton = null;

export function createStorage(env = process.env) {
  const config = r2Config(env);
  if (config.configured) return createR2Storage(config);
  return createLocalStorage();
}

export function getStorage() {
  if (!singleton) singleton = createStorage();
  return singleton;
}

/** Test helper: drop the cached adapter so a new environment is honoured. */
export function resetStorage() {
  singleton = null;
}

export { R2_REQUIRED_ENV, DEFAULT_URL_TTL_SECONDS, r2Config };
