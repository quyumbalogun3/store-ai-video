/**
 * Live Cloudflare R2 verification for Store AI Video.
 *
 * Uses a disposable account and tiny test files only. It never calls any AI or
 * payment provider.
 *
 *   node scripts/verify-r2-live.mjs upload    create test account + files
 *   node scripts/verify-r2-live.mjs persist   prove the same files after redeploy
 *   node scripts/verify-r2-live.mjs cleanup   remove the stored test files
 */
import { readFile, writeFile, rm } from 'node:fs/promises';

const BASE = (process.env.R2_LIVE_BASE || 'https://fmk6a62xdi.dev.onappjet.com').replace(/\/$/, '');
const STATE_PATH = process.env.R2_LIVE_STATE || '/tmp/store-ai-video-r2-live.json';
const PHASE = process.argv[2] || 'upload';

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_1PX, 'base64');
const MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from('isomiso2avc1mp41', 'ascii'),
  Buffer.alloc(64),
]);

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`);
  }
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

function isR2Url(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.r2.cloudflarestorage.com') &&
      parsed.searchParams.has('X-Amz-Signature')
    );
  } catch {
    return false;
  }
}

async function verifyStoredFile({ cookie, entry, label }) {
  const meta = await api(`/api/files/${entry.id}`, { cookie });
  check(`${label}: metadata endpoint works after redeploy`, meta.status === 200, `status ${meta.status}`);
  check(`${label}: metadata URL is a private signed R2 URL`, isR2Url(meta.json?.file?.url), meta.json?.file?.url);

  const preview = await fetch(meta.json.file.url);
  const previewBytes = Buffer.from(await preview.arrayBuffer());
  check(`${label}: signed preview URL returns HTTP 200 from R2`, preview.status === 200, `status ${preview.status}`);
  check(
    `${label}: preview content-type matches`,
    (preview.headers.get('content-type') || '').startsWith(entry.mimeType),
    preview.headers.get('content-type') || '',
  );
  check(`${label}: preview bytes match the original upload`, previewBytes.equals(Buffer.from(entry.bytesB64, 'base64')));

  const download = await api(`/api/files/${entry.id}/download`, { cookie });
  const location = download.response.headers.get('location') || '';
  check(`${label}: download route redirects to R2`, download.status === 302 && isR2Url(location), `status ${download.status}`);
  const downloaded = await fetch(location);
  const downloadedBytes = Buffer.from(await downloaded.arrayBuffer());
  check(`${label}: download returns HTTP 200 from R2`, downloaded.status === 200, `status ${downloaded.status}`);
  check(`${label}: downloaded bytes match the original upload`, downloadedBytes.equals(Buffer.from(entry.bytesB64, 'base64')));
}

async function uploadPhase() {
  const stamp = Date.now();
  const email = `r2-live-${stamp}@example.com`;
  const password = `R2-Live-${stamp}-Aa1!`;

  const register = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'R2 Live Test', email, password },
  });
  check('disposable test account created', register.status === 201, `status ${register.status} ${register.text.slice(0, 200)}`);
  const cookie = cookieFrom(register.response);
  if (!cookie) throw new Error('Registration did not return a session cookie.');

  const health = await api('/api/health');
  const storage = health.json?.storage || {};
  console.log('  storage health:', JSON.stringify(storage));

  const image = await api('/api/files', {
    method: 'POST',
    cookie,
    body: {
      kind: 'source_image',
      filename: 'r2-live-test.png',
      dataUrl: `data:image/png;base64,${PNG_1PX}`,
    },
  });
  check('image upload returns 201', image.status === 201, `status ${image.status} ${image.text.slice(0, 200)}`);
  if (image.status !== 201) {
    throw new Error(`Image upload failed: ${image.status} ${image.text.slice(0, 400)}`);
  }
  const imageFile = image.json.file;
  check('image upload returned a signed R2 URL', isR2Url(imageFile.url), imageFile.url);
  check('image is recorded as source_image', imageFile.kind === 'source_image');
  check('image upload response hides the storage key', !image.text.includes('storageKey'));

  const video = await api('/api/files', {
    method: 'POST',
    cookie,
    body: {
      kind: 'video',
      filename: 'r2-live-test.mp4',
      dataUrl: `data:video/mp4;base64,${MP4_BYTES.toString('base64')}`,
    },
  });
  check('video upload returns 201', video.status === 201, `status ${video.status} ${video.text.slice(0, 200)}`);
  if (video.status !== 201) {
    throw new Error(`Video upload failed: ${video.status} ${video.text.slice(0, 400)}`);
  }
  const videoFile = video.json.file;
  check('video upload returned a signed R2 URL', isR2Url(videoFile.url), videoFile.url);
  check('video is recorded as video', videoFile.kind === 'video');

  const state = {
    base: BASE,
    email,
    password,
    image: {
      id: imageFile.id,
      mimeType: 'image/png',
      bytesB64: PNG_BYTES.toString('base64'),
    },
    video: {
      id: videoFile.id,
      mimeType: 'video/mp4',
      bytesB64: MP4_BYTES.toString('base64'),
    },
  };
  await writeFile(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');

  await verifyStoredFile({ cookie, entry: state.image, label: 'image' });
  await verifyStoredFile({ cookie, entry: state.video, label: 'video' });
}

async function loginState() {
  const state = JSON.parse(await readFile(STATE_PATH, 'utf8'));
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { email: state.email, password: state.password },
  });
  check('existing test account can log in after redeploy', login.status === 200, `status ${login.status}`);
  const cookie = cookieFrom(login.response);
  if (!cookie) throw new Error('Login did not return a session cookie.');
  return { state, cookie };
}

async function persistPhase() {
  const { state, cookie } = await loginState();
  const health = await api('/api/health');
  console.log('  storage health:', JSON.stringify(health.json?.storage || {}));
  await verifyStoredFile({ cookie, entry: state.image, label: 'image' });
  await verifyStoredFile({ cookie, entry: state.video, label: 'video' });
}

async function cleanupPhase() {
  const { state, cookie } = await loginState();
  const imageDelete = await api(`/api/files/${state.image.id}`, { method: 'DELETE', cookie });
  check('test image deleted', imageDelete.status === 200 || imageDelete.status === 204, `status ${imageDelete.status}`);
  const videoDelete = await api(`/api/files/${state.video.id}`, { method: 'DELETE', cookie });
  check('test video deleted', videoDelete.status === 200 || videoDelete.status === 204, `status ${videoDelete.status}`);
  await rm(STATE_PATH, { force: true });
}

try {
  if (PHASE === 'upload') await uploadPhase();
  else if (PHASE === 'persist') await persistPhase();
  else if (PHASE === 'cleanup') await cleanupPhase();
  else throw new Error(`Unknown phase: ${PHASE}`);
} catch (error) {
  failures.push(error.message);
  console.log(`  FAIL ${error.message}`);
}

console.log(`\nR2 live ${PHASE}: ${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
