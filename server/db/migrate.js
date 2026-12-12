/**
 * Supabase migration runner.
 *
 *   SUPABASE_DB_URL=postgres://... npm run db:migrate
 *
 * Applies every server/db/migrations/*.sql file that has not been recorded in
 * public.schema_migrations, inside a transaction, in filename order. Re-running
 * is safe: applied versions are skipped.
 *
 * Set DATABASE_SSL=disable for a local Postgres without TLS.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { DB_REQUIRED_ENV } from './errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

export function connectionString(env = process.env) {
  return (
    env.SUPABASE_DB_URL ||
    env.SUPABASE_POOLER_URL ||
    env.DATABASE_URL ||
    ''
  ).trim();
}

export async function listMigrations() {
  const entries = await fs.readdir(MIGRATIONS_DIR);
  return entries.filter((name) => name.endsWith('.sql')).sort();
}

export async function runMigrations({ env = process.env, log = console.log } = {}) {
  const url = connectionString(env);
  if (!url) {
    return {
      ok: false,
      applied: [],
      skipped: [],
      error: `No database connection string. Set ${DB_REQUIRED_ENV[0]} (Supabase → Project Settings → Database → Connection string).`,
    };
  }

  const client = new pg.Client({
    connectionString: url,
    ssl: env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });

  const applied = [];
  const skipped = [];

  try {
    await client.connect();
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
        await client.query('rollback');
        throw new Error(`${file}: ${error.message}`);
      }
    }

    return { ok: true, applied, skipped, error: null };
  } catch (error) {
    return { ok: false, applied, skipped, error: error.message };
  } finally {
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
  process.exit(0);
}
