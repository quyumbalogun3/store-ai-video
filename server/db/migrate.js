/**
 * Supabase migration runner.
 *
 *   npm run db:migrate
 *
 * Reads the connection string from DATABASE_URL (supplied by the Supabase
 * integration) or SUPABASE_DB_URL / SUPABASE_POOLER_URL as a manual override.
 *
 * Applies every server/db/migrations/*.sql file that has not been recorded in
 * public.schema_migrations, inside a transaction, in filename order. Re-running
 * is safe: applied versions are skipped. A PostgreSQL advisory lock means two
 * app instances booting at once cannot migrate concurrently.
 *
 * After applying, the schema is inspected and the result returned, so callers can
 * report whether the tables and their RLS policies really exist.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { DB_REQUIRED_ENV } from './errors.js';
import { resolveDbConfig } from './config.js';
import { createSchemaInspector } from './schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/* Arbitrary but stable key for this application's migration lock. */
const LOCK_KEY = 748212045;

export function connectionString(env = process.env) {
  return resolveDbConfig(env).url;
}

export async function listMigrations() {
  const entries = await fs.readdir(MIGRATIONS_DIR);
  return entries.filter((name) => name.endsWith('.sql')).sort();
}

export async function runMigrations({ env = process.env, log = console.log, verify = true } = {}) {
  const config = resolveDbConfig(env);
  if (!config.configured) {
    return {
      ok: false,
      applied: [],
      skipped: [],
      schema: null,
      error: `No database connection string. Set ${DB_REQUIRED_ENV[0]} (Supabase → Project Settings → Database → Connection string), or SUPABASE_DB_URL.`,
    };
  }

  const client = new pg.Client({
    connectionString: config.url,
    ssl: config.ssl,
    connectionTimeoutMillis: 15000,
  });

  const applied = [];
  const skipped = [];
  let locked = false;

  try {
    await client.connect();

    /* Only one process may migrate at a time; the loser simply skips. */
    const lock = await client.query('select pg_try_advisory_lock($1) as locked', [LOCK_KEY]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) {
      log('[db:migrate] another instance holds the migration lock — skipping');
    }

    await client.query(`
      create table if not exists public.schema_migrations (
        version text primary key,
        applied_at timestamptz not null default now()
      );
    `);
    const { rows } = await client.query('select version from public.schema_migrations');
    const done = new Set(rows.map((row) => row.version));

    for (const file of await listMigrations()) {
      if (done.has(file)) {
        skipped.push(file);
        continue;
      }
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      log(`[db:migrate] applying ${file}`);
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into public.schema_migrations (version) values ($1)', [file]);
        await client.query('commit');
        applied.push(file);
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw new Error(`${file}: ${error.message}`);
      }
    }

    const schema = verify
      ? await createSchemaInspector((text, params) => client.query(text, params))()
      : null;

    return { ok: true, applied, skipped, schema, error: null };
  } catch (error) {
    return { ok: false, applied, skipped, schema: null, error: error.message };
  } finally {
    if (locked) await client.query('select pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    await client.end().catch(() => {});
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const result = await runMigrations();
  if (!result.ok) {
    console.error(`[db:migrate] failed: ${result.error}`);
    process.exit(1);
  }
  console.log(
    `[db:migrate] ok — applied ${result.applied.length}, already applied ${result.skipped.length}`,
  );
  if (result.schema) {
    const names = Object.entries(result.schema.tables);
    console.log(`[db:migrate] tables: ${names.map(([name, info]) => `${name}${info.exists ? '' : ' (MISSING)'}`).join(', ')}`);
    console.log(
      `[db:migrate] RLS: ${result.schema.rls.ok ? 'enabled on every user table' : `missing on ${result.schema.rls.missing.join(', ')}`}`,
    );
  }
  process.exit(result.schema && !result.schema.ready ? 1 : 0);
}
