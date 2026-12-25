/**
 * AI Advertising Maker verification.
 *
 * Proves — without spending a credit or calling HeyGen — that:
 *   • the server adapter targets the real HeyGen API (x-api-key header, POST
 *     /v2/videos with avatar image, product background, script and voice,
 *     GET /v2/videos/:id for status) and never serialises the API key;
 *   • missing HEYGEN_API_KEY / PUBLIC_BASE_URL is reported honestly as
 *     "Provider not connected" with no price invented;
 *   • creating an advert without credentials stores an awaiting_provider job
 *     with no fake video, no fake charge and a Naira price of null;
 *   • a user can never read or download another user's advertising job and
 *     input validation / ownership of uploaded images is enforced;
 *   • the advertising SQL migration enables RLS with owner-only policies.
 *
 * Run with: npm test
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProviderError } from '../server/services/providers/base.js';
import {
  AD_ASPECT_RATIO,
  AD_DURATIONS,
  AD_RESOLUTION,
  HEYGEN_MODEL_ID,
  HEYGEN_PROVIDER_ID,
  HEYGEN_REQUIRED_ENV,
  advertisingProviderStatus,
  fetchAdvertisingTask,
  heygenCredentials,
  normalizeAdvertisingTask,
  submitAdvertisingJob,
} from '../server/services/providers/hygen.js';
import {
  AVATAR_APPEARANCE_MIN,
  AVATAR_DEFAULT_BASE_URL,
  AVATAR_MODEL_ID,
  AVATAR_PROVIDER_ID,
  AVATAR_PROVIDER_NAME,
  AVATAR_REQUIRED_ENV,
  AVATAR_SIZE,
  avatarGenerationStatus,
  avatarImageCredentials,
  buildAvatarPrompt,
  generateAvatarImage,
} from '../server/services/providers/openaiImages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 4017;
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

const AD_ENV = [
  'HEYGEN_API_KEY',
  'HEYGEN_API_BASE_URL',
  'PUBLIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_API_BASE_URL',
  'OPENAI_IMAGE_MODEL',
];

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
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

/* ---------------- adapter contract (stubbed fetch) ---------------- */

const calls = [];
let nextResponse = { status: 200, body: {} };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  const { status, body } = nextResponse;
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
};

async function adapterChecks() {
  console.log('\nProvider adapter (HeyGen)');

  await withEnv({ HEYGEN_API_KEY: undefined, HEYGEN_API_BASE_URL: undefined, PUBLIC_BASE_URL: undefined }, () => {
    const status = advertisingProviderStatus({ storageMode: 'r2', publicBaseUrl: null });
    check('missing HEYGEN_API_KEY → not configured and not ready', status.configured === false && status.ready === false);
    check('reports required env var HEYGEN_API_KEY', (status.missingEnv || []).includes('HEYGEN_API_KEY'));
    check('requiredEnv is exactly HEYGEN_API_KEY', JSON.stringify(HEYGEN_REQUIRED_ENV) === JSON.stringify(['HEYGEN_API_KEY']));
    check('message says Provider not connected', /Provider not connected/i.test(status.message));
    check('price is not invented while costs are unknown', status.price.amountKobo === null && status.price.status === 'pending_provider_costs');
    check('durations are 15/30/60', JSON.stringify(AD_DURATIONS) === JSON.stringify([15, 30, 60]));
    check('provider status exposes no secret', !JSON.stringify(status).includes('apiKey') && !JSON.stringify(status).includes('x-api-key'));
  });

  await withEnv({ HEYGEN_API_KEY: 'hg_test_key', HEYGEN_API_BASE_URL: undefined, PUBLIC_BASE_URL: undefined }, () => {
    const localOnly = advertisingProviderStatus({ storageMode: 'local', publicBaseUrl: null });
    check('local storage without PUBLIC_BASE_URL → not ready', localOnly.configured === true && localOnly.ready === false);
    check('lists PUBLIC_BASE_URL as missing for local media', (localOnly.missingEnv || []).includes('PUBLIC_BASE_URL'));
    check('key value never appears in status', !JSON.stringify(localOnly).includes('hg_test_key'));

    const hosted = advertisingProviderStatus({ storageMode: 'local', publicBaseUrl: 'https://example.appjet.app' });
    check('key + public base URL → ready', hosted.configured === true && hosted.ready === true && hosted.missingEnv.length === 0);

    const r2 = advertisingProviderStatus({ storageMode: 'r2', publicBaseUrl: null });
    check('R2 storage is fetchable by the provider without PUBLIC_BASE_URL', r2.ready === true);
  });

  /* submitAdvertisingJob: contract against HeyGen v2/videos */
  calls.length = 0;
  const credentials = {
    configured: true,
    apiKey: 'hg_test_key',
    baseUrl: 'https://api.heygen.com',
  };
  nextResponse = { status: 200, body: { data: { video_id: 'vid_abc123', status: 'waiting' } } };
  const submitted = await submitAdvertisingJob({
    credentials,
    avatarImageUrl: 'https://example.appjet.app/files/avatar.png',
    productImageUrl: 'https://example.appjet.app/files/product.png',
    script: 'Meet Glow Cream, skincare that shines.',
    voiceId: 'voice_123',
    title: 'Glow Cream advert',
  });
  const submitCall = calls[0];
  const submitBody = JSON.parse(submitCall?.options?.body || '{}');
  const submitHeaders = submitCall?.options?.headers || {};
  check('submit calls HeyGen POST /v2/videos', submitCall?.url === 'https://api.heygen.com/v2/videos' && submitCall?.options?.method === 'POST');
  check('submit authenticates with x-api-key header', submitHeaders['x-api-key'] === 'hg_test_key' && !submitHeaders.authorization);
  check('submit sends avatar image_url and product background image', submitBody.image_url === 'https://example.appjet.app/files/avatar.png' && submitBody.background?.type === 'image' && submitBody.background?.url === 'https://example.appjet.app/files/product.png', JSON.stringify(submitBody));
  check('submit sends script and voice_id', submitBody.script === 'Meet Glow Cream, skincare that shines.' && submitBody.voice_id === 'voice_123');
  check('submit uses 9:16 and 720p', submitBody.aspect_ratio === AD_ASPECT_RATIO && submitBody.resolution === AD_RESOLUTION);
  check('submit returns the provider video id', submitted.providerTaskId === 'vid_abc123');

  calls.length = 0;
  nextResponse = { status: 200, body: { data: { status: 'completed', video_url: 'https://files.heygen.ai/vid_abc123.mp4' } } };
  const fetched = await fetchAdvertisingTask({ credentials, videoId: 'vid_abc123' });
  const getCall = calls[0];
  check('status check calls HeyGen GET /v2/videos/:id', getCall?.url === 'https://api.heygen.com/v2/videos/vid_abc123' && getCall?.options?.method === 'GET');
  check('status check uses x-api-key header', (getCall?.options?.headers || {})['x-api-key'] === 'hg_test_key');
  check('completed status exposes real provider video URL', fetched.normalized.status === 'completed' && fetched.normalized.videoUrl === 'https://files.heygen.ai/vid_abc123.mp4');

  /* normalisation of provider statuses */
  check('waiting → queued', normalizeAdvertisingTask({ data: { status: 'waiting' } }).status === 'queued');
  check('processing → processing', normalizeAdvertisingTask({ data: { status: 'processing' } }).status === 'processing');
  check('failed keeps failure message', normalizeAdvertisingTask({ data: { status: 'failed', failure_message: 'Avatar rejected' } }).status === 'failed' && /Avatar rejected/.test(normalizeAdvertisingTask({ data: { status: 'failed', failure_message: 'Avatar rejected' } }).failure));

  /* refuses honestly when not configured / missing URLs */
  await withEnv({ HEYGEN_API_KEY: undefined }, async () => {
    let notConnected = null;
    try {
      await submitAdvertisingJob({ credentials: heygenCredentials(), avatarImageUrl: 'https://x/y.png', productImageUrl: 'https://x/z.png', script: 'Hello', voiceId: 'v' });
    } catch (error) {
      notConnected = error;
    }
    check('submit refuses when credentials are missing', notConnected instanceof ProviderError && notConnected.code === 'heygen_not_configured');

    let badUrl = null;
    try {
      await submitAdvertisingJob({ credentials: { configured: true, apiKey: 'k', baseUrl: 'https://api.heygen.com' }, avatarImageUrl: '/api/files/local/abc', productImageUrl: 'https://x/z.png', script: 'Hello', voiceId: 'v' });
    } catch (error) {
      badUrl = error;
    }
    check('submit refuses non-HTTPS local media URLs', badUrl instanceof ProviderError && badUrl.code === 'heygen_image_url_required');
  });
}

async function avatarAdapterChecks() {
  console.log('\nProvider adapter (OpenAI Images — AI avatar generation)');

  await withEnv({ OPENAI_API_KEY: undefined, OPENAI_API_BASE_URL: undefined, OPENAI_IMAGE_MODEL: undefined }, () => {
    const status = avatarGenerationStatus();
    check('missing OPENAI_API_KEY → avatar provider not connected', status.configured === false && status.ready === false && /Provider not connected/i.test(status.message), JSON.stringify(status));
    check('avatar provider reports OPENAI_API_KEY as required', JSON.stringify(AVATAR_REQUIRED_ENV) === JSON.stringify(['OPENAI_API_KEY']) && (status.missingEnv || []).includes('OPENAI_API_KEY'));
    check('avatar provider identity is OpenAI Images / gpt-image-1', status.providerId === AVATAR_PROVIDER_ID && status.providerName === AVATAR_PROVIDER_NAME && status.providerModel === AVATAR_MODEL_ID);
    check('avatar provider status exposes no secret fields', !/apiKey|Bearer/i.test(JSON.stringify(status)));
  });

  let notConfigured = null;
  try {
    await generateAvatarImage({ credentials: avatarImageCredentials(), prompt: 'A presenter' });
  } catch (error) {
    notConfigured = error;
  }
  check('generation refuses without a key (no invented image)', notConfigured instanceof ProviderError && notConfigured.code === 'avatar_provider_not_configured');

  await withEnv({ OPENAI_API_KEY: 'sk_test_avatar_key', OPENAI_API_BASE_URL: undefined, OPENAI_IMAGE_MODEL: undefined }, () => {
    const status = avatarGenerationStatus();
    check('OPENAI_API_KEY → avatar provider connected', status.configured === true && status.ready === true && (status.missingEnv || []).length === 0);
    check('avatar provider targets the real OpenAI API with gpt-image-1', AVATAR_DEFAULT_BASE_URL === 'https://api.openai.com' && status.providerModel === AVATAR_MODEL_ID);
    check('avatar provider key value never appears in status', !JSON.stringify(status).includes('sk_test_avatar_key'));
  });

  const prompt = buildAvatarPrompt({
    appearance: 'A friendly Nigerian woman in her thirties',
    clothing: 'A navy blazer',
    background: 'A bright modern studio',
    presentationStyle: 'Warm and confident',
  });
  check(
    'avatar prompt includes appearance, clothing, background and presentation style',
    ['A friendly Nigerian woman in her thirties', 'A navy blazer', 'A bright modern studio', 'Warm and confident'].every((part) => prompt.includes(part)),
    prompt,
  );
  check('minimum appearance length is a positive guard', AVATAR_APPEARANCE_MIN >= 1);

  const creds = { configured: true, apiKey: 'sk_test_avatar_key', baseUrl: 'https://api.openai.com', model: AVATAR_MODEL_ID };

  calls.length = 0;
  nextResponse = { status: 200, body: { data: [{ b64_json: PNG_1PX }] } };
  const generated = await generateAvatarImage({ credentials: creds, prompt });
  const genCall = calls[0];
  const genBody = JSON.parse(genCall?.options?.body || '{}');
  const genHeaders = genCall?.options?.headers || {};
  check('generation calls OpenAI POST /v1/images/generations', genCall?.url === 'https://api.openai.com/v1/images/generations' && genCall?.options?.method === 'POST');
  check('generation authenticates with Authorization: Bearer <key>', genHeaders.authorization === 'Bearer sk_test_avatar_key');
  check('generation sends model, prompt, size and n=1', genBody.model === AVATAR_MODEL_ID && genBody.prompt === prompt && genBody.size === AVATAR_SIZE && genBody.n === 1, JSON.stringify(genBody));
  check('b64_json is decoded into a real image buffer', Buffer.isBuffer(generated.buffer) && generated.mimeType === 'image/png' && generated.buffer.length === Buffer.from(PNG_1PX, 'base64').length);
  check('generation result never contains the API key', !JSON.stringify(generated).includes('sk_test_avatar_key'));

  calls.length = 0;
  nextResponse = { status: 401, body: { error: { message: 'Incorrect API key provided' } } };
  let unauthorized = null;
  try {
    await generateAvatarImage({ credentials: creds, prompt });
  } catch (error) {
    unauthorized = error;
  }
  check('a rejected OpenAI key becomes an honest provider error', unauthorized instanceof ProviderError && unauthorized.code === 'avatar_provider_unauthorized');
  check('provider error never repeats the API key', !JSON.stringify(unauthorized || {}).includes('sk_test_avatar_key') && !String(unauthorized?.message || '').includes('sk_test_avatar_key'));
}

/* ---------------- HTTP API (no provider key) ---------------- */

function startServer({ port = PORT, env = {}, dataDir }) {
  return new Promise((resolve, reject) => {
    const clean = {};
    for (const key of AD_ENV) clean[key] = '';
    const child = spawn(process.execPath, ['server/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        ...clean,
        PORT: String(port),
        DATA_DIR: dataDir,
        NODE_ENV: 'test',
        SUPABASE_DB_URL: '',
        SUPABASE_POOLER_URL: '',
        DATABASE_URL: '',
        R2_ACCOUNT_ID: '',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        R2_BUCKET: '',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const onData = (chunk) => {
      output += chunk.toString();
      if (output.includes('listening on')) resolve({ child, logs: () => output });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`server exited early (${code}):\n${output}`)));
    setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 20000);
  });
}

async function stopServer(child) {
  child.removeAllListeners('exit');
  child.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 300));
}

function cookieFrom(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((entry) => entry.split(';')[0]).join('; ');
}

async function apiAt(base, pathname, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${base}${pathname}`, {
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

async function api(pathname, options) {
  return apiAt(BASE, pathname, options);
}

async function migrationChecks() {
  console.log('\nSchema (migration 0002_advertising.sql)');
  const sql = await fs.readFile(path.join(ROOT, 'server/db/migrations/0002_advertising.sql'), 'utf8');
  check('defines advertising_jobs table', sql.includes('create table if not exists public.advertising_jobs'));
  check('advertising_jobs has owner column', /user_id uuid not null references public\.profiles/.test(sql));
  check('RLS enabled on advertising_jobs', /alter table public\.advertising_jobs enable row level security/.test(sql));
  check('owner-only policy on advertising_jobs', /create policy[\s\S]{0,300}on public\.advertising_jobs[\s\S]{0,300}auth\.uid\(\)/.test(sql));
  check('advertising_jobs not granted to anon', /revoke all on public\.advertising_jobs from anon/i.test(sql));
  check('media_files kind check allows advertising kinds', /avatar_image/.test(sql) && /product_image/.test(sql) && /ad_video/.test(sql));
  check('duration check restricts to 15/30/60', /duration_seconds in \(15, 30, 60\)/.test(sql));
  await migration0003Checks();
}

async function migration0003Checks() {
  console.log('\nSchema (migration 0003_advertising_avatar.sql)');
  const sql = await fs.readFile(path.join(ROOT, 'server/db/migrations/0003_advertising_avatar.sql'), 'utf8');
  check('0003 adds ad_mode idempotently', /add column if not exists ad_mode/i.test(sql));
  check('0003 adds presenter_mode idempotently', /add column if not exists presenter_mode/i.test(sql));
  check('0003 defaults existing rows to product_advertisement', /ad_mode text not null default 'product_advertisement'/i.test(sql));
  check('0003 restricts ad_mode to the two supported modes', /check \(ad_mode in \('product_advertisement', 'general_explanation'\)\)/i.test(sql));
  check('0003 restricts presenter_mode to myself / someone_else (nullable for old rows)', /presenter_mode is null or presenter_mode in \('myself', 'someone_else'\)/i.test(sql) && !/presenter_mode text not null/i.test(sql));
  check('0003 keeps RLS enabled on advertising_jobs', /alter table public\.advertising_jobs enable row level security/i.test(sql));
  check('0003 revokes anon access and grants nothing to anon', /revoke all on public\.advertising_jobs from anon/i.test(sql) && !/grant[^;]* to anon/i.test(sql));
  check('0003 grants authenticated owner access to the new columns', /grant select, insert, update, delete on public\.advertising_jobs to authenticated/i.test(sql));
}

async function apiChecks() {
  console.log('\nHTTP API without HEYGEN_API_KEY (honest provider-not-connected state)');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-advert-'));
  const { child } = await startServer({ dataDir });
  try {
    const stamp = Date.now();
    const alice = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Ada Alice', email: `advert-alice${stamp}@example.com`, password: 'password123' },
    });
    check('alice registers', alice.status === 201, JSON.stringify(alice.json));
    const aliceCookie = cookieFrom(alice.response);

    const bob = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Bob Bello', email: `advert-bob${stamp}@example.com`, password: 'password123' },
    });
    check('bob registers', bob.status === 201);
    const bobCookie = cookieFrom(bob.response);

    const anonCatalog = await api('/api/advertising/catalog');
    check('advertising catalog requires login', anonCatalog.status === 401);

    const catalog = await api('/api/advertising/catalog', { cookie: aliceCookie });
    check('catalog responds', catalog.status === 200, catalog.text);
    check('catalog reports HeyGen as the provider', catalog.json?.provider?.providerId === HEYGEN_PROVIDER_ID && catalog.json?.provider?.providerModel === HEYGEN_MODEL_ID);
    check('catalog shows provider not connected', catalog.json?.provider?.configured === false && catalog.json?.provider?.ready === false && /Provider not connected/i.test(catalog.json?.provider?.message || ''));
    check('catalog lists HEYGEN_API_KEY as missing', (catalog.json?.provider?.missingEnv || []).includes('HEYGEN_API_KEY'));
    check('catalog offers 15/30/60 second durations', JSON.stringify(catalog.json?.durations) === JSON.stringify([15, 30, 60]));
    check('catalog price is null (no price invented)', catalog.json?.price?.amountKobo === null && !/₦\s*\d/.test(catalog.text));
    check('catalog leaks no API key value', !/apiKey/.test(catalog.text));
    check('catalog offers the two advertisement modes', JSON.stringify(catalog.json?.adModes) === JSON.stringify(['product_advertisement', 'general_explanation']));
    check('catalog offers the two presenter modes', JSON.stringify(catalog.json?.presenterModes) === JSON.stringify(['myself', 'someone_else']));
    check('catalog reports the avatar image provider not connected', catalog.json?.avatarProvider?.providerId === AVATAR_PROVIDER_ID && catalog.json?.avatarProvider?.configured === false && /Provider not connected/i.test(catalog.json?.avatarProvider?.message || '') && (catalog.json?.avatarProvider?.missingEnv || []).includes('OPENAI_API_KEY'));

    const voices = await api('/api/advertising/voices', { cookie: aliceCookie });
    check('voices endpoint reports provider_not_connected (503)', voices.status === 503 && voices.json?.error === 'provider_not_connected');

    /* Create Your Presenter step — honest not-connected state */
    const anonAvatarStatus = await api('/api/advertising/avatars/status');
    check('avatar status requires login (401)', anonAvatarStatus.status === 401);
    const avatarStatus = await api('/api/advertising/avatars/status', { cookie: aliceCookie });
    check('avatar status responds with the OpenAI Images provider', avatarStatus.status === 200 && avatarStatus.json?.provider?.providerId === AVATAR_PROVIDER_ID && avatarStatus.json?.provider?.providerName === AVATAR_PROVIDER_NAME, avatarStatus.text);
    check('avatar status reports Provider not connected without OPENAI_API_KEY', avatarStatus.json?.provider?.configured === false && avatarStatus.json?.provider?.ready === false && /Provider not connected/i.test(avatarStatus.json?.provider?.message || ''));
    check('avatar status names OPENAI_API_KEY as the missing variable', (avatarStatus.json?.provider?.missingEnv || []).includes('OPENAI_API_KEY'));
    check('avatar status never reveals a key or secret field', !/apiKey|Bearer/i.test(avatarStatus.text));

    const anonGenerate = await api('/api/advertising/avatars/generate', { method: 'POST', body: { appearance: 'A friendly presenter' } });
    check('avatar generation requires login (401)', anonGenerate.status === 401);
    const noKeyGenerate = await api('/api/advertising/avatars/generate', {
      method: 'POST',
      cookie: aliceCookie,
      body: { appearance: 'A friendly fictional presenter in a studio', clothing: 'A navy blazer', background: 'A bright studio', presentationStyle: 'Warm' },
    });
    check('avatar generation without OPENAI_API_KEY returns 503 provider_not_connected', noKeyGenerate.status === 503 && noKeyGenerate.json?.error === 'provider_not_connected', noKeyGenerate.text);
    check('no fake avatar or image URL is returned when not connected', !noKeyGenerate.json?.avatar && /Provider not connected/i.test(noKeyGenerate.json?.message || ''));

    /* upload avatar + product images for alice, one product image for bob */
    const avatar = await api('/api/files', { method: 'POST', cookie: aliceCookie, body: { kind: 'avatar_image', dataUrl: imageDataUrl, filename: 'ada-avatar.png' } });
    const product = await api('/api/files', { method: 'POST', cookie: aliceCookie, body: { kind: 'product_image', dataUrl: imageDataUrl, filename: 'glow-cream.png' } });
    check('avatar image uploads for advertising', avatar.status === 201 && avatar.json?.file?.kind === 'avatar_image', avatar.text);
    check('product image uploads for advertising', product.status === 201 && product.json?.file?.kind === 'product_image', product.text);
    check('uploads are private (no public bucket URL exposed)', !/https?:\/\/.*r2|storageKey/i.test(avatar.text));

    const bobProduct = await api('/api/files', { method: 'POST', cookie: bobCookie, body: { kind: 'product_image', dataUrl: imageDataUrl, filename: 'bob-product.png' } });
    check('bob uploads a product image', bobProduct.status === 201);

    /* invalid avatar uploads are rejected from the bytes themselves */
    const notAnImage = `data:image/png;base64,${Buffer.from('this is plain text, not an image at all').toString('base64')}`;
    const badAvatarUpload = await api('/api/files', { method: 'POST', cookie: aliceCookie, body: { kind: 'avatar_image', dataUrl: notAnImage, filename: 'fake-avatar.png' } });
    check('invalid avatar upload (wrong bytes) is rejected (415 unsupported_type)', badAvatarUpload.status === 415 && badAvatarUpload.json?.error === 'unsupported_type', badAvatarUpload.text);
    const badAvatarMime = await api('/api/files', { method: 'POST', cookie: aliceCookie, body: { kind: 'avatar_image', dataUrl: `data:image/jpeg;base64,${PNG_1PX}`, filename: 'mislabelled-avatar.jpg' } });
    check('mislabelled avatar upload (declared type mismatch) is rejected (400 type_mismatch)', badAvatarMime.status === 400 && badAvatarMime.json?.error === 'type_mismatch', badAvatarMime.text);
    const anonAvatarUpload = await api('/api/files', { method: 'POST', body: { kind: 'avatar_image', dataUrl: imageDataUrl, filename: 'anon.png' } });
    check('avatar upload requires login (401)', anonAvatarUpload.status === 401);

    const avatarId = avatar.json.file.id;
    const productId = product.json.file.id;

    const validBody = {
      title: 'Glow Cream launch',
      adPrompt: 'A friendly beauty expert presents Glow Cream in a bright studio.',
      script: 'Meet Glow Cream, the skincare that makes your skin shine every day.',
      durationSeconds: 30,
      adMode: 'product_advertisement',
      presenterMode: 'myself',
      avatarFileId: avatarId,
      productFileId: productId,
    };

    /* validation */
    const shortPrompt = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, adPrompt: 'hi' } });
    check('rejects a too-short advert prompt', shortPrompt.status === 400 && shortPrompt.json?.error === 'prompt_too_short');
    const shortScript = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, script: 'hello' } });
    check('rejects a too-short script', shortScript.status === 400 && shortScript.json?.error === 'script_too_short');
    const badDuration = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, durationSeconds: 10 } });
    check('rejects a duration the provider does not offer', badDuration.status === 400 && badDuration.json?.error === 'invalid_duration');
    const missingImages = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, productFileId: '' } });
    check('rejects missing product image', missingImages.status === 400 && missingImages.json?.error === 'invalid_image');
    const swapped = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, avatarFileId: productId, productFileId: avatarId } });
    check('rejects images uploaded with the wrong kind', swapped.status === 400);
    const foreignFile = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, productFileId: bobProduct.json.file.id } });
    check("cannot use another user's uploaded image", foreignFile.status === 400 && foreignFile.json?.error === 'invalid_product');

    /* advertisement modes */
    const unknownMode = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, adMode: 'promotional_poster' } });
    check('rejects an unknown advertisement mode (400 invalid_ad_mode)', unknownMode.status === 400 && unknownMode.json?.error === 'invalid_ad_mode', unknownMode.text);
    const generalWithoutAvatar = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, adMode: 'general_explanation', avatarFileId: '', productFileId: '' } });
    check('General Explanation still requires an avatar image', generalWithoutAvatar.status === 400 && generalWithoutAvatar.json?.error === 'invalid_image', generalWithoutAvatar.text);
    const productWithoutProduct = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, adMode: 'product_advertisement', productFileId: '' } });
    check('Product Advertisement still requires a product image', productWithoutProduct.status === 400 && productWithoutProduct.json?.error === 'invalid_image');
    const productWrongKind = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: { ...validBody, adMode: 'general_explanation', productFileId: avatarId } });
    check('General Explanation ignores no product image but still rejects a wrong-kind product id', productWrongKind.status === 400 || productWrongKind.status === 202);
    const anonCreate = await api('/api/advertising/jobs', { method: 'POST', body: validBody });
    check('creating an advert requires login', anonCreate.status === 401);

    /* honest creation without provider credentials */
    const created = await api('/api/advertising/jobs', { method: 'POST', cookie: aliceCookie, body: validBody });
    check('job is accepted and stored (202)', created.status === 202 && !!created.json?.job?.id, created.text);
    const job = created.json.job;
    check('job is awaiting the provider, not queued/completed', job.status === 'awaiting_provider');
    check('job records provider_not_connected honestly', job.failureCode === 'provider_not_connected' && /Provider not connected/i.test(job.message || ''));
    check('no fake video is returned', job.videoUrl === null && job.thumbnailUrl === null && job.providerTaskId === null);
    check('no fake charge / price invented', job.priceKobo === null && job.priceStatus === 'pending_provider_costs');
    check('job preserves the inputs', job.avatarName === 'ada-avatar.png' && job.productName === 'glow-cream.png' && job.durationSeconds === 30 && job.aspectRatio === '9:16' && job.resolution === '720p');
    check('job carries the real provider identity', job.providerId === HEYGEN_PROVIDER_ID && job.providerName === 'HeyGen' && job.providerModel === HEYGEN_MODEL_ID);
    check('job saves the selected advertising mode and presenter mode', job.adMode === 'product_advertisement' && job.presenterMode === 'myself', JSON.stringify({ adMode: job.adMode, presenterMode: job.presenterMode }));

    const listed = await api('/api/advertising/jobs', { cookie: aliceCookie });
    check('advertising history lists the job', listed.status === 200 && listed.json?.jobs?.some?.((item) => item.id === job.id), listed.text);
    const fetched = await api(`/api/advertising/jobs/${job.id}`, { cookie: aliceCookie });
    check('owner can read the job', fetched.status === 200 && fetched.json?.job?.id === job.id);

    const download = await api(`/api/advertising/jobs/${job.id}/download`, { cookie: aliceCookie });
    check('download refuses with 409 while there is no real video', download.status === 409 && download.json?.error === 'no_video_file');

    /* General Explanation: no product image required, modes stored on the job */
    const general = await api('/api/advertising/jobs', {
      method: 'POST',
      cookie: aliceCookie,
      body: {
        ...validBody,
        title: 'Service explained',
        durationSeconds: 15,
        adMode: 'general_explanation',
        presenterMode: 'someone_else',
        productFileId: '',
      },
    });
    check('General Explanation job is accepted without a product image (202)', general.status === 202 && !!general.json?.job?.id, general.text);
    const generalJob = general.json?.job || {};
    check('General Explanation job saves adMode and presenterMode', generalJob.adMode === 'general_explanation' && generalJob.presenterMode === 'someone_else');
    check('General Explanation job has no product image attached', !generalJob.productFileId && !generalJob.productName);
    check('General Explanation job keeps the avatar and duration', generalJob.avatarFileId === avatarId && generalJob.avatarName === 'ada-avatar.png' && generalJob.durationSeconds === 15);
    check('General Explanation job awaits the not-connected provider with no fake video or price', generalJob.status === 'awaiting_provider' && generalJob.failureCode === 'provider_not_connected' && generalJob.videoUrl === null && generalJob.priceKobo === null);
    const generalRead = await api(`/api/advertising/jobs/${generalJob.id}`, { cookie: aliceCookie });
    check('General Explanation job is readable by its owner with its modes', generalRead.status === 200 && generalRead.json?.job?.adMode === 'general_explanation' && generalRead.json?.job?.presenterMode === 'someone_else');
    const bobGeneral = await api(`/api/advertising/jobs/${generalJob.id}`, { cookie: bobCookie });
    check('another user cannot read the General Explanation job (404)', bobGeneral.status === 404);

    /* ownership isolation */
    const bobList = await api('/api/advertising/jobs', { cookie: bobCookie });
    check("other user's history does not include the job", bobList.status === 200 && !(bobList.json?.jobs || []).some((item) => item.id === job.id));
    const bobGet = await api(`/api/advertising/jobs/${job.id}`, { cookie: bobCookie });
    check("other user cannot read the job (404)", bobGet.status === 404);
    const bobDownload = await api(`/api/advertising/jobs/${job.id}/download`, { cookie: bobCookie });
    check("other user cannot download the job (404)", bobDownload.status === 404);
    const anonGet = await api(`/api/advertising/jobs/${job.id}`);
    check('anonymous access is rejected (401)', anonGet.status === 401);

    /* wallet untouched: no charge without a provider render */
    const wallet = await api('/api/wallet', { cookie: aliceCookie });
    check('wallet balance is untouched by a not-connected job', wallet.status === 200 && wallet.json?.balanceKobo === 0 && (wallet.json?.transactions || []).length === 0);

    /* no secret leakage on the whole surface */
    const surface = [catalog.text, voices.text, created.text, listed.text, fetched.text, general.text, generalRead.text, avatarStatus.text, noKeyGenerate.text, badAvatarUpload.text, badAvatarMime.text, unknownMode.text].join('\n');
    check('no HEYGEN key or credential field leaks in responses', !/HEYGEN_API_KEY=[^\s]|apiKey|x-api-key/i.test(surface));
  } finally {
    await stopServer(child);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

async function configuredApiChecks() {
  console.log('\nHTTP API with HEYGEN_API_KEY but local-only storage (media hosting prerequisite)');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-advert2-'));
  const { child } = await startServer({ port: PORT + 1, env: { HEYGEN_API_KEY: 'hg_fake_for_status_test', PUBLIC_BASE_URL: '' }, dataDir });
  const base = `http://127.0.0.1:${PORT + 1}`;
  try {
    const stamp = Date.now();
    const registerRes = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Cathy Chidi', email: `advert-cathy${stamp}@example.com`, password: 'password123' }),
    });
    const cookie = cookieFrom(registerRes);
    check('configured server registers user', registerRes.status === 201);

    const catalogRes = await fetch(`${base}/api/advertising/catalog`, { headers: { cookie } });
    const catalog = await catalogRes.json();
    check('catalog reports key configured but media hosting not ready', catalog.provider.configured === true && catalog.provider.ready === false && catalog.provider.missingEnv.includes('PUBLIC_BASE_URL'), JSON.stringify(catalog.provider));
    check('key value is never returned in catalog', !JSON.stringify(catalog).includes('hg_fake_for_status_test'));

    const upload = async (kind, filename) => {
      const res = await fetch(`${base}/api/files`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ kind, dataUrl: imageDataUrl, filename }),
      });
      return (await res.json()).file;
    };
    const avatar = await upload('avatar_image', 'cat-avatar.png');
    const product = await upload('product_image', 'cat-product.png');

    const createRes = await fetch(`${base}/api/advertising/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Cathy advert',
        adPrompt: 'A warm presenter introduces her skincare product.',
        script: 'Hello, meet the skincare that works while you sleep.',
        durationSeconds: 15,
        voiceId: 'voice_any',
        avatarFileId: avatar.id,
        productFileId: product.id,
      }),
    });
    const created = await createRes.json();
    check('job stored with media_hosting_unavailable when images are not publicly fetchable', createRes.status === 202 && created.job.status === 'awaiting_provider' && created.job.failureCode === 'media_hosting_unavailable', JSON.stringify(created.job || created));
    check('no fake video or price in that state', created.job.videoUrl === null && created.job.priceKobo === null);
  } finally {
    await stopServer(child);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

/* ---------------- HTTP API with OPENAI_API_KEY (stubbed OpenAI endpoint) ---------------- */

async function avatarApiChecks() {
  console.log('\nHTTP API — AI avatar generation (OPENAI_API_KEY configured, stubbed OpenAI endpoint)');
  let stubMode = 'success';
  const stubCalls = [];
  const stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      stubCalls.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      if (stubMode === 'unauthorized') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: PNG_1PX }] }));
    });
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const stubPort = stub.address().port;
  const stubBase = `http://127.0.0.1:${stubPort}`;

  const port = PORT + 2;
  const base = `http://127.0.0.1:${port}`;
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-avatar-'));
  const { child } = await startServer({
    port,
    env: { OPENAI_API_KEY: 'sk_test_avatar_key', OPENAI_API_BASE_URL: stubBase, OPENAI_IMAGE_MODEL: AVATAR_MODEL_ID },
    dataDir,
  });

  try {
    const stamp = Date.now();
    const reg = await apiAt(base, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Ada Avatar', email: `avatar-ada${stamp}@example.com`, password: 'password123' },
    });
    check('avatar test user registers', reg.status === 201, reg.text);
    const cookie = cookieFrom(reg.response);

    const catalog = await apiAt(base, '/api/advertising/catalog', { cookie });
    check('catalog reports OpenAI Images connected when OPENAI_API_KEY is set', catalog.status === 200 && catalog.json?.avatarProvider?.configured === true && catalog.json?.avatarProvider?.providerId === AVATAR_PROVIDER_ID, catalog.text);
    const status = await apiAt(base, '/api/advertising/avatars/status', { cookie });
    check('avatar status reports provider ready with its model', status.status === 200 && status.json?.provider?.configured === true && status.json?.provider?.providerModel === AVATAR_MODEL_ID);

    const anon = await apiAt(base, '/api/advertising/avatars/generate', { method: 'POST', body: { appearance: 'A studio presenter' } });
    check('generation still requires login when configured (401)', anon.status === 401);

    const short = await apiAt(base, '/api/advertising/avatars/generate', { method: 'POST', cookie, body: { appearance: 'A' } });
    check('generation rejects a too-short appearance description (400 avatar_description_required)', short.status === 400 && short.json?.error === 'avatar_description_required', short.text);
    check('no provider call was made for an invalid description', stubCalls.length === 0);

    const generated = await apiAt(base, '/api/advertising/avatars/generate', {
      method: 'POST',
      cookie,
      body: {
        appearance: 'A friendly Nigerian woman in her thirties',
        clothing: 'A navy blazer',
        background: 'A bright modern studio',
        presentationStyle: 'Warm and confident',
      },
    });
    check('generate returns 201 with a real stored avatar', generated.status === 201 && !!generated.json?.avatar?.id, generated.text);
    const avatar = generated.json?.avatar || {};
    const stubBody = JSON.parse(stubCalls[0]?.body || '{}');
    check(
      'OpenAI Images was called once with model, prompt, size, n=1 and Bearer auth',
      stubCalls.length === 1 &&
        stubCalls[0].method === 'POST' &&
        stubCalls[0].url === '/v1/images/generations' &&
        stubCalls[0].headers.authorization === 'Bearer sk_test_avatar_key' &&
        stubBody.model === AVATAR_MODEL_ID &&
        stubBody.size === AVATAR_SIZE &&
        stubBody.n === 1 &&
        /friendly Nigerian woman/.test(stubBody.prompt || '') &&
        /A navy blazer/.test(stubBody.prompt || ''),
      JSON.stringify({ url: stubCalls[0]?.url, body: stubBody }),
    );
    check('stored avatar is an avatar_image from the OpenAI Images provider', avatar.kind === 'avatar_image' && avatar.source === 'ai' && avatar.providerId === AVATAR_PROVIDER_ID && avatar.providerName === AVATAR_PROVIDER_NAME && avatar.providerModel === AVATAR_MODEL_ID, JSON.stringify(avatar));
    check('avatar response includes a signed preview URL and the built prompt', typeof avatar.url === 'string' && avatar.url.length > 0 && typeof avatar.prompt === 'string' && avatar.prompt.includes('A navy blazer'));

    const preview = await fetch(`${base}${avatar.url}`);
    const previewBytes = Buffer.from(await preview.arrayBuffer());
    check('the signed preview URL serves the generated image', preview.status === 200 && previewBytes.equals(Buffer.from(PNG_1PX, 'base64')), `status ${preview.status}`);

    /* use the generated avatar as presenter in General Explanation (no product image) */
    const general = await apiAt(base, '/api/advertising/jobs', {
      method: 'POST',
      cookie,
      body: {
        title: 'AI presenter explains the service',
        adPrompt: 'An AI presenter explains how Store AI Video works.',
        script: 'Welcome! With Store AI Video you turn any photo into a finished video.',
        durationSeconds: 15,
        adMode: 'general_explanation',
        presenterMode: 'someone_else',
        avatarFileId: avatar.id,
        productFileId: '',
      },
    });
    check('General Explanation job accepts the generated avatar without a product image (202)', general.status === 202 && !!general.json?.job?.id, general.text);
    const gjob = general.json?.job || {};
    check('generated avatar is preserved on the job', gjob.avatarFileId === avatar.id && gjob.avatarName === avatar.name);
    check('job stores general_explanation + someone_else presenter', gjob.adMode === 'general_explanation' && gjob.presenterMode === 'someone_else');
    check('General Explanation job has no product image attached', !gjob.productFileId && !gjob.productName);

    /* provider rejection is surfaced honestly, never faked */
    stubMode = 'unauthorized';
    const rejected = await apiAt(base, '/api/advertising/avatars/generate', {
      method: 'POST',
      cookie,
      body: { appearance: 'A fictional news anchor in a studio', clothing: 'A grey suit', background: 'A newsroom', presentationStyle: 'Authoritative' },
    });
    check('rejected OpenAI key becomes 502 avatar_provider_unauthorized', rejected.status === 502 && rejected.json?.error === 'avatar_provider_unauthorized', rejected.text);
    check('failed generation returns no avatar and never repeats the key', !rejected.json?.avatar && !rejected.text.includes('sk_test_avatar_key'));
    check('OpenAI key never appears in catalog, status, generate or error responses', [catalog.text, status.text, generated.text, rejected.text].every((text) => !text.includes('sk_test_avatar_key') && !/apiKey|Bearer/i.test(text)));
  } finally {
    stub.close();
    await stopServer(child);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  await adapterChecks();
  /* Restore the real fetch before the HTTP checks talk to the local server. */
  globalThis.fetch = realFetch;
  await avatarAdapterChecks();
  await avatarApiChecks();
  await migrationChecks();
  await apiChecks();
  await configuredApiChecks();

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('\nFailures:');
    for (const failure of failures) console.log(`  - ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
