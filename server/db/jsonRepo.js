import { randomUUID } from 'node:crypto';
import { mutate, readDb } from '../store.js';
import { DB_REQUIRED_ENV, DbConflictError } from './errors.js';

/**
 * Temporary JSON-file repository.
 *
 * Used only when no Supabase connection string is configured, so the site keeps
 * working during local development. It is NOT permanent storage: on AppJet's
 * free plan DATA_DIR is wiped on every redeploy, and `health()` reports that
 * honestly so the UI never claims data is safe.
 */

const now = () => new Date().toISOString();

async function load() {
  const db = await readDb();
  db.users ??= [];
  db.sessions ??= [];
  db.generations ??= [];
  db.transactions ??= [];
  db.files ??= [];
  return db;
}

const ownedGeneration = (db, id, userId) =>
  db.generations.find((row) => row.id === id && row.userId === userId) ?? null;
const ownedAdvertisingJob = (db, id, userId) =>
  (db.advertisingJobs ?? []).find((row) => row.id === id && row.userId === userId) ?? null;

const ownedFile = (db, id, userId) => db.files.find((row) => row.id === id && row.userId === userId) ?? null;

export function createJsonRepo() {
  return {
    mode: 'local-json',
    driver: 'json-file',
    persistence: 'ephemeral',

    async init() {
      await load();
      return this.health();
    },

    async close() {},

    async health() {
      return {
        mode: 'local-json',
        driver: 'json-file',
        configured: false,
        connected: true,
        schemaReady: false,
        persistence: 'ephemeral',
        missing: [...DB_REQUIRED_ENV],
        error: null,
        note: 'Temporary JSON file. Add SUPABASE_DB_URL to switch to permanent Supabase storage.',
      };
    },

    // ── accounts ────────────────────────────────────────────────────────────
    async createUser({ name, email, passwordHash }) {
      return mutate((db) => {
        db.users ??= [];
        const exists = db.users.some((user) => user.email.toLowerCase() === email.toLowerCase());
        if (exists) throw new DbConflictError('An account with that email already exists.', { code: 'email_taken' });
        const user = {
          id: randomUUID(),
          name,
          email: email.toLowerCase(),
          passwordHash,
          walletBalanceKobo: 0,
          createdAt: now(),
        };
        db.users.push(user);
        return { ...user };
      });
    },

    async findUserByEmail(email) {
      const db = await load();
      const user = db.users.find((row) => row.email.toLowerCase() === String(email).toLowerCase());
      return user ? { ...user } : null;
    },

    async findUserById(id) {
      const db = await load();
      const user = db.users.find((row) => row.id === id);
      return user ? { ...user } : null;
    },

    // ── sessions ────────────────────────────────────────────────────────────
    async createSession({ tokenHash, userId, expiresAt }) {
      return mutate((db) => {
        db.sessions ??= [];
        db.sessions = db.sessions.filter((row) => row.tokenHash !== tokenHash);
        const session = { tokenHash, userId, createdAt: now(), expiresAt };
        db.sessions.push(session);
        return { ...session };
      });
    },

    async findSessionUser(tokenHash) {
      const db = await load();
      const session = db.sessions.find((row) => row.tokenHash === tokenHash);
      if (!session) return null;
      if (session.expiresAt <= Date.now()) return null;
      const user = db.users.find((row) => row.id === session.userId);
      return user ? { ...user } : null;
    },

    async deleteSession(tokenHash) {
      return mutate((db) => {
        db.sessions = (db.sessions ?? []).filter((row) => row.tokenHash !== tokenHash);
        return true;
      });
    },

    async pruneSessions() {
      return mutate((db) => {
        const before = (db.sessions ?? []).length;
        db.sessions = (db.sessions ?? []).filter((row) => row.expiresAt > Date.now());
        return before - db.sessions.length;
      });
    },

    // ── wallet ──────────────────────────────────────────────────────────────
    async getWallet(userId) {
      const db = await load();
      const user = db.users.find((row) => row.id === userId);
      return { balanceKobo: user?.walletBalanceKobo ?? 0 };
    },

    async listTransactions(userId, limit = 50) {
      const db = await load();
      return db.transactions
        .filter((row) => row.userId === userId)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },

    async addTransaction(transaction) {
      return mutate((db) => {
        db.transactions ??= [];
        if (db.transactions.some((row) => row.reference === transaction.reference)) {
          throw new DbConflictError('That transaction reference was already recorded.', { code: 'duplicate_reference' });
        }
        const row = { id: randomUUID(), createdAt: now(), ...transaction };
        db.transactions.push(row);
        if (row.status === 'succeeded' && (row.kind === 'topup' || row.kind === 'refund')) {
          const user = db.users.find((entry) => entry.id === row.userId);
          if (user) user.walletBalanceKobo = Math.max(0, (user.walletBalanceKobo ?? 0) + row.amountKobo);
        }
        return { ...row };
      });
    },

    // ── generations ─────────────────────────────────────────────────────────
    async createGeneration(generation) {
      return mutate((db) => {
        db.generations ??= [];
        const stamp = now();
        const row = { id: randomUUID(), createdAt: stamp, updatedAt: stamp, ...generation };
        db.generations.push(row);
        return { ...row };
      });
    },

    async getGeneration(id, userId) {
      const db = await load();
      const row = ownedGeneration(db, id, userId);
      return row ? { ...row } : null;
    },

    async listGenerations(userId, limit = 50) {
      const db = await load();
      return db.generations
        .filter((row) => row.userId === userId)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },

    async updateGeneration(id, userId, patch) {
      return mutate((db) => {
        const row = ownedGeneration(db, id, userId);
        if (!row) return null;
        Object.assign(row, patch, { updatedAt: now() });
        return { ...row };
      });
    },

    // ── advertising jobs ────────────────────────────────────────────────────
    async createAdvertisingJob(job) {
      return mutate((db) => {
        db.advertisingJobs ??= [];
        const stamp = now();
        const row = { id: randomUUID(), createdAt: stamp, updatedAt: stamp, ...job };
        db.advertisingJobs.push(row);
        return { ...row };
      });
    },

    async getAdvertisingJob(id, userId) {
      const db = await load();
      const row = ownedAdvertisingJob(db, id, userId);
      return row ? { ...row } : null;
    },

    async listAdvertisingJobs(userId, limit = 50) {
      const db = await load();
      return (db.advertisingJobs ?? [])
        .filter((row) => row.userId === userId)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },

    async updateAdvertisingJob(id, userId, patch) {
      return mutate((db) => {
        const row = ownedAdvertisingJob(db, id, userId);
        if (!row) return null;
        Object.assign(row, patch, { updatedAt: now() });
        return { ...row };
      });
    },

    // ── files ───────────────────────────────────────────────────────────────
    async createFile(file) {
      return mutate((db) => {
        db.files ??= [];
        const row = { id: randomUUID(), createdAt: now(), ...file };
        db.files.push(row);
        return { ...row };
      });
    },

    async getFile(id, userId) {
      const db = await load();
      const row = ownedFile(db, id, userId);
      return row ? { ...row } : null;
    },

    async listFiles(userId, { kind = null, limit = 100 } = {}) {
      const db = await load();
      return db.files
        .filter((row) => row.userId === userId && (!kind || row.kind === kind))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },

    async deleteFile(id, userId) {
      return mutate((db) => {
        const before = (db.files ?? []).length;
        db.files = (db.files ?? []).filter((row) => !(row.id === id && row.userId === userId));
        return db.files.length < before;
      });
    },
  };
}
