/**
 * Multi-provider contract check.
 *
 * Proves — without spending a credit or calling a provider — that each studio
 * card is routed to the official API of the exact version printed on it, that
 * the request shape matches that provider's documented contract, that a card
 * whose version or duration the provider does not serve is refused instead of
 * being silently swapped, and that no credential is ever serialised.
 *
 * `fetch` is stubbed on purpose: the assertions describe the provider contract,
 * not a mock of our own code. Real renders still need real keys and are
 * reported separately.
 *
 * Run with: npm test
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MODELS, durationsFor, supportsDuration } from '../server/models.js';
import {
  MODEL_ROUTES,
  PROVIDERS,
  ProviderModelUnavailableError,
  ProviderNotConnectedError,
  fetchJobStatus,
  resolveRoute,
  submitVideoJob,
  videoProviderStatus,
} from '../server/services/videoProviders.js';
import { GOOGLE_VEO_MODEL_ID, normalizeVeoOperation } from '../server/services/providers/google.js';
import { KLING_MODEL_ID } from '../server/services/providers/kling.js';
import { LUMA_MODEL_ID } from '../server/services/providers/luma.js';
import { SEEDANCE_MODEL_ID } from '../server/services/providers/seedance.js';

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

/* ---------------- fetch stub ---------------- */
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

function queue(status, body) {
  nextResponse = { status, body };
}

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

const ENV_KEYS = [
  'GOOGLE_SERVICE_ACCOUNT_JSON',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_ACCESS_TOKEN',
  'KLING_ACCESS_KEY',
  'KLING_SECRET_KEY',
  'KLING_API_BASE_URL',
  'KLING_MODE',
  'RUNWAYML_API_SECRET',
  'RUNWAY_API_KEY',
  'LUMA_API_KEY',
  'LUMA_API_BASE_URL',
  'PUBLIC_BASE_URL',
  'ARK_API_KEY',
  'ARK_API_BASE_URL',
];

const SECRETS = {
  GOOGLE_ACCESS_TOKEN: 'ya29.fake-google-token',
  GOOGLE_CLOUD_PROJECT: 'demo-project',
  KLING_ACCESS_KEY: 'ak-fake-kling',
  KLING_SECRET_KEY: 'sk-fake-kling-secret',
  RUNWAYML_API_SECRET: 'key-fake-runway',
  LUMA_API_KEY: 'luma-fake-key',
  PUBLIC_BASE_URL: 'https://studio.example.com',
  ARK_API_KEY: 'ark-fake-key',
};

function clearProviderEnv() {
  for (const name of ENV_KEYS) delete process.env[name];
}

function generation(overrides = {}) {
  return {
    id: 'gen_1',
    modelId: 'runway-gen4',
    durationSeconds: 5,
    aspectRatio: '16:9',
    prompt: 'Slow cinematic push-in as dust drifts through the light',
    imageDataUrl: PNG,
    ...overrides,
  };
}

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sav-providers-'));
process.env.DATA_DIR = dataDir;

try {
  /* ---------------- registry: exact provider + version per card ---------------- */
  clearProviderEnv();

  check(
    'the registry declares one entry per official provider',
    JSON.stringify(Object.keys(PROVIDERS)) === JSON.stringify(['google', 'kling', 'runway', 'luma', 'byteplus']),
    Object.keys(PROVIDERS).join(','),
  );

  const expected = [
    ['veo-3-fast', 'google', 'veo-3.0-fast-generate-001'],
    ['kling-2-1', 'kling', 'kling-v2-1'],
    ['runway-gen4', 'runway', 'gen4_turbo'],
    ['luma-ray-2', 'luma', 'ray-2'],
    ['seedance-1', 'byteplus', 'seedance-1-0-pro-250528'],
  ];
  for (const [modelId, providerId, providerModel] of expected) {
    const route = resolveRoute(modelId);
    check(
      `${modelId} routes to ${providerId} at ${providerModel}`,
      route?.providerId === providerId && route?.providerModel === providerModel,
      `${route?.providerId}/${route?.providerModel}`,
    );
  }

  check(
    'the provider model ids match the adapter constants',
    GOOGLE_VEO_MODEL_ID === 'veo-3.0-fast-generate-001' &&
      KLING_MODEL_ID === 'kling-v2-1' &&
      LUMA_MODEL_ID === 'ray-2' &&
      SEEDANCE_MODEL_ID === 'seedance-1-0-pro-250528',
  );

  const veo = resolveRoute('veo-3-fast');
  check('Veo 3 Fast is enabled on the approved 8 second option', veo.enabled === true);
  check(
    'Veo 3 Fast never resolves to a newer 3.1 version',
    MODEL_ROUTES['veo-3-fast'].providerModel !== 'veo-3.1-fast-generate-001' &&
      MODEL_ROUTES['veo-3-fast'].providerModel !== 'veo-3.1-generate-preview',
  );
  check(
    'the Veo note names the durations Google actually serves',
    /4, 6 or 8 seconds/.test(veo.note || ''),
    veo.note,
  );

  check(
    'Luma Ray 2 offers exactly the 5 and 9 second lengths it serves',
    JSON.stringify(resolveRoute('luma-ray-2').durations) === JSON.stringify([5, 9]),
    JSON.stringify(resolveRoute('luma-ray-2').durations),
  );
  check(
    'Kling, Runway and Seedance offer both 5s and 10s',
    ['kling-2-1', 'runway-gen4', 'seedance-1'].every(
      (id) => JSON.stringify(resolveRoute(id).durations) === JSON.stringify([5, 10]),
    ),
  );

  /*
   * Approved per-card durations: Veo 3 Fast 8 s, Luma Ray 2 5 s or 9 s, and
   * Kling, Runway and Seedance 5 s or 10 s. Each card carries its own list so
   * the studio can only order a length its provider really renders.
   */
  const expectedDurations = {
    'veo-3-fast': [8],
    'kling-2-1': [5, 10],
    'runway-gen4': [5, 10],
    'luma-ray-2': [5, 9],
    'seedance-1': [5, 10],
  };
  for (const [modelId, expected] of Object.entries(expectedDurations)) {
    const model = MODELS.find((entry) => entry.id === modelId);
    const route = resolveRoute(modelId);
    check(
      `${modelId} offers exactly ${expected.join(' and ')} seconds`,
      JSON.stringify(durationsFor(model)) === JSON.stringify(expected) &&
        JSON.stringify(route.durations) === JSON.stringify(expected),
      `card ${JSON.stringify(durationsFor(model))} / provider ${JSON.stringify(route.durations)}`,
    );
  }
  check(
    'Veo 3 Fast is enabled on its approved 8 second option',
    resolveRoute('veo-3-fast').enabled === true && !resolveRoute('veo-3-fast').durations.includes(4),
    JSON.stringify(resolveRoute('veo-3-fast').durations),
  );
  check(
    'a length a provider does not render is unsupported, never trimmed',
    supportsDuration(MODELS.find((model) => model.id === 'luma-ray-2'), 10) === false &&
      supportsDuration(MODELS.find((model) => model.id === 'veo-3-fast'), 5) === false,
  );

  const legacyCards = MODELS.filter((model) => model.id !== 'infinitetalk-fast');
  check(
    'the five earlier cards keep their names in the catalogue',
    JSON.stringify(legacyCards.map((model) => model.name)) ===
      JSON.stringify(['Veo 3 Fast', 'Kling 2.1', 'Runway Gen-4', 'Luma Ray 2', 'Seedance 1.0']),
    JSON.stringify(legacyCards.map((model) => model.name)),
  );
  check(
    'the displayed Naira prices are unchanged',
    JSON.stringify(legacyCards.map((model) => model.nairaPerSecond)) === JSON.stringify([420, 260, 330, 210, 150]),
    JSON.stringify(legacyCards.map((model) => model.nairaPerSecond)),
  );
  check(
    'InfiniteTalk Fast is the only selectable studio model',
    MODELS.filter((model) => model.selectable !== false).map((model) => model.id).join(',') === 'infinitetalk-fast',
    JSON.stringify(MODELS.map((model) => `${model.id}:${model.selectable}`)),
  );

  /* ---------------- honesty: nothing leaves the server unconfigured ---------------- */
  calls.length = 0;
  for (const modelId of ['veo-3-fast', 'kling-2-1', 'runway-gen4', 'luma-ray-2', 'seedance-1']) {
    let error = null;
    try {
      await submitVideoJob({ generation: generation({ modelId }), model: { name: modelId } });
    } catch (caught) {
      error = caught;
    }
    check(
      `${modelId} refuses to submit while its provider is not connected`,
      error instanceof ProviderNotConnectedError,
      error?.code,
    );
  }
  check('no provider is contacted without credentials', calls.length === 0, String(calls.length));

  /* ---------------- Google Vertex AI (Veo) ---------------- */
  Object.assign(process.env, {
    GOOGLE_ACCESS_TOKEN: SECRETS.GOOGLE_ACCESS_TOKEN,
    GOOGLE_CLOUD_PROJECT: SECRETS.GOOGLE_CLOUD_PROJECT,
  });

  queue(200, { name: 'projects/demo-project/locations/us-central1/operations/op-1' });
  calls.length = 0;
  const veoJob = await PROVIDERS.google.submit({
    credentials: PROVIDERS.google.credentials(),
    route: { providerModel: GOOGLE_VEO_MODEL_ID },
    generation: generation({ modelId: 'veo-3-fast', durationSeconds: 8 }),
    image: { dataUrl: PNG, base64: PNG.split(',')[1], mimeType: 'image/png' },
  });
  const veoCall = calls[0];
  check(
    'Google is called at the Veo predictLongRunning endpoint',
    veoCall?.url ===
      'https://us-central1-aiplatform.googleapis.com/v1/projects/demo-project/locations/us-central1/publishers/google/models/veo-3.0-fast-generate-001:predictLongRunning',
    veoCall?.url,
  );
  check('Google receives a bearer token, never the service account', veoCall?.options?.headers?.Authorization === `Bearer ${SECRETS.GOOGLE_ACCESS_TOKEN}`);
  const veoBody = JSON.parse(veoCall?.options?.body || '{}');
  check('Google body sends the frame as bytesBase64Encoded', typeof veoBody.instances?.[0]?.image?.bytesBase64Encoded === 'string' && !veoBody.instances[0].image.bytesBase64Encoded.startsWith('data:'));
  check('Google body sends the frame mime type', veoBody.instances?.[0]?.image?.mimeType === 'image/png', veoBody.instances?.[0]?.image?.mimeType);
  check('Google body sends the prompt', /cinematic push-in/.test(veoBody.instances?.[0]?.prompt || ''));
  check('Google body sends the 8 second duration', veoBody.parameters?.durationSeconds === 8, String(veoBody.parameters?.durationSeconds));
  check('Google body uses 1080p for an 8 second clip', veoBody.parameters?.resolution === '1080p', veoBody.parameters?.resolution);
  check('Google body sends the aspect ratio', veoBody.parameters?.aspectRatio === '16:9', veoBody.parameters?.aspectRatio);
  check('the operation name becomes the task id', veoJob.providerTaskId === 'projects/demo-project/locations/us-central1/operations/op-1');

  const filtered = normalizeVeoOperation({
    done: true,
    response: { raiMediaFilteredCount: 1, raiMediaFilteredReasons: ['safety policy'] },
  });
  check('a filtered Google render is a failure with the reason', filtered.status === 'failed' && /safety policy/.test(filtered.failure || ''), filtered.failure);

  const emptyDone = normalizeVeoOperation({ done: true, response: { videos: [] } });
  check('a finished Google operation without a file is never a fake clip', emptyDone.status === 'failed' && emptyDone.videoUrl === null);

  queue(200, {
    done: true,
    response: { videos: [{ bytesBase64Encoded: Buffer.from('fake-mp4-bytes').toString('base64') }] },
  });
  const veoDone = await fetchJobStatus({
    providerId: 'google',
    modelId: 'veo-3-fast',
    providerTaskId: 'projects/demo-project/locations/us-central1/operations/op-1',
  });
  check('a finished Google clip becomes a real /media URL', veoDone.status === 'completed' && /^\/media\//.test(veoDone.videoUrl || ''), veoDone.videoUrl);
  const veoFile = veoDone.videoUrl ? path.join(dataDir, veoDone.videoUrl.replace('/media/', 'media/')) : '';
  check('the Google clip is written to disk', veoFile ? await fs.stat(veoFile).then(() => true).catch(() => false) : false);

  /* ---------------- Kling ---------------- */
  delete process.env.GOOGLE_ACCESS_TOKEN;
  delete process.env.GOOGLE_CLOUD_PROJECT;
  Object.assign(process.env, {
    KLING_ACCESS_KEY: SECRETS.KLING_ACCESS_KEY,
    KLING_SECRET_KEY: SECRETS.KLING_SECRET_KEY,
  });

  queue(200, { code: 0, data: { task_id: 'kling-task-1', task_status: 'submitted' } });
  calls.length = 0;
  const klingJob = await submitVideoJob({
    generation: generation({ modelId: 'kling-2-1', durationSeconds: 10 }),
    model: { name: 'Kling 2.1' },
  });
  const klingCall = calls[0];
  check('Kling is called at /v1/videos/image2video', klingCall?.url === 'https://api-singapore.klingai.com/v1/videos/image2video', klingCall?.url);
  const klingAuth = klingCall?.options?.headers?.Authorization || '';
  check('Kling receives a signed JWT bearer token', klingAuth.startsWith('Bearer ') && klingAuth.replace('Bearer ', '').split('.').length === 3, klingAuth.slice(0, 16));
  check('the Kling JWT never carries the raw secret', !klingAuth.includes(SECRETS.KLING_SECRET_KEY));
  const klingBody = JSON.parse(klingCall?.options?.body || '{}');
  check('Kling body sends model_name kling-v2-1', klingBody.model_name === 'kling-v2-1', klingBody.model_name);
  check('Kling body sends the frame as raw base64', typeof klingBody.image === 'string' && !klingBody.image.startsWith('data:'));
  check('Kling body sends the duration as a string', klingBody.duration === '10', String(klingBody.duration));
  check('Kling body sends the prompt', /cinematic push-in/.test(klingBody.prompt || ''));
  check('the Kling task id is kept', klingJob.providerTaskId === 'kling-task-1' && klingJob.providerId === 'kling', klingJob.providerId);

  queue(200, {
    code: 0,
    data: { task_status: 'succeed', task_result: { videos: [{ url: 'https://cdn.kling.example/clip.mp4' }] } },
  });
  const klingDone = await fetchJobStatus({ providerId: 'kling', modelId: 'kling-2-1', providerTaskId: 'kling-task-1' });
  check('a succeeded Kling task exposes the clip', klingDone.status === 'completed' && klingDone.videoUrl === 'https://cdn.kling.example/clip.mp4', `${klingDone.status} ${klingDone.videoUrl}`);

  /* ---------------- Luma ---------------- */
  Object.assign(process.env, {
    LUMA_API_KEY: SECRETS.LUMA_API_KEY,
    PUBLIC_BASE_URL: SECRETS.PUBLIC_BASE_URL,
  });

  queue(200, { id: 'luma-gen-1', state: 'queued' });
  calls.length = 0;
  const lumaJob = await submitVideoJob({
    generation: generation({ modelId: 'luma-ray-2', durationSeconds: 5 }),
    model: { name: 'Luma Ray 2' },
  });
  const lumaCall = calls[0];
  check('Luma is called at /generations', lumaCall?.url === 'https://api.lumalabs.ai/dream-machine/v1/generations', lumaCall?.url);
  check('Luma receives the API key as a bearer token', lumaCall?.options?.headers?.Authorization === `Bearer ${SECRETS.LUMA_API_KEY}`);
  const lumaBody = JSON.parse(lumaCall?.options?.body || '{}');
  check('Luma body sends model ray-2', lumaBody.model === 'ray-2', lumaBody.model);
  check(
    'Luma gets the frame as a public https URL, not base64',
    /^https:\/\/studio\.example\.com\/media\//.test(lumaBody.keyframes?.frame0?.url || ''),
    lumaBody.keyframes?.frame0?.url,
  );
  check('Luma body sends the duration as "5s"', lumaBody.duration === '5s', lumaBody.duration);
  check('Luma body sends the aspect ratio', lumaBody.aspect_ratio === '16:9', lumaBody.aspect_ratio);
  check('the Luma generation id is kept', lumaJob.providerTaskId === 'luma-gen-1');

  calls.length = 0;
  let lumaDurationError = null;
  try {
    await submitVideoJob({
      generation: generation({ modelId: 'luma-ray-2', durationSeconds: 10 }),
      model: { name: 'Luma Ray 2' },
    });
  } catch (error) {
    lumaDurationError = error;
  }
  check(
    'the 10 second Luma option is refused instead of trimmed to 9',
    lumaDurationError instanceof ProviderModelUnavailableError &&
      lumaDurationError.code === 'provider_duration_unsupported',
    lumaDurationError?.code,
  );
  check('a refused duration costs no network call', calls.length === 0, String(calls.length));

  delete process.env.PUBLIC_BASE_URL;
  let lumaHostingError = null;
  try {
    await submitVideoJob({
      generation: generation({ modelId: 'luma-ray-2', durationSeconds: 5 }),
      model: { name: 'Luma Ray 2' },
    });
  } catch (error) {
    lumaHostingError = error;
  }
  check(
    'Luma refuses to submit until PUBLIC_BASE_URL can host the frame',
    lumaHostingError instanceof ProviderNotConnectedError && lumaHostingError.code === 'media_hosting_unavailable',
    lumaHostingError?.code,
  );
  process.env.PUBLIC_BASE_URL = SECRETS.PUBLIC_BASE_URL;

  queue(200, { id: 'luma-gen-1', state: 'completed', assets: { video: 'https://cdn.luma.example/clip.mp4' } });
  const lumaDone = await fetchJobStatus({ providerId: 'luma', modelId: 'luma-ray-2', providerTaskId: 'luma-gen-1' });
  check('a completed Luma generation exposes the clip', lumaDone.status === 'completed' && lumaDone.videoUrl === 'https://cdn.luma.example/clip.mp4', `${lumaDone.status} ${lumaDone.videoUrl}`);

  /* ---------------- BytePlus ModelArk (Seedance) ---------------- */
  Object.assign(process.env, {
    ARK_API_KEY: SECRETS.ARK_API_KEY,
    /* Every provider is connected from here on, so the status section below
       describes a fully configured studio. */
    RUNWAYML_API_SECRET: SECRETS.RUNWAYML_API_SECRET,
  });

  queue(200, { id: 'cgt-1' });
  calls.length = 0;
  const seedanceJob = await submitVideoJob({
    generation: generation({ modelId: 'seedance-1', durationSeconds: 5 }),
    model: { name: 'Seedance 1.0' },
  });
  const seedanceCall = calls[0];
  check('BytePlus is called at /contents/generations/tasks', seedanceCall?.url === 'https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks', seedanceCall?.url);
  check('BytePlus receives the ARK key as a bearer token', seedanceCall?.options?.headers?.Authorization === `Bearer ${SECRETS.ARK_API_KEY}`);
  const seedanceBody = JSON.parse(seedanceCall?.options?.body || '{}');
  check('BytePlus body sends seedance-1-0-pro-250528', seedanceBody.model === 'seedance-1-0-pro-250528', seedanceBody.model);
  check(
    'BytePlus body sends the frame as a data URL',
    /^data:image\/png;base64,/.test(seedanceBody.content?.[1]?.image_url?.url || ''),
  );
  check(
    'BytePlus body carries duration and ratio in the command text',
    /--duration 5/.test(seedanceBody.content?.[0]?.text || '') && /--ratio 16:9/.test(seedanceBody.content?.[0]?.text || ''),
    seedanceBody.content?.[0]?.text,
  );
  check('the BytePlus task id is kept', seedanceJob.providerTaskId === 'cgt-1' && seedanceJob.providerId === 'byteplus', seedanceJob.providerId);

  queue(200, { id: 'cgt-1', status: 'succeeded', content: { video_url: 'https://cdn.byteplus.example/clip.mp4' } });
  const seedanceDone = await fetchJobStatus({ providerId: 'byteplus', modelId: 'seedance-1', providerTaskId: 'cgt-1' });
  check('a succeeded BytePlus task exposes the clip', seedanceDone.status === 'completed' && seedanceDone.videoUrl === 'https://cdn.byteplus.example/clip.mp4', `${seedanceDone.status} ${seedanceDone.videoUrl}`);

  /* ---------------- redaction ---------------- */
  const status = videoProviderStatus();
  const serialised = JSON.stringify(status);
  check(
    'the status payload never contains a credential',
    Object.values(SECRETS).every((value) => !serialised.includes(value)),
    Object.keys(status.providers || {}).join(','),
  );
  check('status reports which providers are connected', status.connected === true && status.providers.byteplus.configured === true);
  check('status names the env var that supplied each key', status.providers.luma.keySource === 'LUMA_API_KEY', status.providers.luma.keySource);
  check(
    'the only card still held back is the one whose key is missing',
    JSON.stringify(status.unavailableModels.map((entry) => entry.modelId)) === JSON.stringify(['veo-3-fast']),
    JSON.stringify(status.unavailableModels),
  );
  check(
    'no card is held back over a duration its provider cannot serve',
    status.unavailableModels.every((entry) => !/second|duration/i.test(entry.reason || '')),
    JSON.stringify(status.unavailableModels),
  );
  check(
    'status lists the cards ready to render',
    JSON.stringify(status.readyModels) === JSON.stringify(['kling-2-1', 'runway-gen4', 'luma-ray-2', 'seedance-1']),
    JSON.stringify(status.readyModels),
  );
} catch (error) {
  failures.push(`unexpected error: ${error.stack || error.message}`);
} finally {
  globalThis.fetch = realFetch;
  clearProviderEnv();
  delete process.env.DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.error('\nFailures:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log('Multi-provider contract checks passed.');
