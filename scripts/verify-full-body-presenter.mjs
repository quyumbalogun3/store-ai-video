/**
 * Full-Body Presenter Phase 1 verification.
 *
 * Proves, without spending money or calling Heygen, that:
 *   - the isolated adapter is disabled by default and refuses honestly;
 *   - mock mode returns test-only jobs and never invents a video URL;
 *   - mocked jobs never reserve/capture wallet funds;
 *   - live-style reserve → capture happens only after verified completion, and
 *     failure/refund releases a hold exactly once;
 *   - completed videos are archived privately with signed-URL-ready file rows;
 *   - HTTP APIs enforce auth, input validation and owner-only job access;
 *   - migration 0006 enables RLS with owner-only policies.
 *
 * Run with: npm test
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HEYGEN_AVATAR_MODEL,
  HEYGEN_AVATAR_MODEL_NAME,
  HEYGEN_AVATAR_PROVIDER_ID,
  HEYGEN_AVATAR_RESOLUTION,
  avatarProviderStatus,
  createHeyGenAvatarAdapter,
} from '../server/services/providers/heygenAvatar.js';
import {
  HEYGEN_USER_ME_ENDPOINT,
  checkHeyGenAuthentication,
} from '../server/services/providers/heygenAuthCheck.js';
import {
  PRESENTER_MAX_SECONDS,
  PresenterInsufficientFundsError,
  createFullBodyPresenterService,
} from '../server/services/fullBodyPresenter.js';
import { listMigrations } from '../server/db/migrate.js';
import {
  EXPECTED_TABLES,
  USER_SCOPED_TABLES,
  createSchemaInspector,
} from '../server/db/schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 4021;
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const imageDataUrl = `data:image/png;base64,${PNG_1PX}`;
const MP4_BYTES = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(32, 1)]);

function withEnv(values, fn) {
  const saved = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  const restore = () => {
    for (const key of Object.keys(values)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') return result.finally(restore);
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

/* ---------------- adapter contract ---------------- */

const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = async (...args) => {
  fetchCalls += 1;
  return realFetch(...args);
};

async function adapterChecks() {
  console.log('\nProvider adapter (HeyGen Avatar, disabled/mock only)');
  await withEnv({ HEYGEN_API_KEY: undefined, HEYGEN_API_BASE_URL: undefined }, () => {
    const status = avatarProviderStatus({});
    check('missing key → provider not connected', status.configured === false && status.connected === false && status.ready === false && status.liveEnabled === false);
    check('model identity is HeyGen Avatar 6 Turbo 1080p', status.modelName === HEYGEN_AVATAR_MODEL_NAME && status.model === HEYGEN_AVATAR_MODEL && status.resolution === HEYGEN_AVATAR_RESOLUTION && status.id === HEYGEN_AVATAR_PROVIDER_ID);
    check('status exposes no secret fields', !/apiKey|authorization|x-api-key/i.test(JSON.stringify(status)));
  });

  const disabled = createHeyGenAvatarAdapter();
  check('default adapter is disabled and not live', disabled.mode === 'disabled' && disabled.isMock === false && disabled.live === false);
  let refused = null;
  try {
    await disabled.submit({});
  } catch (error) {
    refused = error;
  }
  check('disabled adapter refuses to submit', refused?.code === 'provider_not_connected' && /Provider not connected/i.test(refused.message));
  let mockRefused = null;
  try {
    disabled.mockComplete('x');
  } catch (error) {
    mockRefused = error;
  }
  check('disabled adapter has no mock completion helper', mockRefused instanceof Error && /only available/i.test(mockRefused.message));

  const mock = createHeyGenAvatarAdapter({ mode: 'mock', mockFixtures: { durationSeconds: 12.4, videoBuffer: MP4_BYTES } });
  check('explicit mock adapter is test-only', mock.isMock === true && mock.mode === 'mock' && mock.live === false);
  const submitted = await mock.submit({});
  check('mock submit returns a processing mock job (no real network)', submitted.mock === true && submitted.providerStatus === 'processing' && /^mock-heygen-/.test(submitted.providerJobId));
  check('mock submit makes no outbound fetch call', fetchCalls === 0);
  const completed = mock.mockComplete(submitted.providerJobId);
  check('mock completion returns only supplied fixture bytes and no fake video URL', completed.providerStatus === 'completed' && completed.videoUrl === undefined && Buffer.isBuffer(completed.videoBuffer));
  const noFixture = createHeyGenAvatarAdapter({ mode: 'mock' }).mockComplete('x');
  check('mock completion without fixture never invents a video', noFixture.videoUrl === undefined && noFixture.videoBuffer === undefined);
  const failed = mock.mockFail(submitted.providerJobId, { code: 'generation_failed', message: 'Rejected for test' });
  check('mock failure helper reports failed status', failed.providerStatus === 'failed' && failed.failureCode === 'generation_failed');
  globalThis.fetch = realFetch;
}

/* ---------------- read-only credential check ---------------- */

async function authCheckChecks() {
  console.log('\nHeyGen read-only authentication check');
  const secret = 'test-heygen-secret-key';
  const accountData = '{"data":{"email":"private@example.com","username":"private-user"}}';
  const keys = (body) => Object.keys(body).sort().join(',');

  const configured = avatarProviderStatus({ HEYGEN_API_KEY: secret });
  check('saved key presence never enables live transportation', configured.keyPresent === true && configured.liveEnabled === false && configured.ready === false && configured.connected === false && /disabled/i.test(configured.message));

  let missingFetchCalled = false;
  const missing = await checkHeyGenAuthentication({
    env: {},
    fetchImpl: async () => {
      missingFetchCalled = true;
      return new Response(accountData, { status: 200 });
    },
  });
  check('missing key fails safely without an outbound call', missing.httpStatus === 503 && missing.body.authenticated === false && keys(missing.body) === 'authenticated,message' && /not configured/i.test(missing.body.message) && missingFetchCalled === false);

  const calls = [];
  const success = await checkHeyGenAuthentication({
    env: { HEYGEN_API_KEY: secret },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(accountData, { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const sentHeaders = new Headers(calls[0]?.init?.headers);
  check('calls exact official endpoint with GET and X-Api-Key', calls.length === 1 && calls[0].url === 'https://api.heygen.com/v3/users/me' && HEYGEN_USER_ME_ENDPOINT === 'https://api.heygen.com/v3/users/me' && calls[0].init.method === 'GET' && sentHeaders.get('x-api-key') === secret && calls[0].init.body === undefined && calls[0].init.redirect === 'error');
  check('success returns only authenticated/message without key or account data', success.httpStatus === 200 && success.body.authenticated === true && keys(success.body) === 'authenticated,message' && !JSON.stringify(success).includes(secret) && !JSON.stringify(success).includes('private@example.com') && !JSON.stringify(success).includes('private-user'));

  const rejected = await checkHeyGenAuthentication({
    env: { HEYGEN_API_KEY: secret },
    fetchImpl: async () => new Response(accountData, { status: 401 }),
  });
  check('rejected key returns a safe failure message only', rejected.httpStatus === 502 && rejected.body.authenticated === false && keys(rejected.body) === 'authenticated,message' && /rejected the API key/i.test(rejected.body.message) && !JSON.stringify(rejected).includes(secret) && !JSON.stringify(rejected).includes('private@example.com'));

  const unreachable = await checkHeyGenAuthentication({
    env: { HEYGEN_API_KEY: secret },
    fetchImpl: async () => { throw new TypeError('network failure'); },
  });
  check('network failure returns a safe error without leaking internals', unreachable.httpStatus === 502 && unreachable.body.authenticated === false && keys(unreachable.body) === 'authenticated,message' && !/network failure|test-heygen/i.test(JSON.stringify(unreachable)));
}

/* ---------------- in-memory service repo ---------------- */

function makeRepo() {
  const files = new Map();
  const jobs = new Map();
  const transactions = [];
  const wallets = new Map();
  const db = {
    files,
    jobs,
    transactions,
    wallets,
    setBalance(userId, kobo) {
      wallets.set(userId, kobo);
    },
    balance(userId) {
      return wallets.get(userId) || 0;
    },
  };

  const clone = (row) => (row ? { ...row } : null);
  const owns = (row, userId) => row && row.userId === userId;
  const publicRepo = {
    mode: 'test-memory',
    driver: 'memory',
    persistence: 'ephemeral',
    db,
    async getFile(id, userId) {
      return clone(files.get(id)) && owns(files.get(id), userId) ? clone(files.get(id)) : null;
    },
    async createFile(file) {
      const row = { id: file.id || randomUUID(), createdAt: new Date().toISOString(), ...file };
      files.set(row.id, row);
      return clone(row);
    },
    async getPresenterJob(id, userId) {
      return owns(jobs.get(id), userId) ? clone(jobs.get(id)) : null;
    },
    async findPresenterJobByIdempotencyKey(userId, key) {
      if (!key) return null;
      const row = [...jobs.values()].find((entry) => entry.userId === userId && entry.idempotencyKey === key);
      return clone(row);
    },
    async findActivePresenterJob(userId) {
      const row = [...jobs.values()].find(
        (entry) => entry.userId === userId && ['queued', 'processing'].includes(entry.status),
      );
      return clone(row);
    },
    async createPresenterJob(job) {
      if (job.idempotencyKey && [...jobs.values()].some((row) => row.userId === job.userId && row.idempotencyKey === job.idempotencyKey)) {
        const error = new Error('Duplicate idempotency key');
        error.code = 'duplicate_idempotency_key';
        throw error;
      }
      const stamp = new Date().toISOString();
      const row = { id: job.id || randomUUID(), createdAt: stamp, updatedAt: stamp, ...job };
      jobs.set(row.id, row);
      return clone(row);
    },
    async updatePresenterJob(id, userId, patch) {
      const row = jobs.get(id);
      if (!owns(row, userId)) return null;
      Object.assign(row, patch, { updatedAt: new Date().toISOString() });
      return clone(row);
    },
    async listPresenterJobs(userId, limit = 50) {
      return [...jobs.values()]
        .filter((row) => row.userId === userId)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, limit)
        .map(clone);
    },
    async reserveWallet({ userId, amountKobo, reference, description }) {
      const amount = Math.round(Number(amountKobo) || 0);
      const balance = wallets.get(userId) || 0;
      if (amount <= 0 || balance < amount) return { reserved: false, amountKobo: amount, balanceKobo: balance };
      if (transactions.some((row) => row.reference === reference)) throw new Error('duplicate reference');
      wallets.set(userId, balance - amount);
      transactions.push({ id: randomUUID(), userId, kind: 'charge', amountKobo: -amount, status: 'pending', reference, description });
      return { reserved: true, amountKobo: amount, balanceKobo: wallets.get(userId) };
    },
    async captureWallet({ userId, reference }) {
      const row = transactions.find((entry) => entry.userId === userId && entry.reference === reference && entry.kind === 'charge');
      if (!row) return { captured: false };
      if (row.status === 'succeeded') return { captured: true, capturedKobo: Math.abs(row.amountKobo) };
      if (row.status !== 'pending') return { captured: false };
      row.status = 'succeeded';
      return { captured: true, capturedKobo: Math.abs(row.amountKobo) };
    },
    async releaseWallet({ userId, reference, releaseReference, description }) {
      const row = transactions.find((entry) => entry.userId === userId && entry.reference === reference && entry.kind === 'charge');
      if (!row) return { released: false, refundedKobo: 0 };
      if (row.status === 'failed') return { released: true, refundedKobo: 0, alreadyReleased: true };
      if (row.status !== 'pending') return { released: false, refundedKobo: 0, captured: true };
      if (transactions.some((entry) => entry.reference === releaseReference)) throw new Error('duplicate release');
      const amount = Math.abs(row.amountKobo);
      row.status = 'failed';
      wallets.set(userId, (wallets.get(userId) || 0) + amount);
      transactions.push({ id: randomUUID(), userId, kind: 'refund', amountKobo: amount, status: 'succeeded', reference: releaseReference, description });
      return { released: true, refundedKobo: amount, balanceKobo: wallets.get(userId) };
    },
  };
  return publicRepo;
}

function makeWav(seconds = 8, byteRate = 16000) {
  const dataSize = Math.max(1, Math.round(seconds * byteRate));
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

function makeStorage() {
  const objects = new Map();
  return {
    mode: 'r2',
    objects,
    async putObject({ key, body, contentType }) {
      objects.set(key, { body, contentType });
      return { key };
    },
    async signedGetUrl({ key }) {
      return { url: `https://signed.example/${encodeURIComponent(key)}`, expiresInSeconds: 3600 };
    },
  };
}

const ALICE = 'user-alice';
const BOB = 'user-bob';
const ALICE_FILE = 'file-alice-character';
const BOB_FILE = 'file-bob-character';
const VALID_INPUT = {
  characterFileId: ALICE_FILE,
  script: 'Hello, today I will show you how our product works in three easy steps.',
  voiceId: 'voice-001',
  language: 'en',
  speakingStyle: 'natural',
  motionPrompt: 'Stand up, walk forward two steps and open both hands while smiling at the camera.',
  motionExpressiveness: 'default',
};

async function seedRepo() {
  const repo = makeRepo();
  repo.db.setBalance(ALICE, 500_000);
  repo.db.setBalance(BOB, 10_000);
  await repo.createFile({ id: ALICE_FILE, userId: ALICE, kind: 'source_image', mimeType: 'image/png', storageProvider: 'r2' });
  await repo.createFile({ id: BOB_FILE, userId: BOB, kind: 'source_image', mimeType: 'image/png', storageProvider: 'r2' });
  await repo.createFile({ id: 'file-video-wrong-kind', userId: ALICE, kind: 'video', mimeType: 'video/mp4', storageProvider: 'r2' });
  return repo;
}

async function seedVoiceId(repo) {
  const service = createFullBodyPresenterService({ repo, adapter: createHeyGenAvatarAdapter() });
  return service.catalog().voices[0]?.id || 'voice-001';
}

function makeInput(voiceId, overrides = {}) {
  return {
    ...VALID_INPUT,
    voiceId: voiceId || VALID_INPUT.voiceId,
    ...overrides,
  };
}

async function serviceChecks() {
  console.log('\nService mocked workflow and validation');
  const env = { HEYGEN_API_KEY: undefined, NGN_PER_USD: undefined };
  const repo = await seedRepo();
  const storage = makeStorage();
  const voiceId = await seedVoiceId(repo);

  const disabled = createFullBodyPresenterService({
    repo,
    storage,
    adapter: createHeyGenAvatarAdapter(),
    env: { HEYGEN_API_KEY: undefined },
  });
  const awaiting = await disabled.submitJob({ userId: ALICE, input: makeInput(voiceId) });
  check('disabled provider stores awaiting_provider honestly', awaiting.awaitingProvider === true && awaiting.job.status === 'awaiting_provider' && awaiting.job.providerStatus === 'not_connected');
  check('disabled job has no fake video or wallet reservation', awaiting.job.videoUrl == null && awaiting.job.walletStatus === 'unreserved' && repo.db.balance(ALICE) === 500_000 && repo.db.transactions.length === 0);
  check('disabled job message says Provider not connected', /Provider not connected/i.test(awaiting.job.message || ''));

  const mock = createFullBodyPresenterService({
    repo,
    storage,
    adapter: createHeyGenAvatarAdapter({ mode: 'mock', mockFixtures: { durationSeconds: 12.4, videoBuffer: MP4_BYTES, mimeType: 'video/mp4' } }),
    env: { HEYGEN_API_KEY: undefined },
  });
  const mockInput = makeInput(voiceId, { idempotencyKey: 'mock-request-1' });
  const created = await mock.submitJob({ userId: ALICE, input: mockInput });
  check('mock submit accepted as processing test job', created.mock === true && created.job.status === 'processing' && created.job.isMock === true);
  check('mock submit never reserves wallet funds', created.job.walletStatus === 'unreserved' && repo.db.balance(ALICE) === 500_000 && repo.db.transactions.length === 0);
  check('mock job stores presenter inputs and estimate', created.job.voiceId === voiceId && created.job.language === 'en' && created.job.speakingStyle === 'natural' && created.job.motionExpressiveness === 'default' && created.job.estimatedSeconds > 0 && created.job.estimatedCostKobo > 0);
  const duplicateByKey = await mock.submitJob({ userId: ALICE, input: mockInput });
  check('same idempotency key returns the existing job', duplicateByKey.duplicate === true && duplicateByKey.job.id === created.job.id);
  const duplicateActive = await mock.submitJob({ userId: ALICE, input: makeInput(voiceId) });
  check('active job blocks duplicate generation requests', duplicateActive.duplicate === true && duplicateActive.job.id === created.job.id);
  const completed = await mock.completeJob({
    jobId: created.job.id,
    userId: ALICE,
    result: { providerStatus: 'completed', durationSeconds: 12.4, videoBuffer: MP4_BYTES, mimeType: 'video/mp4' },
  });
  check('mock completion archives a real fixture video privately', completed.job.status === 'completed' && !completed.duplicate && completed.job.videoFileId && storage.objects.size === 1);
  const storedKey = [...storage.objects.keys()][0];
  check('archived video key is scoped to the owner and video kind', storedKey === `users/${ALICE}/videos/${created.job.id}-presenter.mp4` && storage.objects.get(storedKey)?.contentType === 'video/mp4', storedKey);
  check('mock completion never touches wallet', completed.job.walletStatus === 'unreserved' && completed.job.capturedAmountKobo === 0 && repo.db.balance(ALICE) === 500_000);
  const completedAgain = await mock.completeJob({ jobId: created.job.id, userId: ALICE, result: { providerStatus: 'completed', durationSeconds: 12.4 } });
  check('repeating completion is idempotent (one archived file)', completedAgain.duplicate === true && storage.objects.size === 1);

  /* Validation and ownership */
  async function rejection(input, userId = ALICE) {
    try {
      await mock.submitJob({ userId, input });
      return null;
    } catch (error) {
      return error;
    }
  }
  check('missing character image is rejected', (await rejection(makeInput(voiceId, { characterFileId: '' })))?.code === 'missing_character_image');
  check("another user's image is rejected", (await rejection(makeInput(voiceId, { characterFileId: BOB_FILE })))?.code === 'invalid_character_image');
  check('video file in image slot is rejected', (await rejection(makeInput(voiceId, { characterFileId: 'file-video-wrong-kind' })))?.code === 'invalid_character_image');
  check('too-short script is rejected', (await rejection(makeInput(voiceId, { script: 'short' })))?.code === 'missing_script');
  check('missing movement prompt is rejected', (await rejection(makeInput(voiceId, { motionPrompt: 'hi' })))?.code === 'missing_movement_prompt');
  check('invalid voice is rejected', (await rejection(makeInput('not-a-voice')))?.code === 'invalid_voice');
  check('invalid expressiveness is rejected', (await rejection(makeInput(voiceId, { motionExpressiveness: 'extreme' })))?.code === 'invalid_expressiveness');
  check('unknown language is rejected', (await rejection(makeInput(voiceId, { language: 'xx' })))?.code === 'invalid_language');
  check('unknown speaking style is rejected', (await rejection(makeInput(voiceId, { speakingStyle: 'robotic' })))?.code === 'invalid_speaking_style');
  const huge = `${'word '.repeat(3000)}end`;
  const overLimit = await rejection(makeInput(voiceId, { script: huge }));
  check(`script over ${PRESENTER_MAX_SECONDS}s is rejected, never truncated`, overLimit?.code === 'duration_exceeds_limit' && /exceeds the 600-second limit/.test(overLimit.message));

  console.log('\nWallet reservation, capture and refund');
  const liveRepo = await seedRepo();
  const liveStorage = makeStorage();
  const liveVoice = await seedVoiceId(liveRepo);
  const liveAdapter = {
    mode: 'live',
    isMock: false,
    live: true,
    async submit() {
      return { providerStatus: 'processing', providerJobId: 'heygen_real_1' };
    },
  };
  const liveSynthesize = async () => ({ buffer: makeWav(8), mimeType: 'audio/wav' });
  const live = createFullBodyPresenterService({ repo: liveRepo, storage: liveStorage, adapter: liveAdapter, env: { NGN_PER_USD: '1600' }, synthesize: liveSynthesize });
  const submitted = await live.submitJob({ userId: ALICE, input: makeInput(liveVoice), imageUrl: 'https://signed.example/character.png' });
  const heldAmount = submitted.job.reservedAmountKobo;
  check('live-style submit reserves funds before provider render', submitted.job.status === 'processing' && submitted.job.walletStatus === 'reserved' && heldAmount === submitted.job.estimatedCostKobo && heldAmount > 0);
  check('reserved balance is held immediately', liveRepo.db.balance(ALICE) === 500_000 - heldAmount);
  const beforeCompleteBalance = liveRepo.db.balance(ALICE);
  const completedLive = await live.completeJob({
    jobId: submitted.job.id,
    userId: ALICE,
    result: { providerStatus: 'completed', durationSeconds: 18, videoBuffer: MP4_BYTES, mimeType: 'video/mp4' },
  });
  check('capture happens only after verified completion', completedLive.job.status === 'completed' && completedLive.job.walletStatus === 'captured' && completedLive.job.capturedAmountKobo === heldAmount);
  check('capture does not double-charge the wallet', liveRepo.db.balance(ALICE) === beforeCompleteBalance && liveRepo.db.transactions.filter((entry) => entry.kind === 'refund').length === 0);
  const storedAfterFirst = liveStorage.objects.size;
  const videoKeysAfterFirst = [...liveStorage.objects.keys()].filter((key) => /video/i.test(key)).length;
  const capturedAgain = await live.completeJob({ jobId: submitted.job.id, userId: ALICE, result: { providerStatus: 'completed', durationSeconds: 18 } });
  check(
    'double completion does not double-capture or re-archive',
    capturedAgain.duplicate === true && liveStorage.objects.size === storedAfterFirst && videoKeysAfterFirst === 1 && liveRepo.db.balance(ALICE) === beforeCompleteBalance,
  );

  /* Failure releases the hold exactly once */
  const failSubmit = await live.submitJob({ userId: ALICE, input: makeInput(liveVoice), imageUrl: 'https://signed.example/character.png' });
  check('second live job reserves a new hold', failSubmit.job.walletStatus === 'reserved' && liveRepo.db.balance(ALICE) < beforeCompleteBalance);
  const failed = await live.failJob({ jobId: failSubmit.job.id, userId: ALICE, failureCode: 'generation_failed', failure: 'Provider failed.' });
  check('failed job releases the wallet hold and marks released', failed.job.status === 'released' && failed.job.walletStatus === 'released' && failed.job.releaseReference);
  check('refund restores the exact balance once', liveRepo.db.balance(ALICE) === beforeCompleteBalance);
  await live.failJob({ jobId: failSubmit.job.id, userId: ALICE, failureCode: 'generation_failed', failure: 'Provider failed.' });
  check('repeated failJob never double-refunds', liveRepo.db.transactions.filter((entry) => entry.kind === 'refund').length === 1 && liveRepo.db.balance(ALICE) === beforeCompleteBalance);

  /* Overlong provider duration releases funds */
  const longSubmit = await live.submitJob({ userId: ALICE, input: makeInput(liveVoice), imageUrl: 'https://signed.example/character.png' });
  const overlong = await live.completeJob({ jobId: longSubmit.job.id, userId: ALICE, result: { providerStatus: 'completed', durationSeconds: 601 } });
  check('provider result over 600s is failed/released, not captured', overlong.job.status === 'released' && overlong.job.walletStatus === 'released' && liveRepo.db.balance(ALICE) === beforeCompleteBalance);

  /* Insufficient balance attempts no job and no hold */
  const poorRepo = await seedRepo();
  poorRepo.db.setBalance(ALICE, 1);
  const poor = createFullBodyPresenterService({ repo: poorRepo, storage: makeStorage(), adapter: liveAdapter, env: { NGN_PER_USD: '1600' }, synthesize: liveSynthesize });
  let poorError = null;
  const poorVoice = await seedVoiceId(poorRepo);
  try {
    await poor.submitJob({ userId: ALICE, input: makeInput(poorVoice), imageUrl: 'https://signed.example/character.png' });
  } catch (error) {
    poorError = error;
  }
  check('insufficient balance refuses before creating a job', poorError instanceof PresenterInsufficientFundsError && poorError.status === 402 && poorRepo.db.jobs.size === 0 && poorRepo.db.balance(ALICE) === 1 && poorRepo.db.transactions.length === 0);
}

/* ---------------- HTTP API (no provider key, no paid calls) ---------------- */

const CLEAR_ENV = [
  'HEYGEN_API_KEY',
  'HEYGEN_API_BASE_URL',
  'WAVESPEED_API_KEY',
  'ELEVENLABS_API_KEY',
  'OPENAI_API_KEY',
  'DATABASE_URL',
  'SUPABASE_DB_URL',
  'SUPABASE_POOLER_URL',
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'PUBLIC_BASE_URL',
];

function startServer({ dataDir }) {
  return new Promise((resolve, reject) => {
    const clean = {};
    for (const key of CLEAR_ENV) clean[key] = '';
    const child = spawn(process.execPath, ['server/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        ...clean,
        PORT: String(PORT),
        DATA_DIR: dataDir,
        NODE_ENV: 'test',
        NGN_PER_USD: '1600',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output.slice(-1200)}`)), 15000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (/listening|running|started/i.test(output)) {
        clearTimeout(timer);
        resolve({ child, output: () => output });
      }
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}: ${output.slice(-1200)}`));
    });
  });
}

async function waitForHealth() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await realFetch(`${BASE}/api/health`);
      if (response.ok) return true;
    } catch {
      /* server still booting */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function cookieFrom(response) {
  const raw = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  return raw.map((entry) => entry.split(';')[0]).join('; ');
}

async function api(pathname, { method = 'GET', body, cookie } = {}) {
  const response = await realFetch(`${BASE}${pathname}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, response };
}

async function apiChecks() {
  console.log('\nHTTP API without provider credentials (honest not-connected state)');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-fbp-'));
  let child = null;
  try {
    const started = await startServer({ dataDir });
    child = started.child;
    check('test server becomes healthy', await waitForHealth(), started.output());
    const stamp = Date.now();
    const alice = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Fbp Alice', email: `fbp-alice${stamp}@example.com`, password: 'password123' },
    });
    check('alice registers', alice.status === 201, alice.text);
    const aliceCookie = cookieFrom(alice.response);
    const bob = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Fbp Bob', email: `fbp-bob${stamp}@example.com`, password: 'password123' },
    });
    const bobCookie = cookieFrom(bob.response);
    check('bob registers', bob.status === 201, bob.text);

    const anonCatalog = await api('/api/full-body-presenter/catalog');
    check('presenter catalog requires login (401)', anonCatalog.status === 401);
    const catalog = await api('/api/full-body-presenter/catalog', { cookie: aliceCookie });
    check('catalog returns HeyGen Avatar 6 Turbo 1080p', catalog.status === 200 && catalog.json?.model?.name === 'HeyGen Avatar 6 Turbo 1080p' && catalog.json?.model?.resolution === '1080p' && catalog.json?.model?.providerName === 'HeyGen', catalog.text);
    check('catalog reports Provider not connected honestly', catalog.json?.provider?.ready === false && /Provider not connected/i.test(catalog.json?.provider?.message || '') && catalog.json?.provider?.missingEnv?.includes('HEYGEN_API_KEY'));
    check('catalog lists voices, languages, styles and expressiveness', catalog.json?.voices?.length > 0 && catalog.json?.languages?.length > 0 && catalog.json?.speakingStyles?.length > 0 && catalog.json?.motionExpressiveness?.map((item) => item.id).join(',') === 'default,less');
    check('catalog exposes Naira estimate pricing and limits', catalog.json?.pricing?.currency === 'NGN' && catalog.json?.pricing?.ngnPerMinuteKobo > 0 && catalog.json?.limits?.maxSeconds === 600);
    check('catalog exposes wallet balance', typeof catalog.json?.wallet?.balanceKobo === 'number' && catalog.json?.wallet?.currency === 'NGN');
    check('catalog exposes no secret fields', !/apiKey|authorization|x-api-key|secret/i.test(catalog.text));

    const authCheck = await api('/api/health/heygen');
    check('HeyGen auth health route returns safe not-configured failure', authCheck.status === 503 && authCheck.json?.authenticated === false && /not configured/i.test(authCheck.json?.message || '') && Object.keys(authCheck.json || {}).sort().join(',') === 'authenticated,message' && !/apiKey|authorization|x-api-key|secret|email/i.test(authCheck.text));

    const upload = await api('/api/files', {
      method: 'POST',
      cookie: aliceCookie,
      body: { kind: 'source_image', dataUrl: imageDataUrl, filename: 'presenter-character.png' },
    });
    check('alice uploads a character image with source_image kind', upload.status === 201 && upload.json?.file?.id && upload.json?.file?.kind === 'source_image', upload.text);
    const characterFileId = upload.json.file.id;
    const bobUpload = await api('/api/files', {
      method: 'POST',
      cookie: bobCookie,
      body: { kind: 'source_image', dataUrl: imageDataUrl, filename: 'bob-character.png' },
    });
    const bobFileId = bobUpload.json?.file?.id;
    check("bob's upload is not public or exposing storage keys", bobUpload.status === 201 && !/storageKey|https?:\/\/.*r2/i.test(bobUpload.text));

    const voiceId = catalog.json.voices[0].id;
    const body = {
      characterFileId,
      script: 'Hello, welcome to our store. Today I am showing you our newest product.',
      voiceId,
      language: 'en',
      speakingStyle: 'natural',
      motionPrompt: 'Stand up and walk toward the camera, then wave with your right hand.',
      motionExpressiveness: 'default',
    };

    const anonCreate = await api('/api/full-body-presenter/jobs', { method: 'POST', body });
    check('creating a presenter job requires login (401)', anonCreate.status === 401);

    const missingImage = await api('/api/full-body-presenter/jobs', { method: 'POST', cookie: aliceCookie, body: { ...body, characterFileId: '' } });
    check('missing character image returns 400 missing_character_image', missingImage.status === 400 && missingImage.json?.error === 'missing_character_image', missingImage.text);
    const shortMotion = await api('/api/full-body-presenter/jobs', { method: 'POST', cookie: aliceCookie, body: { ...body, motionPrompt: 'hi' } });
    check('too-short movement prompt returns 400 missing_movement_prompt', shortMotion.status === 400 && shortMotion.json?.error === 'missing_movement_prompt', shortMotion.text);
    const foreign = await api('/api/full-body-presenter/jobs', { method: 'POST', cookie: aliceCookie, body: { ...body, characterFileId: bobFileId } });
    check("cannot use another user's character image", foreign.status === 400 && foreign.json?.error === 'invalid_character_image', foreign.text);

    const created = await api('/api/full-body-presenter/jobs', { method: 'POST', cookie: aliceCookie, body });
    check('job is accepted and stored (202 awaiting provider)', created.status === 202 && created.json?.awaitingProvider === true && created.json?.job?.status === 'awaiting_provider', created.text);
    const job = created.json.job;
    check('job honestly reports provider_not_connected with no fake video', job.videoUrl === null && job.failureCode === null && /Provider not connected/i.test(job.message || '') && job.providerId === HEYGEN_AVATAR_PROVIDER_ID && job.providerModel === HEYGEN_AVATAR_MODEL_NAME && job.resolution === '1080p');
    check('job has no fake charge and an unreserved wallet hold', job.walletStatus === 'unreserved' && job.reservedAmountKobo === 0 && job.capturedAmountKobo === 0 && job.estimatedCostKobo > 0);
    check('job preserves voice, language, style, movement and expressiveness', job.voiceId === voiceId && job.language === 'en' && job.speakingStyle === 'natural' && job.motionPrompt === body.motionPrompt && job.motionExpressiveness === 'default' && job.estimatedSeconds >= 1);
    check('job includes a signed/private character URL, never a raw R2 credential', typeof job.characterUrl === 'string' && /^\/api\/files\//.test(job.characterUrl) && !/r2|secret|storageKey/i.test(JSON.stringify(job)));

    const afterCatalog = await api('/api/full-body-presenter/catalog', { cookie: aliceCookie });
    check('no wallet balance was deducted by the awaiting job', afterCatalog.json?.wallet?.balanceKobo === catalog.json?.wallet?.balanceKobo);

    const list = await api('/api/full-body-presenter/jobs', { cookie: aliceCookie });
    check('owner history lists the job', list.status === 200 && list.json?.jobs?.some?.((entry) => entry.id === job.id), list.text);
    const ownerGet = await api(`/api/full-body-presenter/jobs/${job.id}`, { cookie: aliceCookie });
    check('owner can read the job', ownerGet.status === 200 && ownerGet.json?.job?.id === job.id);
    const bobGet = await api(`/api/full-body-presenter/jobs/${job.id}`, { cookie: bobCookie });
    check('another user cannot read the job (404)', bobGet.status === 404);
    const bobList = await api('/api/full-body-presenter/jobs', { cookie: bobCookie });
    check("bob's history never includes alice's job", bobList.status === 200 && !bobList.json?.jobs?.some?.((entry) => entry.id === job.id));

    const health = await api('/api/health');
    check('health endpoint still responds without errors', health.status === 200);
    child.kill('SIGTERM');
    child = null;
  } finally {
    if (child) child.kill('SIGTERM');
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

/* ---------------- migration ---------------- */

async function migrationChecks() {
  console.log('\nSchema (migration 0006_full_body_presenter.sql)');
  const migrations = await listMigrations();
  check('migration runner discovers 0006', migrations.includes('0006_full_body_presenter.sql'), JSON.stringify(migrations));
  const sql = await fs.readFile(path.join(ROOT, 'server/db/migrations/0006_full_body_presenter.sql'), 'utf8');
  check('creates isolated full_body_presenter_jobs table', /create table if not exists public\.full_body_presenter_jobs/i.test(sql));
  check('has owner user_id foreign key', /user_id uuid not null references public\.profiles/i.test(sql));
  check('provider default matches configured adapter id', /provider_id text not null default 'heygen-avatar-6'/.test(sql));
  check('idempotency key length matches service validation', /idempotency_key text check \(idempotency_key is null or char_length\(idempotency_key\) <= 160\)/.test(sql));
  check('RLS enabled on full_body_presenter_jobs', /alter table public\.full_body_presenter_jobs enable row level security/i.test(sql));
  check('owner-only policies cover select/insert/update/delete', ['select', 'insert', 'update', 'delete'].every((op) => new RegExp(`for ${op}[\\s\\S]{0,250}auth\\.uid\\(\\) = user_id`, 'i').test(sql)), 'missing owner policy');
  check('anon has no privileges', /revoke all on public\.full_body_presenter_jobs from anon/i.test(sql) && !/grant[^;]* to anon/i.test(sql));
  check('authenticated owner grants present', /grant select, insert, update, delete on public\.full_body_presenter_jobs to authenticated/i.test(sql));
  check('idempotency key is unique per user', /create unique index if not exists full_body_presenter_jobs_idempotency_uidx[\s\S]{0,120}\(user_id, idempotency_key\)/i.test(sql));
  check('duration/status/wallet/expressiveness constraints present', /status in \('awaiting_provider', 'queued', 'processing', 'completed', 'failed', 'released'\)/i.test(sql) && /duration_seconds integer check \(duration_seconds between 1 and 600\)/i.test(sql) && /wallet_status text not null default 'unreserved'[\s\S]{0,100}'unreserved', 'reserved', 'captured', 'released'/i.test(sql) && /motion_expressiveness in \('default', 'less'\)/i.test(sql));
  check('migration does not alter existing generations/advertising tables', !/alter table public\.(generations|advertising_jobs|profiles|media_files|wallet_transactions)/i.test(sql));
  check('schema checker expects full_body_presenter_jobs table', EXPECTED_TABLES.includes('full_body_presenter_jobs'));
  check('schema checker treats full_body_presenter_jobs as user-scoped', USER_SCOPED_TABLES.includes('full_body_presenter_jobs'));

  const rlsInspector = createSchemaInspector(async (text) => {
    if (text.includes('pg_policies')) return { rows: [] };
    return { rows: EXPECTED_TABLES.map((name) => ({ name, rls: name !== 'full_body_presenter_jobs' })) };
  });
  const rlsSchema = await rlsInspector();
  check('schema checker reports RLS missing on full_body_presenter_jobs', rlsSchema.rls.missing.includes('full_body_presenter_jobs'));

  const policyInspector = createSchemaInspector(async (text) => {
    if (text.includes('pg_policies')) return { rows: [] };
    return { rows: EXPECTED_TABLES.map((name) => ({ name, rls: true })) };
  });
  const policySchema = await policyInspector();
  check('schema checker reports missing ownership policies on full_body_presenter_jobs', policySchema.rls.policiesMissing.includes('full_body_presenter_jobs'));
}

async function main() {
  await adapterChecks();
  await authCheckChecks();
  await serviceChecks();
  await migrationChecks();
  await apiChecks();
  console.log(`\nFull-Body Presenter Phase 1 verification: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
