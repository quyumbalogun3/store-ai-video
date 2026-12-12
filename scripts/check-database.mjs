/**
 * Database readiness check.
 *
 *   npm run db:check
 *
 * Reports, in order: which variable supplied the connection string, whether the
 * database answers, which expected tables exist, and whether Row Level Security
 * plus ownership policies are in place. Never prints the connection string.
 *
 * Exits non-zero when the database is unreachable, the schema is missing or RLS
 * is not protecting user data, so it can gate a release.
 */
import pg from 'pg';
import { resolveDbConfig } from '../server/db/config.js';
import { EXPECTED_TABLES, createSchemaInspector } from '../server/db/schema.js';
import { DB_REQUIRED_ENV } from '../server/db/errors.js';

let failures = 0;

function line(ok, label, detail = '') {
  const mark = ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO';
  if (ok === false) failures += 1;
  console.log(`  [${mark}] ${label}${detail ? ` — ${detail}` : ''}`);
}

const config = resolveDbConfig();

console.log('\nStore AI Video — database readiness\n');

line(
  config.configured,
  'connection string available to the server',
  config.configured
    ? `from ${config.source} (host ${config.host}, database ${config.database})`
    : `missing ${DB_REQUIRED_ENV[0]}`,
);
if (config.configured) {
  line(
    config.tlsVerified,
    'TLS verified against the Supabase CA',
    config.tlsVerified ? 'certificate pinned' : 'encrypted, chain not pinned (set SUPABASE_DB_CA_CERT to pin)',
  );
}

if (!config.configured) {
  console.log('\nSet DATABASE_URL (Supabase → Project Settings → Database) and run again.\n');
  process.exit(1);
}

const client = new pg.Client({
  connectionString: config.url,
  ssl: config.ssl,
  connectionTimeoutMillis: 15000,
});

try {
  await client.connect();
  line(true, 'database reachable');

  const describe = createSchemaInspector((text, params) => client.query(text, params));
  const schema = await describe();

  for (const table of EXPECTED_TABLES) {
    const info = schema.tables[table];
    line(info.exists, `table ${table}`, info.exists ? `rls=${info.rls} policies=${info.policies}` : 'missing');
  }

  line(schema.ready, 'all expected tables present', schema.ready ? '' : `missing ${schema.missing.join(', ')}`);
  line(
    schema.rls.ok,
    'row level security enabled on user tables',
    schema.rls.ok ? 'profiles, media_files, generations, wallet_transactions' : `missing on ${schema.rls.missing.join(', ')}`,
  );
  line(
    schema.rls.policiesMissing.length === 0,
    'ownership policies present',
    schema.rls.policiesMissing.length ? `no policy on ${schema.rls.policiesMissing.join(', ')}` : 'each user table has policies',
  );

  const { rows: applied } = await client.query(
    'select version, applied_at from public.schema_migrations order by version',
  ).catch(() => ({ rows: [] }));
  line(true, 'migrations recorded', applied.length ? applied.map((r) => r.version).join(', ') : 'none recorded yet');
} catch (error) {
  line(false, 'database reachable', error.message);
} finally {
  await client.end().catch(() => {});
}

console.log(failures === 0 ? '\nDatabase ready.\n' : `\n${failures} check(s) failed.\n`);
process.exit(failures === 0 ? 0 : 1);
