/**
 * Full-Body Presenter Phase 2 (live adapters prepared, transport gated off).
 *
 * Every provider call below uses an injected fetch implementation. No HeyGen,
 * ElevenLabs or other external request is made; LIVE_TRANSPORT_ENABLED stays
 * false in server/services/providers/heygenAvatar.js.
 */

import { ProviderError } from '../server/services/providers/base.js';
import {
  HEYGEN_AVATAR_MODEL,
  HEYGEN_AVATAR_RESOLUTION,
  avatarProviderStatus,
  buildAvatarRequest,
  createHeyGenAvatarTransport,
  parseAvatarStatus,
  HeyGenAvatarNotConnectedError,
} from '../server/services/providers/heygenAvatar.js';
import { VOICES } from '../server/services/providers/textToSpeech.js';
import { createFullBodyPresenterService } from '../server/services/fullBodyPresenter.js';

const SECRET = 'test-heygen-secret-do-not-print';
const TTS_SECRET = 'test-tts-secret-do-not-print';
const ALICE = 'user-alice';
const CHAR_FILE = 'file-character';
const VIDEO_URL = 'https://cdn.heygen.example/completed/video.mp4?sig=private';
const MP4_BYTES = Buffer.from('00000018667479706d703432000000006d70343269736f6d00000008', 'hex');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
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

function makeRepo() {
  const files = new Map();
  const jobs = new Map();
  const transactions = [];
  let balance = 500_000;

  return {
    db: {
      files,
      jobs,
      transactions,
      getBalance: () => balance,
    },
    async getFile(id, userId) {
      const file = files.get(id);
      if (!file || file.userId !== userId) return null;
      return { ...file };
    },
    async createFile(file) {
      const row = { id: file.id || `file-${files.size + 1}-${Date.now()}`, ...file };
      files.set(row.id, row);
      return { ...row };
    },
    async getPresenterJob(id, userId) {
      const job = jobs.get(id);
      if (!job || job.userId !== userId) return null;
      return { ...job };
    },
    async createPresenterJob(job) {
      const row = { id: job.id || `job-${jobs.size + 1}-${Date.now()}`, ...job };
      jobs.set(row.id, row);
      return { ...row };
    },
    async updatePresenterJob(id, userId, patch) {
      const row = jobs.get(id);
      if (!row || row.userId !== userId) return null;
      Object.assign(row, patch);
      return { ...row };
    },
    async findActivePresenterJob(userId) {
      const row = [...jobs.values()].find(
        (entry) => entry.userId === userId && ['queued', 'processing'].includes(entry.status),
      );
      return row ? { ...row } : null;
    },
    async findPresenterJobByIdempotencyKey(userId, key) {
      if (!key) return null;
      const row = [...jobs.values()].find(
        (entry) => entry.userId === userId && entry.idempotencyKey === key,
      );
      return row ? { ...row } : null;
    },
    async reserveWallet({ userId, amountKobo, reference }) {
      if (userId !== ALICE) return { reserved: false, balanceKobo: 0 };
      if (balance < amountKobo) return { reserved: false, balanceKobo: balance };
      balance -= amountKobo;
      transactions.push({ kind: 'reserve', amountKobo, reference });
      return { reserved: true, amountKobo, balanceKobo: balance };
    },
    async captureWallet({ userId, reference }) {
      const hold = transactions.find((entry) => entry.kind === 'reserve' && entry.reference === reference);
      if (userId !== ALICE || !hold || hold.captured || hold.released) return { captured: false };
      hold.captured = true;
      transactions.push({ kind: 'capture', amountKobo: hold.amountKobo, reference });
      return { captured: true, capturedKobo: hold.amountKobo };
    },
    async releaseWallet({ userId, reference, releaseReference }) {
      const hold = transactions.find((entry) => entry.kind === 'reserve' && entry.reference === reference);
      if (userId !== ALICE || !hold || hold.captured || hold.released) return { released: false };
      hold.released = true;
      balance += hold.amountKobo;
      transactions.push({ kind: 'refund', amountKobo: hold.amountKobo, reference: releaseReference });
      return { released: true, refundedKobo: hold.amountKobo, balanceKobo: balance };
    },
  };
}

function makeStorage({ failVideo = false } = {}) {
  const objects = new Map();
  return {
    mode: 'r2',
    failVideo,
    objects,
    async putObject({ key, body, contentType }) {
      if (failVideo && /video/i.test(key)) throw new Error('R2 video archive temporarily unavailable');
      objects.set(key, { body, contentType });
      return { key };
    },
    async signedGetUrl({ key }) {
      return { url: `https://signed.example/${key}`, expiresInSeconds: 3600 };
    },
  };
}

function makeLiveAdapter() {
  const state = {
    submitResult: { providerStatus: 'processing', providerJobId: 'video_abc' },
    statusResult: {
      providerStatus: 'completed',
      providerJobId: 'video_abc',
      durationSeconds: 24.2,
      videoUrl: VIDEO_URL,
    },
    downloadResult: MP4_BYTES,
    submitError: null,
    fetchError: null,
    downloadError: null,
    submitInput: null,
    fetchedId: null,
    downloadedUrl: null,
    calls: { submit: 0, fetch: 0, download: 0 },
  };
  const adapter = {
    mode: 'live',
    isMock: false,
    live: true,
    state,
    async submit(input) {
      state.calls.submit += 1;
      state.submitInput = input;
      if (state.submitError) throw state.submitError;
      return state.submitResult;
    },
    async fetchStatus(providerJobId) {
      state.calls.fetch += 1;
      state.fetchedId = providerJobId;
      if (state.fetchError) throw state.fetchError;
      return state.statusResult;
    },
    async downloadVideo(videoUrl) {
      state.calls.download += 1;
      state.downloadedUrl = videoUrl;
      if (state.downloadError) throw state.downloadError;
      return state.downloadResult;
    },
  };
  return adapter;
}

function makeInput() {
  return {
    characterFileId: CHAR_FILE,
    script: 'Hello, welcome to our store and today I will show you this product.',
    voiceId: VOICES[0].id,
    language: 'en',
    speakingStyle: 'natural',
    motionPrompt: 'Stand up, walk forward two steps and smile at the camera.',
    motionExpressiveness: 'default',
  };
}

function makeService(adapter, { storage = makeStorage(), env = {} } = {}) {
  const repo = makeRepo();
  repo.db.files.set(CHAR_FILE, {
    id: CHAR_FILE,
    userId: ALICE,
    kind: 'source_image',
    mimeType: 'image/png',
  });
  const speechCalls = [];
  const service = createFullBodyPresenterService({
    repo,
    storage,
    adapter,
    env: {
      NGN_PER_USD: '1600',
      HEYGEN_API_KEY: SECRET,
      ELEVENLABS_API_KEY: TTS_SECRET,
      ...env,
    },
    synthesize: async (input) => {
      speechCalls.push(input);
      return { buffer: makeWav(8), mimeType: 'audio/wav', mimeTypeOut: 'audio/wav' };
    },
  });
  return { service, repo, storage, speechCalls };
}

async function adapterChecks() {
  console.log('\nHeyGen Avatar 6 Turbo live transport (mocked fetch only)');
  const status = avatarProviderStatus({ HEYGEN_API_KEY: SECRET });
  check(
    'saved key alone never enables live generation',
    status.liveEnabled === false && status.ready === false && status.configured === true && status.phase === 1,
  );
  check('provider status never exposes the API key', !JSON.stringify(status).includes(SECRET));
  check('missing key is reported honestly', avatarProviderStatus({}).missingEnv.includes('HEYGEN_API_KEY'));

  const built = buildAvatarRequest({
    image: { type: 'url', url: 'https://signed.example/character.png' },
    audio: { type: 'url', url: 'https://signed.example/voice.wav' },
    motionPrompt: 'Stand up and walk forward.',
    motionExpressiveness: 'less',
  });
  check(
    'request uses exact model, resolution, reference image and audio fields',
    built.model === HEYGEN_AVATAR_MODEL &&
      built.resolution === HEYGEN_AVATAR_RESOLUTION &&
      built.reference_images?.[0]?.type === 'url' &&
      built.reference_images?.[0]?.url === 'https://signed.example/character.png' &&
      built.audio?.url === 'https://signed.example/voice.wav' &&
      built.motion_prompt === 'Stand up and walk forward.' &&
      built.motion_expressiveness === 'less',
  );
  const builtNoPrompt = buildAvatarRequest({
    image: { type: 'base64', mediaType: 'image/png', data: 'aGVsbG8=' },
    audio: { type: 'asset_id', assetId: 'asset-123' },
  });
  check(
    'optional motion prompt is omitted and base64/asset inputs normalize',
    !('motion_prompt' in builtNoPrompt) &&
      builtNoPrompt.reference_images[0].type === 'base64' &&
      builtNoPrompt.audio.type === 'asset_id' &&
      builtNoPrompt.audio.asset_id === 'asset-123',
  );
  let buildError = null;
  try {
    buildAvatarRequest({
      image: { type: 'url', url: 'https://signed.example/character.png' },
      audio: { type: 'url', url: 'https://signed.example/voice.wav' },
      motionPrompt: 'x'.repeat(1201),
    });
  } catch (error) {
    buildError = error;
  }
  check('motion prompt over 1200 characters is rejected', /exceeds 1200/.test(buildError?.message || ''));
  let expressivenessError = null;
  try {
    buildAvatarRequest({
      image: { type: 'url', url: 'https://signed.example/character.png' },
      audio: { type: 'url', url: 'https://signed.example/voice.wav' },
      motionExpressiveness: 'extreme',
    });
  } catch (error) {
    expressivenessError = error;
  }
  check('invalid expressiveness is rejected before any request', /default.*less/.test(expressivenessError?.message || ''));

  let missingKeyError = null;
  try {
    createHeyGenAvatarTransport({ env: {}, fetchImpl: async () => jsonResponse({}) });
  } catch (error) {
    missingKeyError = error;
  }
  check(
    'transport refuses to initialize without HEYGEN_API_KEY',
    missingKeyError instanceof HeyGenAvatarNotConnectedError &&
      missingKeyError.missingEnv.includes('HEYGEN_API_KEY'),
  );

  const calls = [];
  const okFetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, method: options.method || 'GET', headers: options.headers || {}, body: options.body });
    if (target.endsWith('/v3/models/avatars')) {
      return jsonResponse({ data: { video_id: 'video_abc', status: 'pending' } }, 202);
    }
    if (target.includes('/v3/models/videos/video_abc')) {
      return jsonResponse({
        data: {
          video_id: 'video_abc',
          status: 'completed',
          duration: 24.2,
          video_url: VIDEO_URL,
        },
      });
    }
    if (target === VIDEO_URL) {
      return new Response(MP4_BYTES, {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': String(MP4_BYTES.length) },
      });
    }
    throw new Error(`Unexpected mocked URL: ${target}`);
  };
  const transport = createHeyGenAvatarTransport({
    env: { HEYGEN_API_KEY: SECRET, HEYGEN_AVATAR_BASE_URL: 'https://api.heygen.com' },
    fetchImpl: okFetch,
  });
  const submit = await transport.submit({
    image: { type: 'url', url: 'https://signed.example/character.png' },
    audio: { type: 'url', url: 'https://signed.example/voice.wav' },
    motionPrompt: 'Walk toward the camera.',
    motionExpressiveness: 'default',
    idempotencyKey: 'fp-job-1',
  });
  const submitCall = calls[0];
  const submitBody = submitCall?.body ? JSON.parse(submitCall.body) : null;
  check(
    'submit calls exact official endpoint with POST and x-api-key only',
    submitCall?.url === 'https://api.heygen.com/v3/models/avatars' &&
      submitCall?.method === 'POST' &&
      submitCall?.headers?.['x-api-key'] === SECRET &&
      !JSON.stringify(submitCall?.headers || {}).toLowerCase().includes('authorization') &&
      submitCall?.headers?.['Idempotency-Key'] === 'fp-job-1',
  );
  check(
    'submit body matches official Avatar 6 Turbo schema',
    submitBody?.model === 'heygen-avatar-6-turbo' &&
      submitBody?.resolution === '1080p' &&
      submitBody?.reference_images?.[0]?.url === 'https://signed.example/character.png' &&
      submitBody?.audio?.url === 'https://signed.example/voice.wav' &&
      submitBody?.motion_prompt === 'Walk toward the camera.' &&
      submitBody?.motion_expressiveness === 'default',
  );
  check(
    'submit returns provider job id and processing state only',
    submit.providerJobId === 'video_abc' && submit.providerStatus === 'pending' && submit.mock === false,
  );

  const remote = await transport.fetchStatus('video_abc');
  const statusCall = calls[1];
  check(
    'status polls exact video endpoint with GET and x-api-key',
    statusCall?.url === 'https://api.heygen.com/v3/models/videos/video_abc' &&
      statusCall?.method === 'GET' &&
      statusCall?.headers?.['x-api-key'] === SECRET,
  );
  check(
    'completed status preserves exact duration and video URL for server download',
    remote.providerStatus === 'completed' && remote.durationSeconds === 24.2 && remote.videoUrl === VIDEO_URL,
  );

  const downloaded = await transport.downloadVideo(VIDEO_URL);
  const downloadCall = calls[2];
  check(
    'video bytes are downloaded server-side without sending the HeyGen key',
    Buffer.isBuffer(downloaded) &&
      downloaded.equals(MP4_BYTES) &&
      downloadCall?.url === VIDEO_URL &&
      !JSON.stringify(downloadCall?.headers || {}).toLowerCase().includes('x-api-key') &&
      !JSON.stringify(downloadCall?.headers || {}).toLowerCase().includes('authorization'),
  );

  const failedPayload = parseAvatarStatus({
    data: {
      video_id: 'video_fail',
      status: 'failed',
      failure_code: 'insufficient_credits',
      failure_message: `raw provider detail ${SECRET}`,
    },
  });
  check(
    'insufficient credits maps to a safe failure without raw provider detail',
    failedPayload.providerStatus === 'failed' &&
      failedPayload.failureCode === 'insufficient_credits' &&
      /credits are insufficient/i.test(failedPayload.failure) &&
      !failedPayload.failure.includes(SECRET) &&
      !JSON.stringify(failedPayload).includes('raw provider detail'),
  );
  const cancelledPayload = parseAvatarStatus({
    data: { video_id: 'video_cancel', status: 'cancelled', failure_code: 'cancelled_by_user' },
  });
  check(
    'cancelled job reports safe no-charge message',
    cancelledPayload.providerStatus === 'cancelled' &&
      cancelledPayload.failureCode === 'cancelled_by_user' &&
      /No charge was captured/i.test(cancelledPayload.failure),
  );

  const errorTransport = (fetchImpl, envExtra = {}) =>
    createHeyGenAvatarTransport({
      env: { HEYGEN_API_KEY: SECRET, ...envExtra },
      fetchImpl,
    });
  const submitArgs = {
    image: { type: 'url', url: 'https://signed.example/character.png' },
    audio: { type: 'url', url: 'https://signed.example/voice.wav' },
    motionPrompt: 'Wave once.',
  };

  let creditsError = null;
  try {
    await errorTransport(async () => jsonResponse({ error: { code: 'insufficient_credits', message: SECRET } }, 402)).submit(submitArgs);
  } catch (error) {
    creditsError = error;
  }
  check(
    '402 provider response returns safe insufficient-credits error',
    creditsError instanceof ProviderError &&
      creditsError.code === 'heygen_insufficient_credits' &&
      creditsError.status === 402 &&
      /credits are insufficient/i.test(creditsError.message) &&
      !creditsError.message.includes(SECRET),
  );

  let unauthError = null;
  try {
    await errorTransport(async () => jsonResponse({ error: { code: 'unauthorized', message: SECRET } }, 401)).submit(submitArgs);
  } catch (error) {
    unauthError = error;
  }
  check(
    '401 provider response returns safe key/permission error',
    unauthError?.code === 'heygen_unauthorized' &&
      unauthError?.status === 502 &&
      /HEYGEN_API_KEY/.test(unauthError?.message || '') &&
      !unauthError?.message.includes(SECRET),
  );

  const hangingFetch = (url, options = {}) =>
    new Promise((resolve, reject) => {
      const signal = options?.signal;
      const fail = () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      };
      if (!signal) return;
      if (signal.aborted) return fail();
      signal.addEventListener('abort', fail, { once: true });
    });
  let timeoutError = null;
  try {
    await errorTransport(hangingFetch, { HEYGEN_AVATAR_TIMEOUT_MS: '10' }).submit(submitArgs);
  } catch (error) {
    timeoutError = error;
  }
  check(
    'provider timeout returns retryable safe timeout error',
    timeoutError?.code === 'heygen_timeout' &&
      timeoutError?.status === 504 &&
      timeoutError?.retryable === true &&
      !timeoutError?.message.includes(SECRET),
  );

  let networkError = null;
  try {
    await errorTransport(async () => {
      throw new TypeError(`fetch failed ${SECRET}`);
    }).submit(submitArgs);
  } catch (error) {
    networkError = error;
  }
  check(
    'unreachable provider returns retryable safe error without leaking internals',
    networkError?.code === 'heygen_unreachable' &&
      networkError?.status === 502 &&
      networkError?.retryable === true &&
      !networkError?.message.includes(SECRET),
  );

  let missingUrlError = null;
  try {
    await errorTransport(async () => jsonResponse({ data: { video_id: 'video_abc', status: 'completed', duration: 5 } })).fetchStatus('video_abc');
  } catch (error) {
    missingUrlError = error;
  }
  check(
    'completed status without a video URL is rejected safely',
    missingUrlError?.code === 'heygen_invalid_response' && missingUrlError?.status === 502,
  );

  let tooLargeError = null;
  try {
    await errorTransport(
      async () =>
        new Response(Buffer.from('tiny'), {
          status: 200,
          headers: { 'content-length': String(501 * 1024 * 1024) },
        }),
    ).downloadVideo(VIDEO_URL);
  } catch (error) {
    tooLargeError = error;
  }
  check('oversized provider video is rejected before buffering', tooLargeError?.code === 'heygen_video_too_large');

  const unsafeUrls = ['http://cdn.heygen.example/v.mp4', 'https://127.0.0.1/v.mp4', 'https://user:pass@cdn.heygen.example/v.mp4'];
  let allUnsafeRejected = true;
  for (const url of unsafeUrls) {
    try {
      await errorTransport(async () => new Response(MP4_BYTES)).downloadVideo(url);
      allUnsafeRejected = false;
    } catch (error) {
      if (error?.code !== 'heygen_invalid_video_url') allUnsafeRejected = false;
    }
  }
  check('non-HTTPS, credentialed and private-host video URLs are rejected', allUnsafeRejected);

  let downloadFailedError = null;
  try {
    await errorTransport(async () => new Response('gone', { status: 404 })).downloadVideo(VIDEO_URL);
  } catch (error) {
    downloadFailedError = error;
  }
  check(
    'failed video download is reported safely without the signed URL',
    downloadFailedError?.code === 'heygen_download_failed' &&
      downloadFailedError?.message.includes('not captured yet') &&
      !downloadFailedError?.message.includes('sig=private'),
  );
}

async function serviceChecks() {
  console.log('\nFull-Body Presenter live-style workflow (mocked adapter, TTS and R2)');
  {
    const adapter = makeLiveAdapter();
    const { service, repo, storage, speechCalls } = makeService(adapter);
    const submitted = await service.submitJob({
      userId: ALICE,
      input: makeInput(),
      imageUrl: 'https://signed.example/character.png',
    });
    const held = submitted.job.reservedAmountKobo;
    check(
      'live submit generates voice, archives audio and reserves exact estimate before provider submit',
      submitted.job.status === 'processing' &&
        submitted.job.walletStatus === 'reserved' &&
        held > 0 &&
        speechCalls.length === 1 &&
        speechCalls[0]?.text === makeInput().script &&
        speechCalls[0]?.voiceId === VOICES[0].id &&
        adapter.state.submitInput?.audio?.url?.startsWith('https://signed.example/') &&
        adapter.state.submitInput?.image?.url === 'https://signed.example/character.png' &&
        adapter.state.submitInput?.motionPrompt === makeInput().motionPrompt &&
        adapter.state.submitInput?.motionExpressiveness === 'default' &&
        repo.db.getBalance() === 500_000 - held,
    );
    const audioEntry = [...storage.objects.entries()].find(([key]) => /audio/i.test(key));
    check(
      'generated voice is stored privately as audio/wav under the owner scope',
      audioEntry?.[0]?.includes(ALICE) &&
        audioEntry?.[1]?.contentType === 'audio/wav' &&
        audioEntry?.[1]?.body?.length > 44,
    );

    const synced = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'completed remote job downloads video, archives it in private R2 and captures hold once',
      synced.job.status === 'completed' &&
        synced.job.walletStatus === 'captured' &&
        synced.job.capturedAmountKobo === held &&
        synced.job.durationSeconds === 24 &&
        synced.job.videoFileId &&
        synced.job.videoUrl === null &&
        synced.job.message.includes('archived privately') &&
        adapter.state.fetchedId === 'video_abc' &&
        adapter.state.downloadedUrl === VIDEO_URL &&
        repo.db.getBalance() === 500_000 - held &&
        repo.db.transactions.filter((entry) => entry.kind === 'capture').length === 1 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 0,
    );
    const videoEntry = [...storage.objects.entries()].find(([key]) => /video/i.test(key));
    const videoRecord = [...repo.db.files.values()].find((file) => file.kind === 'video');
    check(
      'completed video bytes are stored privately with owner-scoped key and no provider URL persisted',
      videoEntry?.[0]?.includes(ALICE) &&
        videoEntry?.[1]?.contentType === 'video/mp4' &&
        videoEntry?.[1]?.body?.equals(MP4_BYTES) &&
        videoRecord?.storageKey === videoEntry?.[0] &&
        !JSON.stringify(synced.job).includes('cdn.heygen.example'),
    );
    const objectsAfterSync = storage.objects.size;
    const duplicate = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'repeated sync is idempotent and never double-charges or re-downloads',
      duplicate.duplicate === true &&
        storage.objects.size === objectsAfterSync &&
        adapter.state.calls.download === 1 &&
        repo.db.transactions.filter((entry) => entry.kind === 'capture').length === 1,
    );
  }

  {
    const adapter = makeLiveAdapter();
    const { service, repo, storage } = makeService(adapter);
    const submitted = await service.submitJob({
      userId: ALICE,
      input: makeInput(),
      imageUrl: 'https://signed.example/character.png',
    });
    adapter.state.statusResult = {
      providerStatus: 'failed',
      providerJobId: 'video_abc',
      failureCode: 'insufficient_credits',
      failure: 'HeyGen credits are insufficient for this generation. No charge was captured and any wallet hold was released.',
    };
    const synced = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'failed provider job releases the wallet hold exactly once and creates no fake video',
      synced.job.status === 'released' &&
        synced.job.walletStatus === 'released' &&
        synced.job.failureCode === 'insufficient_credits' &&
        repo.db.getBalance() === 500_000 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 1 &&
        repo.db.transactions.filter((entry) => entry.kind === 'capture').length === 0 &&
        adapter.state.calls.download === 0 &&
        ![...storage.objects.keys()].some((key) => /video/i.test(key)),
    );
  }

  {
    const adapter = makeLiveAdapter();
    const { service, repo } = makeService(adapter);
    adapter.state.submitError = new ProviderError(
      'HeyGen credits are insufficient for this generation. Add credits to your HeyGen account and try again. No wallet charge was made.',
      { provider: 'heygen-avatar-6', code: 'heygen_insufficient_credits', status: 402 },
    );
    let submitError = null;
    try {
      await service.submitJob({ userId: ALICE, input: makeInput(), imageUrl: 'https://signed.example/character.png' });
    } catch (error) {
      submitError = error;
    }
    const job = [...repo.db.jobs.values()][0];
    check(
      'provider rejection during submit releases the hold safely and reports the provider code',
      submitError?.code === 'heygen_insufficient_credits' &&
        job?.status === 'released' &&
        job?.walletStatus === 'released' &&
        repo.db.getBalance() === 500_000 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 1,
    );
  }

  {
    const adapter = makeLiveAdapter();
    const { service, repo } = makeService(adapter);
    const submitted = await service.submitJob({
      userId: ALICE,
      input: makeInput(),
      imageUrl: 'https://signed.example/character.png',
    });
    const held = submitted.job.reservedAmountKobo;
    adapter.state.fetchError = new ProviderError(
      'HeyGen status check timed out. The current wallet hold remains in place.',
      { provider: 'heygen-avatar-6', code: 'heygen_timeout', status: 504, retryable: true },
    );
    let syncError = null;
    try {
      await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    } catch (error) {
      syncError = error;
    }
    const waiting = await repo.getPresenterJob(submitted.job.id, ALICE);
    check(
      'status timeout preserves the wallet hold for a safe retry',
      syncError?.code === 'heygen_timeout' &&
        waiting.status === 'processing' &&
        waiting.walletStatus === 'reserved' &&
        repo.db.getBalance() === 500_000 - held &&
        repo.db.transactions.filter((entry) => entry.kind === 'capture').length === 0 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 0,
    );
    adapter.state.fetchError = null;
    adapter.state.statusResult = {
      providerStatus: 'cancelled',
      providerJobId: 'video_abc',
      failureCode: 'generation_cancelled',
      failure: 'HeyGen cancelled the video generation. No charge was captured and any wallet hold was released.',
    };
    const closed = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'later cancelled status releases the held funds once',
      closed.job.status === 'released' &&
        closed.job.walletStatus === 'released' &&
        repo.db.getBalance() === 500_000 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 1,
    );
  }

  {
    const adapter = makeLiveAdapter();
    const { service, repo } = makeService(adapter);
    const submitted = await service.submitJob({
      userId: ALICE,
      input: makeInput(),
      imageUrl: 'https://signed.example/character.png',
    });
    const held = submitted.job.reservedAmountKobo;
    adapter.state.downloadError = new ProviderError(
      'The completed video download timed out. It will be retried; the wallet hold is not captured yet.',
      { provider: 'heygen-avatar-6', code: 'heygen_timeout', status: 504, retryable: true },
    );
    let downloadError = null;
    try {
      await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    } catch (error) {
      downloadError = error;
    }
    const waiting = await repo.getPresenterJob(submitted.job.id, ALICE);
    check(
      'download timeout leaves the reservation held and does not mark the job complete',
      downloadError?.code === 'heygen_timeout' &&
        waiting.status === 'processing' &&
        waiting.walletStatus === 'reserved' &&
        repo.db.getBalance() === 500_000 - held &&
        repo.db.transactions.filter((entry) => entry.kind === 'capture').length === 0,
    );
    adapter.state.downloadError = null;
    const completed = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'retry after download timeout archives privately and captures exactly once',
      completed.job.status === 'completed' &&
        completed.job.walletStatus === 'captured' &&
        completed.job.capturedAmountKobo === held &&
        repo.db.transactions.filter((entry) => entry.kind === 'capture').length === 1 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 0,
    );
  }

  {
    const adapter = makeLiveAdapter();
    const { service, repo, storage } = makeService(adapter);
    const submitted = await service.submitJob({
      userId: ALICE,
      input: makeInput(),
      imageUrl: 'https://signed.example/character.png',
    });
    const held = submitted.job.reservedAmountKobo;
    adapter.state.statusResult = {
      providerStatus: 'completed',
      providerJobId: 'video_abc',
      durationSeconds: 601,
      videoUrl: VIDEO_URL,
    };
    const overlong = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'provider result over 600 seconds is released and never downloaded or captured',
      overlong.job.status === 'released' &&
        overlong.job.failureCode === 'duration_exceeds_limit' &&
        repo.db.getBalance() === 500_000 &&
        (500_000 - held) === waitingBalanceAfterReserve(repo, held) &&
        adapter.state.calls.download === 0 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 1 &&
        ![...storage.objects.keys()].some((key) => /video/i.test(key)),
    );
    check('overlong provider result message says no charge was captured', /No charge was captured/.test(overlong.job.failure || ''));
  }

  {
    const adapter = makeLiveAdapter();
    const { service, repo } = makeService(adapter);
    const submitted = await service.submitJob({
      userId: ALICE,
      input: makeInput(),
      imageUrl: 'https://signed.example/character.png',
    });
    adapter.state.statusResult = {
      providerStatus: 'completed',
      providerJobId: 'video_abc',
      durationSeconds: 12,
      videoUrl: null,
    };
    const missing = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'completed response without a downloadable video releases the hold safely',
      missing.job.status === 'released' &&
        missing.job.failureCode === 'missing_video' &&
        repo.db.getBalance() === 500_000 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 1,
    );
  }

  {
    const adapter = makeLiveAdapter();
    const { service, repo } = makeService(adapter, { storage: makeStorage({ failVideo: true }) });
    const submitted = await service.submitJob({
      userId: ALICE,
      input: makeInput(),
      imageUrl: 'https://signed.example/character.png',
    });
    const archiveFailed = await service.syncJob({ jobId: submitted.job.id, userId: ALICE });
    check(
      'R2 archive failure releases funds and never reports a fake completed video',
      archiveFailed.job.status === 'released' &&
        archiveFailed.job.failureCode === 'storage_archive_failed' &&
        repo.db.getBalance() === 500_000 &&
        repo.db.transactions.filter((entry) => entry.kind === 'capture').length === 0 &&
        repo.db.transactions.filter((entry) => entry.kind === 'refund').length === 1,
    );
  }
}

function waitingBalanceAfterReserve(repo, held) {
  return repo.db.getBalance() === 500_000 - held ? 0 : -1;
}

async function main() {
  await adapterChecks();
  await serviceChecks();
  console.log(`\nFull-Body Presenter live integration preparation: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log(`  Failures: ${failures.join(', ')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
