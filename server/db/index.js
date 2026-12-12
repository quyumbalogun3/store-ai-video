import { DB_REQUIRED_ENV } from './errors.js';
import { createJsonRepo } from './jsonRepo.js';
import { createPostgresRepo } from './postgresRepo.js';

/**
 * Repository selection.
 *
 * SUPABASE_DB_URL present  → Postgres repository (permanent, Supabase).
 * Otherwise               → temporary JSON file repository (development only).
 *
 * A configured-but-unreachable database is never downgraded to the JSON file:
 * that would silently split or lose customer data. Those errors surface as 503
 * with a message the operator can act on.
 */

export function databaseConfig(env = process.env) {
  const candidates = [env.SUPABASE_DB_URL, env.SUPABASE_POOLER_URL, env.DATABASE_URL];
  const url = candidates.find((value) => typeof value === 'string' && /^postgres(ql)?:\/\//i.test(value.trim()));
  return {
    url: url ? url.trim() : '',
    configured: Boolean(url),
    missing: url ? [] : [...DB_REQUIRED_ENV],
  };
}

let singleton = null;

export function createRepo(env = process.env) {
  const config = databaseConfig(env);
  if (!config.configured) return createJsonRepo();
  return createPostgresRepo({ connectionString: config.url });
}

export function getRepo() {
  if (!singleton) singleton = createRepo();
  return singleton;
}

/** Test helper: drop the cached repository so a new environment is honoured. */
export async function resetRepo() {
  if (singleton && typeof singleton.close === 'function') await singleton.close().catch(() => {});
  singleton = null;
}

export { DB_REQUIRED_ENV };
