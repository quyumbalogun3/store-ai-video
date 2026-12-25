/**
 * End-to-end API check for Store AI Video.
 *
 * Verifies the parts that are real today (accounts, sessions, job history,
 * Naira wallet ledger) and — importantly — that the unconnected AI and payment
 * integrations report honestly instead of faking a render or a payment.
 *
 * Run with: npm test
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const WEBP =
  'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-api-check-'));
const failures = [];
let passed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const server = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(PORT),
    DATA_DIR: dataDir,
    NODE_ENV: 'production',
    /* Pin the integration off so the honesty checks below are deterministic. */
    RUNWAYML_API_SECRET: '',
    RUNWAY_API_KEY: '',
    GOOGLE_SERVICE_ACCOUNT_JSON: '',
    GOOGLE_CLOUD_PROJECT: '',
    GOOGLE_ACCESS_TOKEN: '',
    KLING_ACCESS_KEY: '',
    KLING_SECRET_KEY: '',
    LUMA_API_KEY: '',
    PUBLIC_BASE_URL: '',
    ARK_API_KEY: '',
    AI_VIDEO_PROVIDER: '',
    AI_VIDEO_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLog = '';
server.stdout.on('data', (chunk) => {
  serverLog += chunk.toString();
});
server.stderr.on('data', (chunk) => {
  serverLog += chunk.toString();
});

async function waitForServer(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return true;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function call(pathname, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json, setCookie: response.headers.get('set-cookie') };
}

try {
  const ready = await waitForServer();
  check('server starts and answers /api/health', ready, serverLog.slice(-400));
  if (!ready) throw new Error('server did not start');

  /* ---------------- catalog / integration honesty ---------------- */
  const catalog = await call('/api/catalog');
  check('GET /api/catalog returns 200', catalog.status === 200, String(catalog.status));
  check('catalog currency is NGN', catalog.json?.currency === 'NGN', catalog.json?.currency);

  const generator = catalog.json?.generator || {};
  check(
    'main generator offers InfiniteTalk Fast only',
    generator.modelId === 'wavespeed-ai/infinitetalk-fast' &&
      generator.modelName === 'InfiniteTalk Fast' &&
      generator.providerName === 'WaveSpeed AI',
    JSON.stringify({ id: generator.modelId, name: generator.modelName, provider: generator.providerName }),
  );
  check(
    'generator advertises a 10-minute (600 second) maximum',
    generator.maxDurationSeconds === 600,
    String(generator.maxDurationSeconds),
  );
  check('WaveSpeed AI integration reports NOT connected', generator.connected === false, JSON.stringify(generator.connected));
  check(
    'catalog tells the operator the exact env var needed for video',
    (generator.missingEnv || []).includes('WAVESPEED_API_KEY'),
    JSON.stringify(generator.missingEnv),
  );

  const tts = catalog.json?.tts || {};
  check('catalog exposes the text-to-speech provider', tts.providerName === 'ElevenLabs', String(tts.providerName));
  check('text-to-speech integration reports NOT connected', tts.connected === false, JSON.stringify(tts.connected));
  check(
    'catalog tells the operator the exact env var needed for speech',
    (tts.missingEnv || []).includes('ELEVENLABS_API_KEY'),
    JSON.stringify(tts.missingEnv),
  );
  check(
    'catalog offers voices, languages and speaking styles',
    (tts.voices || []).length >= 3 && (tts.languages || []).length >= 2 && (tts.styles || []).length >= 2,
    `${tts.voices?.length}/${tts.languages?.length}/${tts.styles?.length}`,
  );
  check(
    'script limits are published',
    tts.minCharacters === 10 && tts.maxCharacters === 60000,
    `${tts.minCharacters}/${tts.maxCharacters}`,
  );
  check(
    'payments integration reports NOT connected',
    catalog.json?.integrations?.payments?.connected === false,
    JSON.stringify(catalog.json?.integrations?.payments),
  );

  /* The five earlier cards remain in the data model with names, prices and
     durations intact (Ads/Drama untouched) — the main studio just no longer offers them. */
  check(
    'the five earlier cards survive with names, prices and durations intact',
    JSON.stringify(
      (catalog.json?.models || [])
        .filter((model) => model.id !== 'infinitetalk-fast')
        .map((model) => [model.name, model.nairaPerSecond, model.durations]),
    ) ===
      JSON.stringify([
        ['Veo 3 Fast', 420, [8]],
        ['Kling 2.1', 260, [5, 10]],
        ['Runway Gen-4', 330, [5, 10]],
        ['Luma Ray 2', 210, [5, 9]],
        ['Seedance 1.0', 150, [5, 10]],
      ]),
    JSON.stringify((catalog.json?.models || []).map((model) => `${model.id}:${model.nairaPerSecond}`)),
  );
  check(
    'InfiniteTalk Fast is the only studio-selectable model in the catalogue',
    (catalog.json?.models || []).filter((model) => model.selectable !== false).map((model) => model.id).join(',') ===
      'infinitetalk-fast',
    JSON.stringify((catalog.json?.models || []).map((model) => `${model.id}:${model.selectable}`)),
  );
  check(
    'catalogue never leaks a provider secret',
    !JSON.stringify(catalog.json).includes('sk-') &&
      !JSON.stringify(catalog.json).includes('Bearer ') &&
      !('apiKey' in generator) && !('secret' in generator) && !('token' in generator) &&
      !('apiKey' in tts) && !('secret' in tts) && !('token' in tts),
    Object.keys(generator).join(','),
  );

  /* ---------------- accounts & sessions ---------------- */
  const email = `check.${Date.now()}@example.com`;
  const password = 'StudioPass123';

  const unauth = await call('/api/generations');
  check('protected route rejects anonymous requests', unauth.status === 401, String(unauth.status));

  const register = await call('/api/auth/register', {
    method: 'POST',
    body: { name: 'Ada Obi', email, password },
  });
  check('POST /api/auth/register creates the account', register.status === 201, String(register.status));
  check('register returns the public user', register.json?.user?.email === email);
  check(
    'register never returns a password hash',
    !('passwordHash' in (register.json?.user || {})),
    Object.keys(register.json?.user || {}).join(','),
  );
  const cookie = (register.setCookie || '').split(';')[0];
  check('register sets an httpOnly session cookie', Boolean(cookie) && /HttpOnly/i.test(register.setCookie || ''));

  const me = await call('/api/auth/me', { cookie });
  check('session cookie authenticates /api/auth/me', me.json?.user?.email === email);

  const duplicate = await call('/api/auth/register', {
    method: 'POST',
    body: { name: 'Ada Obi', email, password },
  });
  check('duplicate email is rejected', duplicate.status === 409, String(duplicate.status));

  const badLogin = await call('/api/auth/login', {
    method: 'POST',
    body: { email, password: 'wrong-password' },
  });
  check('wrong password is rejected', badLogin.status === 401, String(badLogin.status));

  const goodLogin = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  check('correct password signs in', goodLogin.status === 200, String(goodLogin.status));

  /* ---------------- estimate + automatic voice ---------------- */
  const scriptText =
    'Hello and welcome to Store AI Video. This presenter was created from a single photo and a typed script.';

  const estimate = await call('/api/generations/estimate', { method: 'POST', body: { script: scriptText } });
  check(
    'POST /api/generations/estimate returns a price estimate',
    estimate.status === 200 && estimate.json?.currency === 'NGN',
    String(estimate.status),
  );
  check(
    'estimate reports speech length and the 600 s limit',
    estimate.json?.estimatedSeconds > 0 &&
      estimate.json?.maxDurationSeconds === 600 &&
      estimate.json?.withinDurationLimit === true,
    JSON.stringify(estimate.json),
  );
  check(
    'estimate splits voice and video costs in kobo',
    estimate.json?.audioCostKobo > 0 &&
      estimate.json?.videoCostKobo > 0 &&
      estimate.json?.totalCostKobo === estimate.json.audioCostKobo + estimate.json.videoCostKobo,
    JSON.stringify(estimate.json),
  );

  const longScript = 'The presenter keeps talking about the product. '.repeat(1200);
  const overEstimate = await call('/api/generations/estimate', { method: 'POST', body: { script: longScript } });
  check(
    'estimate flags a script over the 10-minute limit',
    overEstimate.status === 200 &&
      overEstimate.json?.withinDurationLimit === false &&
      (overEstimate.json?.estimatedSeconds || 0) > 600,
    JSON.stringify(overEstimate.json?.estimatedSeconds),
  );
  check(
    'over-limit estimate is never silently shortened to 600 s of speech',
    (overEstimate.json?.estimatedSeconds || 0) > 600,
    String(overEstimate.json?.estimatedSeconds),
  );

  const voiceAnon = await call('/api/generations/voice', {
    method: 'POST',
    body: { script: scriptText, voice: tts.voices?.[0]?.id || 'voice' },
  });
  check('voice generation requires authentication', voiceAnon.status === 401, String(voiceAnon.status));

  const voice = await call('/api/generations/voice', {
    method: 'POST',
    cookie,
    body: {
      script: scriptText,
      voice: tts.voices?.[0]?.id || 'voice',
      language: 'auto',
      style: tts.styles?.[0]?.id || 'natural',
    },
  });
  check(
    'voice generation reports the TTS provider is not connected',
    voice.status === 503 && voice.json?.error === 'provider_not_connected',
    `${voice.status} ${voice.json?.error}`,
  );
  check('no fake audio is returned without a provider', !voice.json?.audio);
  check(
    'voice not-connected response names the missing env var',
    (voice.json?.missingEnv || []).includes('ELEVENLABS_API_KEY'),
    JSON.stringify(voice.json?.missingEnv),
  );

  const shortVoice = await call('/api/generations/voice', {
    method: 'POST',
    cookie,
    body: { script: 'hi', voice: tts.voices?.[0]?.id || 'voice' },
  });
  check(
    'too-short script is rejected before speech generation',
    shortVoice.status === 400 && shortVoice.json?.error === 'script_too_short',
    `${shortVoice.status} ${shortVoice.json?.error}`,
  );

  const badVoice = await call('/api/generations/voice', {
    method: 'POST',
    cookie,
    body: { script: scriptText, voice: 'not-a-real-voice' },
  });
  check(
    'an unknown voice is rejected',
    badVoice.status === 400 && badVoice.json?.error === 'invalid_voice',
    `${badVoice.status} ${badVoice.json?.error}`,
  );

  /* ---------------- generation: honest not-connected behaviour ---------------- */
  const upload = await call('/api/files', {
    method: 'POST',
    cookie,
    body: { kind: 'source_image', dataUrl: PNG, filename: 'portrait.png' },
  });
  check(
    'source image uploads for the studio',
    upload.status === 201 && Boolean(upload.json?.file?.id),
    `${upload.status} ${JSON.stringify(upload.json)}`,
  );
  const imageFileId = upload.json?.file?.id;

  const otherModel = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { modelId: 'veo-3-fast', script: scriptText, voice: 'voice', imageFileId, audioFileId: 'any' },
  });
  check(
    'any model other than InfiniteTalk Fast is refused',
    otherModel.status === 400 && otherModel.json?.error === 'invalid_model',
    `${otherModel.status} ${otherModel.json?.error}`,
  );

  const noImage = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { script: scriptText, voice: 'voice', imageFileId: '', audioFileId: 'any' },
  });
  check(
    'missing image is rejected',
    noImage.status === 400 && noImage.json?.error === 'invalid_image',
    `${noImage.status} ${noImage.json?.error}`,
  );

  const noAudio = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { script: scriptText, voice: 'voice', imageFileId },
  });
  check(
    'missing generated voice is rejected before any charge',
    noAudio.status === 400 && noAudio.json?.error === 'missing_audio',
    `${noAudio.status} ${noAudio.json?.error}`,
  );

  const shortScript = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { script: 'short', voice: 'voice', imageFileId, audioFileId: 'any' },
  });
  check(
    'too-short script is rejected',
    shortScript.status === 400 && shortScript.json?.error === 'script_too_short',
    `${shortScript.status} ${shortScript.json?.error}`,
  );

  const overLong = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { script: 'word '.repeat(15000), voice: 'voice', imageFileId, audioFileId: 'any' },
  });
  check(
    'over-long script is rejected',
    overLong.status === 400 && overLong.json?.error === 'script_too_long',
    `${overLong.status} ${overLong.json?.error}`,
  );

  const badImage = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { script: scriptText, voice: 'voice', imageFileId: 'not-a-real-file', audioFileId: 'not-a-real-file' },
  });
  check(
    'an unowned image reference is refused',
    badImage.status === 400 && badImage.json?.error === 'invalid_image',
    `${badImage.status} ${badImage.json?.error}`,
  );

  const badAudio = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { script: scriptText, voice: 'voice', imageFileId, audioFileId: imageFileId },
  });
  check(
    'a source image cannot pose as generated speech',
    badAudio.status === 400 && badAudio.json?.error === 'invalid_audio',
    `${badAudio.status} ${badAudio.json?.error}`,
  );

  const list = await call('/api/generations', { cookie });
  check(
    'no job is created while the provider is not connected',
    list.status === 200 && (list.json?.generations || []).length === 0,
    JSON.stringify(list.json?.generations?.length),
  );

  /* ---------------- wallet: Naira ledger, no fake funding ---------------- */
  const wallet = await call('/api/wallet', { cookie });
  check('GET /api/wallet returns a Naira balance', wallet.json?.balanceKobo === 0, String(wallet.json?.balanceKobo));
  check('wallet currency is NGN', wallet.json?.currency === 'NGN');

  const topUp = await call('/api/wallet/topup', { method: 'POST', cookie, body: { amountKobo: 500_000 } });
  check(
    'top-up reports the payment provider is not connected',
    topUp.status === 503 && topUp.json?.error === 'payments_not_connected',
    `${topUp.status} ${topUp.json?.error}`,
  );
  const walletAfter = await call('/api/wallet', { cookie });
  check('no balance is credited by a fake payment', walletAfter.json?.balanceKobo === 0);

  /* ---------------- logout ---------------- */
  const logout = await call('/api/auth/logout', { method: 'POST', cookie });
  check('logout succeeds', logout.status === 200);
  const afterLogout = await call('/api/generations', { cookie });
  check('session is invalid after logout', afterLogout.status === 401, String(afterLogout.status));
} catch (error) {
  failures.push(`unexpected error: ${error.message}`);
} finally {
  server.kill('SIGTERM');
  await fs.rm(dataDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.error('\nFailures:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log('All Store AI Video API checks passed.');
