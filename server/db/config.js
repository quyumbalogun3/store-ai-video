/**
 * Database connection configuration.
 *
 * The AppJet/Supabase integration supplies the connection string as
 * DATABASE_URL (session pooler, IPv4, port 5432). SUPABASE_DB_URL and
 * SUPABASE_POOLER_URL are accepted as manual overrides so `npm run db:migrate`
 * works from a laptop too.
 *
 * The value is only ever read here, server-side. It is never logged, sent to the
 * browser or written into the repository.
 *
 * TLS: when SUPABASE_DB_CA_CERT (the project CA, PEM) is present we verify the
 * server certificate against it. libpq's `sslmode` query parameter is removed
 * from the in-memory URL in that case, because node-postgres rejects a URL that
 * carries both sslmode and an explicit `ca`.
 */
import { DB_REQUIRED_ENV } from './errors.js';

const POSTGRES_URL_RE = /^postgres(ql)?:\/\//i;

export function resolveDbConfig(env = process.env) {
  const candidates = [
    ['DATABASE_URL', env.DATABASE_URL],
    ['SUPABASE_DB_URL', env.SUPABASE_DB_URL],
    ['SUPABASE_POOLER_URL', env.SUPABASE_POOLER_URL],
  ];
  const chosen = candidates.find(
    ([, value]) => typeof value === 'string' && POSTGRES_URL_RE.test(value.trim()),
  );

  if (!chosen) {
    return {
      configured: false,
      url: '',
      source: null,
      ssl: undefined,
      tlsVerified: false,
      host: null,
      database: null,
      missing: [...DB_REQUIRED_ENV],
    };
  }

  const [source, rawUrl] = chosen;
  let url = rawUrl.trim();
  const ca = env.SUPABASE_DB_CA_CERT || env.SUPABASE_DB_CERT || '';

  if (env.DATABASE_SSL === 'disable') {
    return { configured: true, url, source, ssl: false, tlsVerified: false, ...target(url), missing: [] };
  }

  if (ca) {
    url = url.replace(/([?&])sslmode=[^&]*/i, '$1').replace(/[?&]$/, '');
    return {
      configured: true,
      url,
      source,
      ssl: { ca, rejectUnauthorized: true },
      tlsVerified: true,
      ...target(url),
      missing: [],
    };
  }

  /*
   * No CA supplied: still encrypt, but the certificate chain is not pinned.
   * Supabase's pooler is a managed endpoint, so this is the documented fallback.
   */
  return {
    configured: true,
    url,
    source,
    ssl: { rejectUnauthorized: false },
    tlsVerified: false,
    ...target(url),
    missing: [],
  };
}

/** Host/database only — never the user or password. Safe to log. */
function target(url) {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      database: parsed.pathname.replace(/^\//, '') || null,
    };
  } catch {
    return { host: null, database: null };
  }
}
