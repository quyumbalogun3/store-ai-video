/**
 * Database + storage readiness check.
 *
 *   npm run db:check
 *
 * Prints what is configured, whether it actually connects, and which environment
 * variables are still missing. Exits non-zero when permanent storage is not ready,
 * so it can gate a release. It never prints secret values.
 */
import { getRepo, databaseConfig } from '../server/db/index.js';
import { getStorage, r2Config } from '../server/storage/index.js';
import { runMigrations } from '../server/db/migrate.js';

const mask = (value) => (value ? `${String(value).slice(0, 4)}…(${String(value).length} chars)` : '(unset)');

const dbConfig = databaseConfig();
const storageConfig = r2Config();

console.log('Store AI Video — storage readiness\n');

console.log(`Database (Supabase PostgreSQL)`);
console.log(`  mode          : ${dbConfig.configured ? 'supabase' : 'local-json (TEMPORARY)'}`);
console.log(`  connection    : ${dbConfig.configured ? 'SUPABASE_DB_URL is set' : 'missing'}`);
if (!dbConfig.configured) console.log(`  missing       : ${dbConfig.missing.join(', ')}`);

const repo = getRepo();
const dbHealth = await repo.init().catch((error) => ({
  mode: repo.mode ?? 'unknown',
  connected: false,
  error: error.message,
  hint: error.hint ?? null,
}));
console.log(`  connected     : ${dbHealth.connected ? 'yes' : 'NO'}`);
console.log(`  persistence   : ${dbHealth.persistence}`);
if (dbHealth.error) console.log(`  error         : ${dbHealth.error}`);
if (dbHealth.hint) console.log(`  hint          : ${dbHealth.hint}`);

const migration = await runMigrations({ log: () => {} });
console.log(`  migrations    : ${migration.ok ? `${migration.applied.length} applied, ${migration.skipped.length} already applied` : `not applied — ${migration.error}`}`);

console.log(`\nFile storage (Cloudflare R2)`);
console.log(`  mode          : ${storageConfig.configured ? 'r2' : 'local disk (TEMPORARY)'}`);
console.log(`  bucket        : ${storageConfig.bucket ? mask(storageConfig.bucket) : '(unset)'}`);
if (!storageConfig.configured) console.log(`  missing       : ${storageConfig.missing.join(', ')}`);
const storageHealth = await getStorage().health();
console.log(`  connected     : ${storageHealth.connected ? 'yes' : 'NO'}`);
console.log(`  private       : ${storageHealth.private ? 'yes (signed URLs only)' : 'NO — check configuration'}`);
if (storageHealth.error) console.log(`  error         : ${storageHealth.error}`);

await repo.close?.();

const ready = dbHealth.connected && dbHealth.persistence === 'permanent' && storageHealth.connected && storageHealth.persistence === 'permanent';
console.log(`\n${ready ? '✓ Permanent database and file storage are ready.' : '✗ Not ready for permanent storage yet — see the missing items above.'}`);
process.exit(ready ? 0 : 1);
