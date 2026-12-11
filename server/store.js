import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Small JSON document store.
 *
 * This keeps the first release dependency-free and easy to run anywhere. It is
 * intentionally isolated behind readDb()/mutate() so the project can move to
 * Postgres/Supabase (or Paystack-backed wallets) without touching the routes.
 *
 * NOTE: the AppJet free plan has no persistent disk, so data written here can be
 * reset on redeploy. Swap DATA_DIR for a managed database before going live.
 */

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const EMPTY = {
  users: [],
  sessions: [],
  generations: [],
  transactions: [],
};

let cache = null;
let writeChain = Promise.resolve();

async function load() {
  if (cache) return cache;
  try {
    const raw = await fs.readFile(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    cache = { ...structuredClone(EMPTY), ...parsed };
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[store] could not read database, starting fresh:', error.message);
    }
    cache = structuredClone(EMPTY);
  }
  return cache;
}

export async function readDb() {
  return load();
}

export async function mutate(mutator) {
  const db = await load();
  const result = await mutator(db);
  writeChain = writeChain.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = `${DB_FILE}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await fs.rename(tmp, DB_FILE);
  });
  try {
    await writeChain;
  } catch (error) {
    console.error('[store] write failed:', error.message);
  }
  return result;
}

export function pruneExpired(db) {
  const now = Date.now();
  db.sessions = db.sessions.filter((session) => session.expiresAt > now);
  return db;
}
