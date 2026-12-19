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

const AD_ENV = ['HEYGEN_API_KEY', 'HEYGEN_API_BASE_URL', 'PUBLIC_BASE_URL'];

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

async function api(pathname, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${BASE}${pathname}`, {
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

    const voices = await api('/api/advertising/voices', { cookie: aliceCookie });
    check('voices endpoint reports provider_not_connected (503)', voices.status === 503 && voices.json?.error === 'provider_not_connected');

    /* upload avatar + product images for alice, one product image for bob */
    const avatar = await api('/api/files', { method: 'POST', cookie: aliceCookie, body: { kind: 'avatar_image', dataUrl: imageDataUrl, filename: 'ada-avatar.png' } });
    const product = await api('/api/files', { method: 'POST', cookie: aliceCookie, body: { kind: 'product_image', dataUrl: imageDataUrl, filename: 'glow-cream.png' } });
    check('avatar image uploads for advertising', avatar.status === 201 && avatar.json?.file?.kind === 'avatar_image', avatar.text);
    check('product image uploads for advertising', product.status === 201 && product.json?.file?.kind === 'product_image', product.text);
    check('uploads are private (no public bucket URL exposed)', !/https?:\/\/.*r2|storageKey/i.test(avatar.text));

    const bobProduct = await api('/api/files', { method: 'POST', cookie: bobCookie, body: { kind: 'product_image', dataUrl: imageDataUrl, filename: 'bob-product.png' } });
    check('bob uploads a product image', bobProduct.status === 201);

    const avatarId = avatar.json.file.id;
    const productId = product.json.file.id;

    const validBody = {
      title: 'Glow Cream launch',
      adPrompt: 'A friendly beauty expert presents Glow Cream in a bright studio.',
      script: 'Meet Glow Cream, the skincare that makes your skin shine every day.',
      durationSeconds: 30,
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

    const listed = await api('/api/advertising/jobs', { cookie: aliceCookie });
    check('advertising history lists the job', listed.status === 200 && listed.json?.jobs?.some?.((item) => item.id === job.id), listed.text);
    const fetched = await api(`/api/advertising/jobs/${job.id}`, { cookie: aliceCookie });
    check('owner can read the job', fetched.status === 200 && fetched.json?.job?.id === job.id);

    const download = await api(`/api/advertising/jobs/${job.id}/download`, { cookie: aliceCookie });
    check('download refuses with 409 while there is no real video', download.status === 409 && download.json?.error === 'no_video_file');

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
    const surface = [catalog.text, voices.text, created.text, listed.text, fetched.text].join('\n');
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

async function main() {
  await adapterChecks();
  /* Restore the real fetch before the HTTP checks talk to the local server. */
  globalThis.fetch = realFetch;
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
