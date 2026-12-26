/**
 * Storage + database verification for Store AI Video.
 *
 * Covers the permanent-storage upgrade:
 *   • database adapter selection, health and migration safety
 *   • schema contains RLS + ownership policies for every table
 *   • account creation / login through the database adapter
 *   • one customer cannot read, download or delete another customer's records
 *   • image upload → signed retrieval → deletion
 *   • video storage → signed download → deletion
 *   • server-side type/size validation (declared type is not trusted)
 *   • honest failure when Supabase / R2 credentials are missing or wrong
 *
 * Run with: npm test
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generationColumns, toGeneration } from '../server/db/mappers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 4011;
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

/* Minimal MP4 header (ftyp box) so the server's magic-byte sniffing sees video/mp4. */
const MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from('isomiso2avc1mp41', 'ascii'),
  Buffer.alloc(64),
]);
const videoDataUrl = `data:video/mp4;base64,${MP4_BYTES.toString('base64')}`;

function startServer({ port = PORT, env = {}, dataDir }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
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
  const cookie = raw.map((entry) => entry.split(';')[0]).join('; ');
  return cookie;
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
  let json = null;
  const text = await response.text();
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, response };
}

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-store-'));

  /* ---------------------------------------------------------------- */
  console.log('\nSchema (migrations)');
  /* ---------------------------------------------------------------- */
  const schema = await fs.readFile(path.join(ROOT, 'server/db/migrations/0001_init.sql'), 'utf8');
  const aspectMigration = await fs
    .readFile(path.join(ROOT, 'server/db/migrations/0005_generation_aspect_auto.sql'), 'utf8')
    .catch(() => '');
  check(
    'migration 0005 allows the auto aspect ratio used by InfiniteTalk Fast',
    /aspect_ratio in \('auto'/.test(aspectMigration) && /alter table public\.generations/.test(aspectMigration),
  );
  const tables = ['profiles', 'media_files', 'generations', 'wallet_transactions'];
  for (const table of tables) {
    check(`schema defines table ${table}`, schema.includes(`create table if not exists public.${table}`));
    check(`RLS enabled on ${table}`, new RegExp(`alter table public\\.${table} enable row level security`).test(schema));
    check(`ownership policy for ${table}`, new RegExp(`on public\\.${table}[\\s\\S]{0,600}auth\\.uid\\(\\)`).test(schema));
  }
  check('schema defines table sessions', schema.includes('create table if not exists public.sessions'));
  check('RLS enabled on sessions', /alter table public\.sessions enable row level security/.test(schema));
  check(
    'sessions are deny-all for clients (no anon/authenticated policy)',
    !/create policy[\s\S]{0,200}on public\.sessions/i.test(schema) &&
      /revoke all on public\.sessions from anon/i.test(schema),
  );
  check('sessions are not granted to clients', !/grant[^;]*on public\.sessions to (anon|authenticated)/i.test(schema));
  check('wallet balance is not client-writable', /revoke[^;]*wallet_balance_kobo/i.test(schema) || /grant[^;]*update[^;]*full_name/i.test(schema));
  check('migrations are idempotent (if not exists)', (schema.match(/create table if not exists/g) || []).length >= 6);

  const migrate = await import(path.join(ROOT, 'server/db/migrate.js'));
  const noEnvMigration = await migrate.runMigrations({ env: {}, log: () => {} });
  check('migration reports missing credentials honestly', noEnvMigration.ok === false && /SUPABASE_DB_URL/.test(noEnvMigration.error || ''));
  const listed = await migrate.listMigrations();
  check('migration files are discovered in order', listed[0] === '0001_init.sql');

  /* ---------------------------------------------------------------- */
  console.log('\nServer with no Supabase / R2 credentials (local fallback)');
  /* ---------------------------------------------------------------- */
  const { child } = await startServer({ dataDir });
  try {
    const health = await api('/api/health');
    check('health responds', health.status === 200);
    check('database adapter reports json fallback', health.json?.database?.mode === 'local-json', JSON.stringify(health.json?.database));
    check('fallback is labelled temporary', health.json?.database?.persistence === 'ephemeral');
    check('storage adapter reports local fallback', health.json?.storage?.mode === 'local');
    check('storage is private', health.json?.storage?.private === true);
    check('missing R2 variables are listed', (health.json?.storage?.missing || []).includes('R2_BUCKET'));

    /* accounts */
    const stamp = Date.now();
    const alice = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Alice Ada', email: `alice${stamp}@example.com`, password: 'password123' },
    });
    check('register creates an account', alice.status === 201 && !!alice.json?.user?.id, JSON.stringify(alice.json));
    check('register never returns the password hash', !JSON.stringify(alice.json).includes('passwordHash'));
    const aliceCookie = cookieFrom(alice.response);

    const bob = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Bob Bello', email: `bob${stamp}@example.com`, password: 'password123' },
    });
    check('second account created', bob.status === 201);
    const bobCookie = cookieFrom(bob.response);

    const duplicate = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Alice Again', email: `alice${stamp}@example.com`, password: 'password123' },
    });
    check('duplicate email is rejected', duplicate.status === 409);

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { email: `alice${stamp}@example.com`, password: 'password123' },
    });
    check('login succeeds through the adapter', login.status === 200 && login.json?.user?.email?.startsWith('alice'));
    const loginCookie = cookieFrom(login.response);

    const badLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: `alice${stamp}@example.com`, password: 'wrong-password' },
    });
    check('wrong password is rejected', badLogin.status === 401);

    const me = await api('/api/auth/me', { cookie: loginCookie });
    check('session resolves to its own user', me.json?.user?.email === `alice${stamp}@example.com`);

    /* image upload → signed retrieval */
    const upload = await api('/api/files', {
      method: 'POST',
      cookie: aliceCookie,
      body: { dataUrl: imageDataUrl, kind: 'source_image', filename: 'portrait.png' },
    });
    check('image upload succeeds', upload.status === 201, JSON.stringify(upload.json));
    const file = upload.json?.file;
    check('upload returns a signed URL', typeof file?.url === 'string' && file.url.includes('sig='));
    check('upload response hides the object key', !JSON.stringify(upload.json).includes('storageKey'));
    check('upload records the real content type', file?.mimeType === 'image/png');
    check('upload keeps the filename', file?.originalName === 'portrait.png');

    const signed = await fetch(`${BASE}${file.url}`);
    check('signed URL serves the stored image', signed.status === 200);
    check('signed URL sets the stored content type', signed.headers.get('content-type')?.includes('image/png'));
    check('signed URL is not publicly cacheable', /private|no-store/.test(signed.headers.get('cache-control') || ''));
    const servedBytes = Buffer.from(await signed.arrayBuffer());
    check('served bytes match the upload', servedBytes.equals(Buffer.from(PNG_1PX, 'base64')));

    const tampered = await fetch(`${BASE}${file.url.replace(/sig=[0-9a-f]+/, 'sig=deadbeef')}`);
    check('tampered signature is refused', tampered.status === 403);

    const expired = await fetch(`${BASE}${file.url.replace(/exp=\d+/, 'exp=1')}`);
    check('expired signature is refused', expired.status === 403);

    const meta = await api(`/api/files/${file.id}`, { cookie: aliceCookie });
    check('owner can read file metadata', meta.status === 200 && meta.json?.file?.id === file.id);
    check('metadata never exposes the storage key', !JSON.stringify(meta.json).includes('storageKey'));

    /* video storage */
    const videoUpload = await api('/api/files', {
      method: 'POST',
      cookie: aliceCookie,
      body: { dataUrl: videoDataUrl, kind: 'video', filename: 'clip.mp4' },
    });
    check('video upload succeeds', videoUpload.status === 201, JSON.stringify(videoUpload.json));
    const videoFile = videoUpload.json?.file;
    check('video is recorded as video/mp4', videoFile?.mimeType === 'video/mp4');
    const videoDownload = await fetch(`${BASE}${videoFile.url}`);
    check('video signed download works', videoDownload.status === 200);
    check('video download content type', videoDownload.headers.get('content-type')?.includes('video/mp4'));
    const videoBytes = Buffer.from(await videoDownload.arrayBuffer());
    check('video bytes match the upload', videoBytes.equals(MP4_BYTES));

    const videoByRoute = await api(`/api/files/${videoFile.id}/download`, { cookie: aliceCookie });
    check('download route redirects to a signed URL', videoByRoute.status === 302 && /sig=/.test(videoByRoute.response.headers.get('location') || ''));

    /* server-side validation */
    const textFile = await api('/api/files', {
      method: 'POST',
      cookie: aliceCookie,
      body: { dataUrl: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}`, kind: 'source_image' },
    });
    check('non-image upload is rejected', textFile.status === 415, `status ${textFile.status}`);

    const mismatch = await api('/api/files', {
      method: 'POST',
      cookie: aliceCookie,
      body: {
        dataUrl: `data:image/png;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(80)]).toString('base64')}`,
        kind: 'source_image',
      },
    });
    check('declared type must match real bytes', mismatch.status === 400, `status ${mismatch.status}`);

    const huge = Buffer.concat([Buffer.from(PNG_1PX, 'base64'), Buffer.alloc(5 * 1024 * 1024)]);
    const oversized = await api('/api/files', {
      method: 'POST',
      cookie: aliceCookie,
      body: { dataUrl: `data:image/png;base64,${huge.toString('base64')}`, kind: 'source_image' },
    });
    check('oversized image is rejected', oversized.status === 413, `status ${oversized.status}`);

    const anonUpload = await api('/api/files', {
      method: 'POST',
      body: { dataUrl: imageDataUrl, kind: 'source_image' },
    });
    check('upload requires authentication', anonUpload.status === 401);

    /* studio flow: honest refusal while the providers are not connected */
    const wrongModel = await api('/api/generations', {
      method: 'POST',
      cookie: aliceCookie,
      body: {
        modelId: 'veo-3-fast',
        script: 'A slow cinematic push-in on the product with warm studio light',
        voice: 'voice',
        imageFileId: file.id,
        audioFileId: file.id,
      },
    });
    check(
      'the studio refuses any model other than InfiniteTalk Fast',
      wrongModel.status === 400 && wrongModel.json?.error === 'invalid_model',
      `${wrongModel.status} ${JSON.stringify(wrongModel.json)}`,
    );

    const noVoice = await api('/api/generations', {
      method: 'POST',
      cookie: aliceCookie,
      body: {
        script: 'A slow cinematic push-in on the product with warm studio light',
        voice: 'voice',
        imageFileId: file.id,
      },
    });
    check(
      'the studio refuses a video request with no generated speech',
      noVoice.status === 400 && noVoice.json?.error === 'missing_audio',
      `${noVoice.status} ${JSON.stringify(noVoice.json)}`,
    );

    const fakeAudio = await api('/api/generations', {
      method: 'POST',
      cookie: aliceCookie,
      body: {
        script: 'A slow cinematic push-in on the product with warm studio light',
        voice: 'voice',
        imageFileId: file.id,
        audioFileId: videoFile.id,
      },
    });
    check(
      'an uploaded video cannot stand in for generated speech',
      fakeAudio.status === 400 && fakeAudio.json?.error === 'invalid_audio',
      `${fakeAudio.status} ${JSON.stringify(fakeAudio.json)}`,
    );

    const aliceList = await api('/api/generations', { cookie: aliceCookie });
    check(
      'no job is created while the rendering provider is not connected',
      aliceList.status === 200 && (aliceList.json?.generations || []).length === 0,
      JSON.stringify(aliceList.json),
    );

    const bobList = await api('/api/generations', { cookie: bobCookie });
    check("other customer's history is empty", (bobList.json?.generations || []).length === 0);

    const bobReadFile = await api(`/api/files/${file.id}`, { cookie: bobCookie });
    check("other customer cannot read the file", bobReadFile.status === 404);

    const bobDownloadFile = await api(`/api/files/${file.id}/download`, { cookie: bobCookie });
    check("other customer cannot download the file", bobDownloadFile.status === 404);

    const bobDeleteFile = await api(`/api/files/${file.id}`, { method: 'DELETE', cookie: bobCookie });
    check("other customer cannot delete the file", bobDeleteFile.status === 404);

    const bobFiles = await api('/api/files', { cookie: bobCookie });
    check("other customer's file list is empty", (bobFiles.json?.files || []).length === 0);

    /* wallet + ledger survive the adapter swap */
    const wallet = await api('/api/wallet', { cookie: aliceCookie });
    check('wallet reads through the adapter', wallet.status === 200 && typeof wallet.json?.balanceKobo === 'number');
    check('wallet currency is Naira', wallet.json?.currency === 'NGN');
    check('payments still report not connected', wallet.json?.payments?.connected === false);
    const bobWallet = await api('/api/wallet', { cookie: bobCookie });
    check("other customer's wallet is separate", bobWallet.json?.balanceKobo === 0);

    /* deletion */
    const deleteImage = await api(`/api/files/${file.id}`, { method: 'DELETE', cookie: aliceCookie });
    check('owner can delete the image', deleteImage.status === 200 && deleteImage.json?.ok === true);
    const afterDelete = await api(`/api/files/${file.id}`, { cookie: aliceCookie });
    check('deleted file record is gone', afterDelete.status === 404);
    const deadLink = await fetch(`${BASE}${file.url}`);
    check('deleted object is no longer served', deadLink.status !== 200, `status ${deadLink.status}`);

    const deleteVideo = await api(`/api/files/${videoFile.id}`, { method: 'DELETE', cookie: aliceCookie });
    check('owner can delete the video', deleteVideo.status === 200);
    const videoAfterDelete = await fetch(`${BASE}${videoFile.url}`);
    check('deleted video is no longer served', videoAfterDelete.status !== 200);

    /* catalog reports the InfiniteTalk studio and keeps every earlier card's data */
    const catalog = await api('/api/catalog');
    const generator = catalog.json?.generator || {};
    check(
      'main generator offers InfiniteTalk Fast only',
      generator.modelId === 'wavespeed-ai/infinitetalk-fast' &&
        generator.modelName === 'InfiniteTalk Fast' &&
        generator.providerName === 'WaveSpeed AI',
      JSON.stringify(generator),
    );
    check('generator advertises the 10-minute maximum', generator.maxDurationSeconds === 600, String(generator.maxDurationSeconds));
    check('catalog exposes the speech provider', catalog.json?.tts?.providerName === 'ElevenLabs', catalog.json?.tts?.providerName);
    check('speech provider reports not connected', catalog.json?.tts?.connected === false, JSON.stringify(catalog.json?.tts?.connected));
    const ids = (catalog.json?.models || []).filter((model) => model.id !== 'infinitetalk-fast').map((model) => model.id);
    check(
      'five earlier model cards unchanged in the catalogue',
      ids.join(',') === 'veo-3-fast,kling-2-1,runway-gen4,luma-ray-2,seedance-1',
      ids.join(','),
    );
    check(
      'InfiniteTalk Fast is the only selectable studio model',
      (catalog.json?.models || []).filter((model) => model.selectable !== false).map((model) => model.id).join(',') ===
        'infinitetalk-fast',
      JSON.stringify((catalog.json?.models || []).map((model) => `${model.id}:${model.selectable}`)),
    );
    check('prices unchanged', catalog.json?.models?.find((model) => model.id === 'veo-3-fast')?.nairaPerSecond === 420);
    check('duration rules unchanged', catalog.json?.models?.find((model) => model.id === 'veo-3-fast')?.durations?.join(',') === '8');

    const logout = await api('/api/auth/logout', { method: 'POST', cookie: aliceCookie });
    check('logout succeeds', logout.status === 200);
    const afterLogout = await api('/api/auth/me', { cookie: aliceCookie });
    check('session is revoked on logout', afterLogout.json?.user === null);
  } finally {
    await stopServer(child);
  }

  /* ---------------------------------------------------------------- */
  console.log('\nServer with unreachable Supabase credentials');
  /* ---------------------------------------------------------------- */
  const brokenDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-broken-'));
  const broken = await startServer({
    port: PORT + 1,
    dataDir: brokenDir,
    env: { SUPABASE_DB_URL: 'postgres://user:pass@127.0.0.1:59999/postgres' },
  });
  try {
    const health = await fetch(`http://127.0.0.1:${PORT + 1}/api/health`).then((r) => r.json());
    check('database adapter switches to supabase mode', health?.database?.mode === 'supabase', JSON.stringify(health?.database));
    check('unreachable database is reported, not hidden', health?.database?.connected === false);
    check('health explains the failure', typeof health?.database?.error === 'string' && health.database.error.length > 0);

    const register = await fetch(`http://127.0.0.1:${PORT + 1}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Broken Test', email: `broken${Date.now()}@example.com`, password: 'password123' }),
    });
    const body = await register.json();
    check('register fails loudly with 503', register.status === 503, `status ${register.status}`);
    check('no silent fallback to the JSON file', body?.error === 'database_unavailable', JSON.stringify(body));
  } finally {
    await stopServer(broken.child);
  }

  /* ---------------------------------------------------------------- */
  console.log('\nServer with invalid R2 credentials');
  /* ---------------------------------------------------------------- */
  const r2Dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-r2-'));
  const r2 = await startServer({
    port: PORT + 2,
    dataDir: r2Dir,
    env: {
      R2_ACCOUNT_ID: 'deadbeefdeadbeefdeadbeefdeadbeef',
      R2_ACCESS_KEY_ID: 'a'.repeat(64),
      R2_SECRET_ACCESS_KEY: 'b'.repeat(64),
      R2_BUCKET: 'store-ai-video-test',
    },
  });
  try {
    const health = await fetch(`http://127.0.0.1:${PORT + 2}/api/health`).then((r) => r.json());
    check('storage switches to R2 when configured', health?.storage?.mode === 'r2', JSON.stringify(health?.storage));
    check('R2 is reported as private', health?.storage?.private === true);
    check('unreachable R2 is reported, not hidden', health?.storage?.connected === false);
    check('R2 failure keeps permanent intent', health?.storage?.persistence === 'permanent');
    check(
      'malformed R2_ACCESS_KEY_ID is diagnosed before any network call',
      health?.storage?.errorCode === 'invalid_access_key_id' && /must be 32 characters/.test(health?.storage?.error || ''),
      JSON.stringify(health?.storage),
    );
    check(
      'R2 health never echoes credential values',
      !JSON.stringify(health).includes('a'.repeat(64)) && !JSON.stringify(health).includes('b'.repeat(64)),
    );
  } finally {
    await stopServer(r2.child);
  }

  /* ---------------------------------------------------------------- */
  console.log('\nGeneration row mapping');
  /* ---------------------------------------------------------------- */
  const columns = generationColumns({ id: 'gen-123', sourceFileId: 'file-456', userId: 'user-1', prompt: 'hi' });
  check('generation insert persists the caller id', columns.id === 'gen-123', JSON.stringify(columns));
  check('generation insert persists the source image file id', columns.source_file_id === 'file-456', JSON.stringify(columns));
  const mapped = toGeneration({ id: 'gen-123', user_id: 'user-1', source_file_id: 'file-456', status: 'queued' });
  check('generation row exposes sourceFileId', mapped?.sourceFileId === 'file-456', JSON.stringify(mapped));

  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(brokenDir, { recursive: true, force: true });
  await fs.rm(r2Dir, { recursive: true, force: true });

  console.log(`\nStorage/database checks: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.log(`  ! ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('[verify-storage] crashed:', error);
  process.exit(1);
});
