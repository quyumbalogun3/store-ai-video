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
  check(
    'catalog exposes a model list with Naira currency',
    Array.isArray(catalog.json?.models) && catalog.json.models.length >= 3,
    JSON.stringify(catalog.json?.models?.length),
  );
  check('catalog currency is NGN', catalog.json?.currency === 'NGN', catalog.json?.currency);
  check(
    'AI video integration reports NOT connected',
    catalog.json?.integrations?.video?.connected === false,
    JSON.stringify(catalog.json?.integrations?.video),
  );
  check(
    'payment integration reports NOT connected',
    catalog.json?.integrations?.payments?.connected === false,
    JSON.stringify(catalog.json?.integrations?.payments),
  );

  /* ---------------- multi-provider preparation ---------------- */
  const video = catalog.json?.integrations?.video || {};
  check(
    'video integration reports one entry per official provider',
    video.provider === 'multi-provider' &&
      ['google', 'kling', 'runway', 'luma', 'byteplus'].every((id) => Boolean(video.providers?.[id])),
    `${video.provider}/${Object.keys(video.providers || {}).join(',')}`,
  );
  check(
    'catalog tells the operator the exact env vars needed',
    [
      'GOOGLE_SERVICE_ACCOUNT_JSON',
      'GOOGLE_CLOUD_PROJECT',
      'KLING_ACCESS_KEY',
      'KLING_SECRET_KEY',
      'RUNWAYML_API_SECRET',
      'LUMA_API_KEY',
      'ARK_API_KEY',
    ].every((name) => (video.requiredEnv || []).includes(name)),
    JSON.stringify(video.requiredEnv),
  );
  check(
    'all five cards are enabled once their durations are approved',
    JSON.stringify((video.models || []).filter((model) => model.enabled).map((model) => model.modelId)) ===
      JSON.stringify(['veo-3-fast', 'kling-2-1', 'runway-gen4', 'luma-ray-2', 'seedance-1']),
    JSON.stringify((video.models || []).map((model) => `${model.modelId}:${model.enabled}`)),
  );
  check(
    'no card claims to be ready while no provider key is present',
    video.readyModels.length === 0 && (video.models || []).every((model) => model.ready === false),
    JSON.stringify(video.readyModels),
  );
  check(
    'no card is held back for a duration its provider cannot serve',
    (video.unavailableModels || []).every((entry) => !/second|duration/i.test(entry.reason || '')),
    JSON.stringify(video.unavailableModels),
  );
  check(
    'each card carries its approved durations',
    JSON.stringify((catalog.json?.models || []).map((model) => model.durations)) ===
      JSON.stringify([[8], [5, 10], [5, 10], [5, 9], [5, 10]]),
    JSON.stringify((catalog.json?.models || []).map((model) => model.durations)),
  );
  check(
    'all five model cards survive with their names intact',
    JSON.stringify(catalog.json?.models?.map((model) => model.name)) ===
      JSON.stringify(['Veo 3 Fast', 'Kling 2.1', 'Runway Gen-4', 'Luma Ray 2', 'Seedance 1.0']),
    JSON.stringify(catalog.json?.models?.map((model) => model.name)),
  );
  check(
    'displayed prices are unchanged',
    JSON.stringify(catalog.json?.models?.map((model) => model.nairaPerSecond)) ===
      JSON.stringify([420, 260, 330, 210, 150]),
    JSON.stringify(catalog.json?.models?.map((model) => model.nairaPerSecond)),
  );
  check(
    'every card names the provider that will render it',
    (catalog.json?.models || []).every(
      (model) =>
        typeof model.providerAvailable === 'boolean' &&
        typeof model.providerId === 'string' &&
        typeof model.providerName === 'string',
    ),
    JSON.stringify((catalog.json?.models || []).map((model) => `${model.providerId}:${model.providerAvailable}`)),
  );
  check(
    'the catalogue never leaks a provider secret',
    !JSON.stringify(catalog.json).includes('sk-') &&
      !JSON.stringify(catalog.json).includes('Bearer ') &&
      !('apiKey' in video) &&
      !('secret' in video) &&
      !('token' in video),
    Object.keys(video).join(','),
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

  /* ---------------- generation: honest not-connected behaviour ---------------- */
  const modelId = catalog.json?.models?.find((model) => model.id === 'kling-2-1')?.id;
  const create = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'Slow cinematic push in on the subject while dust drifts through light',
      modelId,
      durationSeconds: catalog.json?.durations?.[0],
      aspectRatio: '16:9',
      imageName: 'portrait.png',
      imageDataUrl: PNG,
    },
  });
  check('POST /api/generations accepts a valid job', create.status === 202, String(create.status));
  check(
    'job is NOT marked ready/rendered without a provider',
    create.json?.generation?.status === 'awaiting_provider',
    create.json?.generation?.status,
  );
  check('no fabricated video URL is returned', create.json?.generation?.videoUrl === null);
  check(
    'job response repeats the not-connected integration state',
    create.json?.integration?.connected === false,
  );

  const list = await call('/api/generations', { cookie });
  check('job appears in the user history', list.json?.generations?.length === 1);
  const jobId = list.json?.generations?.[0]?.id;

  const download = await call(`/api/generations/${jobId}/download`, { cookie });
  check(
    'download refuses to serve a video that was never rendered',
    download.status === 409 && download.json?.error === 'no_video_file',
    `${download.status} ${download.json?.error}`,
  );

  const invalid = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { prompt: 'short', modelId, durationSeconds: 5, imageDataUrl: PNG },
  });
  check('too-short prompt is rejected', invalid.status === 400, String(invalid.status));

  /* ---------------- creation contract: durations + required fields ---------------- */
  check(
    'catalogue offers the union of every card duration',
    JSON.stringify(catalog.json?.durations) === JSON.stringify([5, 8, 9, 10]),
    JSON.stringify(catalog.json?.durations),
  );

  for (const seconds of [5, 10]) {
    const job = await call('/api/generations', {
      method: 'POST',
      cookie,
      body: {
        prompt: `A ${seconds} second clip of the subject turning slowly toward camera`,
        modelId,
        durationSeconds: seconds,
        aspectRatio: '9:16',
        imageDataUrl: PNG,
        imageName: 'portrait.webp',
      },
    });
    check(
      `${seconds}-second jobs are accepted`,
      job.status === 202 && job.json?.generation?.durationSeconds === seconds,
      `${job.status} ${job.json?.generation?.durationSeconds}`,
    );
    check(
      `${seconds}-second job is still not rendered without a provider`,
      job.json?.generation?.status === 'awaiting_provider',
      job.json?.generation?.status,
    );
  }

  const badDuration = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'A clip of the subject turning slowly toward camera',
      modelId,
      durationSeconds: 7,
      imageDataUrl: PNG,
    },
  });
  check(
    'unsupported duration is rejected',
    badDuration.status === 400 && badDuration.json?.error === 'invalid_duration',
    `${badDuration.status} ${badDuration.json?.error}`,
  );

  /*
   * Durations follow the card: Veo 3 Fast is 8 s only, Luma Ray 2 is 5 s or
   * 9 s. A length a card does not render is refused with that card's real
   * options and is never quietly shortened to fit.
   */
  const veoModel = catalog.json?.models?.find((model) => model.id === 'veo-3-fast');
  const lumaModel = catalog.json?.models?.find((model) => model.id === 'luma-ray-2');
  check(
    'Veo 3 Fast advertises only its approved 8 second option',
    JSON.stringify(veoModel?.durations) === JSON.stringify([8]),
    JSON.stringify(veoModel?.durations),
  );
  check(
    'Luma Ray 2 advertises 5 and 9 seconds',
    JSON.stringify(lumaModel?.durations) === JSON.stringify([5, 9]),
    JSON.stringify(lumaModel?.durations),
  );

  const veoFive = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'A clip of the subject turning slowly toward camera',
      modelId: 'veo-3-fast',
      durationSeconds: 5,
      imageDataUrl: PNG,
    },
  });
  check(
    'Veo 3 Fast refuses 5 seconds instead of shortening the order',
    veoFive.status === 400 &&
      veoFive.json?.error === 'invalid_duration' &&
      /8 seconds/.test(veoFive.json?.message || ''),
    `${veoFive.status} ${veoFive.json?.message}`,
  );

  const lumaTen = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'A clip of the subject turning slowly toward camera',
      modelId: 'luma-ray-2',
      durationSeconds: 10,
      imageDataUrl: PNG,
    },
  });
  check(
    'Luma Ray 2 refuses 10 seconds instead of trimming it to 9',
    lumaTen.status === 400 && lumaTen.json?.error === 'invalid_duration',
    `${lumaTen.status} ${lumaTen.json?.message}`,
  );

  const veoEight = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'A clip of the subject turning slowly toward camera',
      modelId: 'veo-3-fast',
      durationSeconds: 8,
      imageDataUrl: PNG,
    },
  });
  check(
    'Veo 3 Fast accepts its approved 8 second option',
    veoEight.status === 202 && veoEight.json?.generation?.durationSeconds === 8,
    `${veoEight.status} ${veoEight.json?.generation?.durationSeconds}`,
  );

  const lumaNine = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'A clip of the subject turning slowly toward camera',
      modelId: 'luma-ray-2',
      durationSeconds: 9,
      imageDataUrl: PNG,
    },
  });
  check(
    'Luma Ray 2 accepts its 9 second option',
    lumaNine.status === 202 && lumaNine.json?.generation?.durationSeconds === 9,
    `${lumaNine.status} ${lumaNine.json?.generation?.durationSeconds}`,
  );

  const noImage = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'A clip of the subject turning slowly toward camera',
      modelId,
      durationSeconds: 5,
      imageDataUrl: '',
    },
  });
  check(
    'missing image is rejected',
    noImage.status === 400 && noImage.json?.error === 'invalid_image',
    `${noImage.status} ${noImage.json?.error}`,
  );

  const noPrompt = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: { prompt: '   ', modelId, durationSeconds: 5, imageDataUrl: PNG },
  });
  check(
    'missing prompt is rejected',
    noPrompt.status === 400 && noPrompt.json?.error === 'prompt_too_short',
    `${noPrompt.status} ${noPrompt.json?.error}`,
  );

  const webp = await call('/api/generations', {
    method: 'POST',
    cookie,
    body: {
      prompt: 'The product rotates as light sweeps across its glossy surface',
      modelId,
      durationSeconds: 10,
      imageDataUrl: WEBP,
      imageName: 'product.webp',
    },
  });
  check('WebP uploads are accepted', webp.status === 202, `${webp.status} ${webp.json?.error}`);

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
