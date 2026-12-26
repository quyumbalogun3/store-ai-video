import { DB_REQUIRED_ENV, DbConflictError, DbUnavailableError } from './errors.js';
import {
  advertisingColumns,
  fileColumns,
  generationColumns,
  presenterJobColumns,
  toAdvertisingJob,
  toFile,
  toGeneration,
  toPresenterJob,
  toTransaction,
  toUser,
  transactionColumns,
  userInsert,
} from './mappers.js';
import { UUID_RE, insertSql, selectSql, updateSql } from './sql.js';
import { createSchemaInspector } from './schema.js';

/**
 * Supabase PostgreSQL repository.
 *
 * The connection string is the database owner/role connection (Supabase:
 * Project Settings → Database → Connection string → Session pooler). The server
 * therefore authenticates once, and every query is scoped by user_id so a
 * customer can only ever reach their own rows. Row Level Security in
 * 0001_init.sql is the second line of defence for direct client access.
 */

const MIGRATION_HINT =
  'Create the tables first: run `npm run db:migrate` with DATABASE_URL set, or paste server/db/migrations/0001_init.sql into the Supabase SQL editor.';

const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  '08000',
  '08001',
  '08003',
  '08006',
  '57P01',
  '57P02',
  '57P03',
  '53300',
  '28P01',
  '3D000',
  '42P01',
]);

function translate(error) {
  const code = error?.code ?? '';
  if (code === '23505') {
    return new DbConflictError('That record already exists.', { code: 'conflict' });
  }
  if (UNAVAILABLE_CODES.has(code)) {
    const hint = code === '42P01' ? MIGRATION_HINT : 'Check DATABASE_URL and that the database is reachable.';
    return new DbUnavailableError(`The database is not available (${code || 'connection error'}).`, {
      hint,
      cause: error,
    });
  }
  if (/timeout/i.test(error?.message ?? '')) {
    return new DbUnavailableError('The database did not respond in time.', {
      hint: 'Check DATABASE_URL, the pooler port (5432) and project status.',
      cause: error,
    });
  }
  return error;
}

export function createPostgresRepo({ connectionString, label = 'supabase', ssl: sslConfig = undefined } = {}) {
  let pool = null;
  let PoolCtor = null;
  let lastError = null;

  async function loadDriver() {
    if (PoolCtor) return PoolCtor;
    try {
      const mod = await import('pg');
      PoolCtor = mod.default?.Pool ?? mod.Pool;
      if (typeof PoolCtor !== 'function') throw new Error('pg did not expose Pool');
      return PoolCtor;
    } catch (error) {
      throw new DbUnavailableError('The PostgreSQL driver "pg" is not installed.', {
        hint: 'npm install pg',
        cause: error,
      });
    }
  }

  async function ensurePool() {
    if (pool) return pool;
    const Pool = await loadDriver();
    const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(connectionString);
    pool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 8000,
      allowExitOnIdle: true,
      // TLS comes from server/db/config.js: pinned to the Supabase CA when one is
      // supplied, otherwise encrypted without pinning the managed pooler chain.
      ssl: sslConfig === false ? undefined : sslConfig ?? (isLocal ? undefined : { rejectUnauthorized: false }),
      options: '-c statement_timeout=8000',
    });
    pool.on('error', (error) => {
      lastError = error.message;
      console.warn('[db] idle client error:', error.message);
    });
    return pool;
  }

  async function run(text, params = []) {
    const client = await ensurePool();
    try {
      return await client.query(text, params);
    } catch (error) {
      throw translate(error);
    }
  }

  const describeSchema = createSchemaInspector((text, params) => run(text, params));

  async function schemaState() {
    try {
      return await describeSchema();
    } catch {
      return null;
    }
  }

  async function schemaReady() {
    const schema = await schemaState();
    return schema?.ready === true;
  }

  const repo = {
    mode: label,
    driver: 'postgres',
    persistence: 'permanent',

    async init() {
      await run('select 1');
      const schema = await schemaState();
      const ready = schema?.ready === true;
      if (!ready) console.warn(`[db] connected, but tables are missing. ${MIGRATION_HINT}`);
      return { ...(await repo.health()), schemaReady: ready, schema };
    },

    async close() {
      if (pool) {
        const current = pool;
        pool = null;
        await current.end().catch(() => {});
      }
    },

    async health() {
      try {
        await run('select 1');
        const schema = await schemaState();
        const ready = schema?.ready === true;
        return {
          mode: label,
          driver: 'postgres',
          configured: true,
          connected: true,
          schemaReady: ready,
          schema,
          persistence: 'permanent',
          missing: [],
          error: null,
          note: ready ? null : MIGRATION_HINT,
        };
      } catch (error) {
        return {
          mode: label,
          driver: 'postgres',
          configured: true,
          connected: false,
          schemaReady: false,
          schema: null,
          persistence: 'permanent',
          missing: [],
          error: error.message,
          note: error.hint ?? 'Check DATABASE_URL (or SUPABASE_DB_URL).',
        };
      }
    },

    // ── accounts ────────────────────────────────────────────────────────────
    async createUser({ name, email, passwordHash }) {
      const { text, params } = insertSql('public.profiles', userInsert({ name, email, passwordHash }));
      try {
        const { rows } = await run(text, params);
        return toUser(rows[0]);
      } catch (error) {
        if (error.code === 'conflict' || /duplicate key/i.test(error.message)) {
          throw new DbConflictError('An account with that email already exists.', { code: 'email_taken' });
        }
        throw error;
      }
    },

    async findUserByEmail(email) {
      const { rows } = await run('select * from public.profiles where lower(email) = lower($1) limit 1', [email]);
      return toUser(rows[0]);
    },

    async findUserById(id) {
      if (!UUID_RE.test(String(id))) return null;
      const { rows } = await run('select * from public.profiles where id = $1 limit 1', [id]);
      return toUser(rows[0]);
    },

    // ── sessions ────────────────────────────────────────────────────────────
    async createSession({ tokenHash, userId, expiresAt }) {
      await run(
        `insert into public.sessions (token_hash, user_id, expires_at)
         values ($1, $2, $3)
         on conflict (token_hash) do update set expires_at = excluded.expires_at`,
        [tokenHash, userId, new Date(expiresAt)],
      );
      return { tokenHash, userId, expiresAt };
    },

    async findSessionUser(tokenHash) {
      const { rows } = await run(
        `select p.* from public.sessions s
           join public.profiles p on p.id = s.user_id
          where s.token_hash = $1 and s.expires_at > now()
          limit 1`,
        [tokenHash],
      );
      return toUser(rows[0]);
    },

    async deleteSession(tokenHash) {
      await run('delete from public.sessions where token_hash = $1', [tokenHash]);
      return true;
    },

    async pruneSessions() {
      const { rowCount } = await run('delete from public.sessions where expires_at <= now()');
      return rowCount ?? 0;
    },

    // ── wallet ──────────────────────────────────────────────────────────────
    async getWallet(userId) {
      if (!UUID_RE.test(String(userId))) return { balanceKobo: 0 };
      const { rows } = await run('select wallet_balance_kobo from public.profiles where id = $1', [userId]);
      return { balanceKobo: Number(rows[0]?.wallet_balance_kobo ?? 0) };
    },

    async listTransactions(userId, limit = 50) {
      const { text, params } = selectSql(
        'public.wallet_transactions',
        { user_id: userId },
        { order: 'created_at desc', limit },
      );
      const { rows } = await run(text, params);
      return rows.map(toTransaction);
    },

    async addTransaction(transaction) {
      const values = transactionColumns(transaction);
      const { text, params } = insertSql('public.wallet_transactions', values);
      const client = await ensurePool();
      const conn = await client.connect();
      try {
        await conn.query('begin');
        /* A credit with a negative amount (a charge) must never be applied as a
           top-up; only positive topups/refunds raise the balance. */
        if (transaction.status === 'succeeded' && transaction.kind === 'charge' && Number(transaction.amountKobo) > 0) {
          throw new DbConflictError('Charges must be recorded through debitWallet.', { code: 'invalid_charge' });
        }
        const { rows } = await conn.query(text, params);
        if (rows[0].status === 'succeeded' && (rows[0].kind === 'topup' || rows[0].kind === 'refund') && Number(rows[0].amount_kobo) > 0) {
          await conn.query(
            `update public.profiles
                set wallet_balance_kobo = wallet_balance_kobo + $1, updated_at = now()
              where id = $2`,
            [rows[0].amount_kobo, rows[0].user_id],
          );
        }
        await conn.query('commit');
        return toTransaction(rows[0]);
      } catch (error) {
        await conn.query('rollback').catch(() => {});
        throw translate(error);
      } finally {
        conn.release();
      }
    },

    /**
     * Atomic wallet charge. Returns { charged: false, balanceKobo } when the
     * balance does not cover the amount (the balance is never allowed to go
     * negative). A repeated reference throws DbConflictError so a retried
     * request can never be charged twice.
     */
    async debitWallet({ userId, amountKobo, reference, description = null, kind = 'charge' }) {
      const amount = Math.max(0, Math.round(Number(amountKobo) || 0));
      if (!UUID_RE.test(String(userId))) return { charged: false, balanceKobo: 0 };
      if (amount <= 0) return { charged: true, balanceKobo: (await repo.getWallet(userId)).balanceKobo, amountKobo: 0 };
      const client = await ensurePool();
      const conn = await client.connect();
      try {
        await conn.query('begin');
        const debit = await conn.query(
          `update public.profiles
              set wallet_balance_kobo = wallet_balance_kobo - $1, updated_at = now()
            where id = $2 and wallet_balance_kobo >= $1
        returning wallet_balance_kobo`,
          [amount, userId],
        );
        if (!debit.rows.length) {
          const current = await conn.query('select wallet_balance_kobo from public.profiles where id = $1', [userId]);
          await conn.query('rollback');
          return { charged: false, balanceKobo: Number(current.rows[0]?.wallet_balance_kobo ?? 0), amountKobo: amount };
        }
        const inserted = await conn.query(
          `insert into public.wallet_transactions (user_id, kind, amount_kobo, status, reference, description)
           values ($1, $2, $3, 'succeeded', $4, $5)
           returning *`,
          [userId, kind, -amount, reference, description],
        );
        await conn.query('commit');
        return {
          charged: true,
          amountKobo: amount,
          balanceKobo: Number(debit.rows[0].wallet_balance_kobo),
          transaction: toTransaction(inserted.rows[0]),
        };
      } catch (error) {
        await conn.query('rollback').catch(() => {});
        throw translate(error);
      } finally {
        conn.release();
      }
    },

    /** Atomic hold for a real Full-Body Presenter generation. */
    async reserveWallet({ userId, amountKobo, reference, description = null }) {
      const amount = Math.round(Number(amountKobo) || 0);
      if (!UUID_RE.test(String(userId))) return { reserved: false, amountKobo: amount, balanceKobo: 0 };
      if (amount <= 0) return { reserved: false, amountKobo: 0, balanceKobo: (await repo.getWallet(userId)).balanceKobo };
      const client = await ensurePool();
      const conn = await client.connect();
      try {
        await conn.query('begin');
        const duplicate = await conn.query('select 1 from public.wallet_transactions where reference = $1', [reference]);
        if (duplicate.rows.length) throw new DbConflictError('That transaction reference was already recorded.', { code: 'duplicate_reference' });
        const debit = await conn.query(
          `update public.profiles
              set wallet_balance_kobo = wallet_balance_kobo - $1, updated_at = now()
            where id = $2 and wallet_balance_kobo >= $1
        returning wallet_balance_kobo`,
          [amount, userId],
        );
        if (!debit.rows.length) {
          const current = await conn.query('select wallet_balance_kobo from public.profiles where id = $1', [userId]);
          await conn.query('rollback');
          return { reserved: false, amountKobo: amount, balanceKobo: Number(current.rows[0]?.wallet_balance_kobo ?? 0) };
        }
        const inserted = await conn.query(
          `insert into public.wallet_transactions (user_id, kind, amount_kobo, status, reference, description)
           values ($1, 'charge', $2, 'pending', $3, $4)
           returning *`,
          [userId, -amount, reference, description],
        );
        await conn.query('commit');
        return {
          reserved: true,
          amountKobo: amount,
          balanceKobo: Number(debit.rows[0].wallet_balance_kobo),
          transaction: toTransaction(inserted.rows[0]),
        };
      } catch (error) {
        await conn.query('rollback').catch(() => {});
        throw translate(error);
      } finally {
        conn.release();
      }
    },

    async captureWallet({ userId, reference }) {
      if (!UUID_RE.test(String(userId))) return { captured: false };
      const client = await ensurePool();
      const conn = await client.connect();
      try {
        await conn.query('begin');
        const found = await conn.query(
          "select * from public.wallet_transactions where user_id = $1 and reference = $2 and kind = 'charge' for update",
          [userId, reference],
        );
        const row = found.rows[0];
        if (!row || row.status === 'failed') {
          await conn.query('rollback');
          return { captured: false };
        }
        if (row.status === 'succeeded') {
          await conn.query('commit');
          return { captured: true, capturedKobo: Math.abs(Number(row.amount_kobo) || 0), transaction: toTransaction(row) };
        }
        if (row.status !== 'pending') {
          await conn.query('rollback');
          return { captured: false, transaction: toTransaction(row) };
        }
        const updated = await conn.query(
          "update public.wallet_transactions set status = 'succeeded' where id = $1 returning *",
          [row.id],
        );
        await conn.query('commit');
        return { captured: true, capturedKobo: Math.abs(Number(updated.rows[0].amount_kobo) || 0), transaction: toTransaction(updated.rows[0]) };
      } catch (error) {
        await conn.query('rollback').catch(() => {});
        throw translate(error);
      } finally {
        conn.release();
      }
    },

    async releaseWallet({ userId, reference, releaseReference, description = null }) {
      if (!UUID_RE.test(String(userId))) return { released: false, refundedKobo: 0 };
      const client = await ensurePool();
      const conn = await client.connect();
      try {
        await conn.query('begin');
        const found = await conn.query(
          "select * from public.wallet_transactions where user_id = $1 and reference = $2 and kind = 'charge' for update",
          [userId, reference],
        );
        const row = found.rows[0];
        if (!row) {
          await conn.query('rollback');
          return { released: false, refundedKobo: 0 };
        }
        if (row.status === 'failed') {
          await conn.query('commit');
          return { released: true, refundedKobo: 0, alreadyReleased: true };
        }
        if (row.status !== 'pending') {
          await conn.query('rollback');
          return { released: false, refundedKobo: 0, captured: true };
        }
        const duplicate = await conn.query('select 1 from public.wallet_transactions where reference = $1', [releaseReference]);
        if (duplicate.rows.length) throw new DbConflictError('That release reference was already recorded.', { code: 'duplicate_reference' });
        const amount = Math.abs(Number(row.amount_kobo) || 0);
        await conn.query("update public.wallet_transactions set status = 'failed' where id = $1", [row.id]);
        const credit = await conn.query(
          'update public.profiles set wallet_balance_kobo = wallet_balance_kobo + $1, updated_at = now() where id = $2 returning wallet_balance_kobo',
          [amount, userId],
        );
        const refund = await conn.query(
          `insert into public.wallet_transactions (user_id, kind, amount_kobo, status, reference, description)
           values ($1, 'refund', $2, 'succeeded', $3, $4)
           returning *`,
          [userId, amount, releaseReference, description],
        );
        await conn.query('commit');
        return {
          released: true,
          refundedKobo: amount,
          balanceKobo: Number(credit.rows[0]?.wallet_balance_kobo ?? 0),
          refund: toTransaction(refund.rows[0]),
        };
      } catch (error) {
        await conn.query('rollback').catch(() => {});
        throw translate(error);
      } finally {
        conn.release();
      }
    },

    // ── generations ─────────────────────────────────────────────────────────
    async createGeneration(generation) {
      const values = generationColumns(generation);
      const { text, params } = insertSql('public.generations', values);
      const { rows } = await run(text, params);
      return toGeneration(rows[0]);
    },

    async findGenerationByIdempotencyKey(userId, key) {
      if (!UUID_RE.test(String(userId)) || !key) return null;
      const { rows } = await run(
        'select * from public.generations where user_id = $1 and idempotency_key = $2 limit 1',
        [userId, String(key)],
      );
      return toGeneration(rows[0]);
    },

    async findActiveGeneration(userId) {
      if (!UUID_RE.test(String(userId))) return null;
      const { rows } = await run(
        `select * from public.generations
          where user_id = $1 and status in ('queued', 'processing') and provider_model = $2
          order by created_at desc limit 1`,
        [userId, 'wavespeed-ai/infinitetalk-fast'],
      );
      return toGeneration(rows[0]);
    },

    async getGeneration(id, userId) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return null;
      const { rows } = await run('select * from public.generations where id = $1 and user_id = $2 limit 1', [id, userId]);
      return toGeneration(rows[0]);
    },

    async listGenerations(userId, limit = 50) {
      if (!UUID_RE.test(String(userId))) return [];
      const { text, params } = selectSql(
        'public.generations',
        { user_id: userId },
        { order: 'created_at desc', limit },
      );
      const { rows } = await run(text, params);
      return rows.map(toGeneration);
    },

    async updateGeneration(id, userId, patch) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return null;
      const values = generationColumns({ ...patch, updatedAt: new Date() });
      delete values.id;
      if (!Object.keys(values).length) return repo.getGeneration(id, userId);
      const { text, params } = updateSql('public.generations', values, { id, user_id: userId });
      const { rows } = await run(text, params);
      return toGeneration(rows[0]);
    },

    // ── advertising jobs ────────────────────────────────────────────────────
    async createAdvertisingJob(job) {
      const values = advertisingColumns(job);
      const { text, params } = insertSql('public.advertising_jobs', values);
      const { rows } = await run(text, params);
      return toAdvertisingJob(rows[0]);
    },

    async getAdvertisingJob(id, userId) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return null;
      const { rows } = await run(
        'select * from public.advertising_jobs where id = $1 and user_id = $2 limit 1',
        [id, userId],
      );
      return toAdvertisingJob(rows[0]);
    },

    async listAdvertisingJobs(userId, limit = 50) {
      if (!UUID_RE.test(String(userId))) return [];
      const { text, params } = selectSql(
        'public.advertising_jobs',
        { user_id: userId },
        { order: 'created_at desc', limit },
      );
      const { rows } = await run(text, params);
      return rows.map(toAdvertisingJob);
    },

    async updateAdvertisingJob(id, userId, patch) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return null;
      const values = advertisingColumns({ ...patch, updatedAt: new Date() });
      if (!Object.keys(values).length) return repo.getAdvertisingJob(id, userId);
      const { text, params } = updateSql('public.advertising_jobs', values, { id, user_id: userId });
      const { rows } = await run(text, params);
      return toAdvertisingJob(rows[0]);
    },

    // ── full-body presenter jobs ────────────────────────────────────────────
    async createPresenterJob(job) {
      const values = presenterJobColumns(job);
      const { text, params } = insertSql('public.full_body_presenter_jobs', values);
      const { rows } = await run(text, params);
      return toPresenterJob(rows[0]);
    },

    async findPresenterJobByIdempotencyKey(userId, key) {
      if (!key || !UUID_RE.test(String(userId))) return null;
      const { rows } = await run(
        'select * from public.full_body_presenter_jobs where user_id = $1 and idempotency_key = $2 limit 1',
        [userId, key],
      );
      return toPresenterJob(rows[0]);
    },

    async findActivePresenterJob(userId) {
      if (!UUID_RE.test(String(userId))) return null;
      const { rows } = await run(
        "select * from public.full_body_presenter_jobs where user_id = $1 and status in ('queued', 'processing') order by created_at desc limit 1",
        [userId],
      );
      return toPresenterJob(rows[0]);
    },

    async getPresenterJob(id, userId) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return null;
      const { rows } = await run(
        'select * from public.full_body_presenter_jobs where id = $1 and user_id = $2 limit 1',
        [id, userId],
      );
      return toPresenterJob(rows[0]);
    },

    async listPresenterJobs(userId, limit = 50) {
      if (!UUID_RE.test(String(userId))) return [];
      const { text, params } = selectSql(
        'public.full_body_presenter_jobs',
        { user_id: userId },
        { order: 'created_at desc', limit },
      );
      const { rows } = await run(text, params);
      return rows.map(toPresenterJob);
    },

    async updatePresenterJob(id, userId, patch) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return null;
      const values = presenterJobColumns({ ...patch, updatedAt: new Date() });
      if (!Object.keys(values).length) return repo.getPresenterJob(id, userId);
      const { text, params } = updateSql('public.full_body_presenter_jobs', values, { id, user_id: userId });
      const { rows } = await run(text, params);
      return toPresenterJob(rows[0]);
    },

    // ── files ───────────────────────────────────────────────────────────────
    async createFile(file) {
      const { text, params } = insertSql('public.media_files', fileColumns(file));
      const { rows } = await run(text, params);
      return toFile(rows[0]);
    },

    async getFile(id, userId) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return null;
      const { rows } = await run('select * from public.media_files where id = $1 and user_id = $2 limit 1', [id, userId]);
      return toFile(rows[0]);
    },

    async listFiles(userId, { kind = null, limit = 100 } = {}) {
      if (!UUID_RE.test(String(userId))) return [];
      const where = { user_id: userId };
      if (kind) where.kind = kind;
      const { text, params } = selectSql('public.media_files', where, { order: 'created_at desc', limit });
      const { rows } = await run(text, params);
      return rows.map(toFile);
    },

    async deleteFile(id, userId) {
      if (!UUID_RE.test(String(id)) || !UUID_RE.test(String(userId))) return false;
      const { rowCount } = await run('delete from public.media_files where id = $1 and user_id = $2', [id, userId]);
      return (rowCount ?? 0) > 0;
    },

    /** Diagnostics only: last observed pool error, never exposed to clients. */
    get lastError() {
      return lastError;
    },
  };

  return repo;
}

export { DB_REQUIRED_ENV, MIGRATION_HINT };
