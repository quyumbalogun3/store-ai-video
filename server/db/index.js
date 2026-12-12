import { DB_REQUIRED_ENV } from './errors.js';
import { createJsonRepo } from './jsonRepo.js';
import { createPostgresRepo } from './postgresRepo.js';
import { resolveDbConfig } from './config.js';

/**
 * Repository selection.
 *
 * DATABASE_URL present (supplied by the connected Supabase integration, with
 * SUPABASE_DB_URL / SUPABASE_POOLER_URL as manual overrides)
 *                            → Postgres repository (permanent, Supabase).
 * Otherwise                  → temporary JSON file repository (development only).
 *
 * A configured-but-unreachable database is never downgraded to the JSON file:
 * that would silently split or lose customer data. Those errors surface as 503
 * with a message the operator can act on.
 */

export function databaseConfig(env = process.env) {
  const config = resolveDbConfig(env);
  return {
    url: config.url,
    configured: config.configured,
    /* Which variable supplied the connection string — the name only, never the value. */
    source: config.source,
    host: config.host,
    database: config.database,
    tlsVerified: config.tlsVerified,
    missing: config.missing,
  };
}

export function createRepo(env = process.env) {
  const config = resolveDbConfig(env);
  if (!config.configured) return createJsonRepo();
  return createPostgresRepo({ connectionString: config.url, ssl: config.ssl });
}

let singleton = null;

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
