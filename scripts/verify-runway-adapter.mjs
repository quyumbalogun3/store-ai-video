/**
 * Runway Dev adapter contract check.
 *
 * Verifies the exact request the server sends to Runway (URL, auth header,
 * version header, body shape), how Runway task states are normalised, and that
 * the secret never appears in anything serialised to the browser.
 *
 * `fetch` is stubbed here on purpose: no network call, no credit spent, and the
 * assertions describe the provider contract rather than a mock of our own code.
 * A real render still requires RUNWAYML_API_SECRET and is reported separately.
 *
 * Run with: npm test
 */
import {
  RUNWAY_DEFAULT_API_VERSION,
  RunwayError,
  createImageToVideoTask,
  normalizeTask,
  retrieveTask,
  runwayCredentials,
} from '../server/services/runway.js';
import {
  MODEL_ROUTES,
  ProviderModelUnavailableError,
  ProviderNotConnectedError,
  resolveRoute,
  submitVideoJob,
  videoProviderStatus,
} from '../server/services/videoProviders.js';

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
let nextResponse = { status: 200, body: { id: 'task_abc123' } };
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

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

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

const FAKE_KEY = 'key_fake_1234567890_for_tests';

try {
  /* ---------------- credentials & redaction ---------------- */
  delete process.env.RUNWAYML_API_SECRET;
  delete process.env.RUNWAY_API_KEY;
  delete process.env.RUNWAY_MODEL_MAP;

  const unconfigured = runwayCredentials();
  check('no secret in the environment reports unconfigured', unconfigured.configured === false);
  check('default base URL is the Runway Dev API', unconfigured.baseUrl === 'https://api.dev.runwayml.com/v1');
  check('default API version is pinned', unconfigured.apiVersion === RUNWAY_DEFAULT_API_VERSION);

  const statusOff = videoProviderStatus();
  check('integration reports NOT connected without a secret', statusOff.connected === false);
  check('integration names Runway Dev as the provider', statusOff.provider === 'runway' && statusOff.name === 'Runway Dev');
  check(
    'status documents the exact required env var',
    JSON.stringify(statusOff.requiredEnv) === JSON.stringify(['RUNWAYML_API_SECRET']),
    JSON.stringify(statusOff.requiredEnv),
  );
  check(
    'unconfigured note tells the user what to add and that nothing is charged',
    /RUNWAYML_API_SECRET/.test(statusOff.note) && /not charged|no charge|nothing is charged/i.test(statusOff.note),
    statusOff.note,
  );

  /* ---------------- model routing for all five cards ---------------- */
  const cardNames = Object.keys(MODEL_ROUTES);
  check(
    'all five studio cards are routed',
    JSON.stringify(cardNames) ===
      JSON.stringify(['runway-gen4', 'veo-3-fast', 'kling-2-1', 'luma-ray-2', 'seedance-1']),
    JSON.stringify(cardNames),
  );

  const gen4 = resolveRoute('runway-gen4');
  check('Runway Gen-4 maps to a real Runway Dev model', gen4.providerModel === 'gen4_turbo', gen4.providerModel);
  check('Runway Gen-4 is enabled for submission', gen4.enabled === true);
  check('Runway Gen-4 keeps the 5/10 second durations', JSON.stringify(gen4.durations) === JSON.stringify([5, 10]));

  const veo = resolveRoute('veo-3-fast');
  check('Veo 3 Fast is mapped to Veo 3.1 Fast but left disabled', veo.providerModel === 'veo3.1_fast' && veo.enabled === false);
  check('Veo 3 Fast explains the version mismatch', /3\.1/.test(veo.note || ''), veo.note);

  const kling = resolveRoute('kling-2-1');
  check('Kling 2.1 is not silently swapped for another version', kling.enabled === false && kling.providerModel === null);
  check('Kling 2.1 lists what Runway Dev actually serves', kling.available.includes('kling3.0_pro'), JSON.stringify(kling.available));

  const luma = resolveRoute('luma-ray-2');
  check('Luma Ray 2 is reported unavailable on Runway Dev', luma.enabled === false && luma.providerModel === null);
  check('Luma note states it is not in the catalogue', /not in the Runway Dev catalogue/i.test(luma.note || ''), luma.note);

  const seedance = resolveRoute('seedance-1');
  check('Seedance 1.0 is not silently swapped', seedance.enabled === false && seedance.providerModel === null);
  check('Seedance note lists the 2.x families Runway serves', seedance.available.length >= 3, JSON.stringify(seedance.available));

  check(
    'only the Runway card is enabled by default',
    JSON.stringify(videoProviderStatus().enabledModels) === JSON.stringify(['runway-gen4']),
    JSON.stringify(videoProviderStatus().enabledModels),
  );

  /* ---------------- submit: unconfigured and unmapped ---------------- */
  let threw = null;
  try {
    await submitVideoJob({ generation: generation(), model: { name: 'Runway Gen-4' } });
  } catch (error) {
    threw = error;
  }
  check(
    'submitting without a secret throws ProviderNotConnectedError',
    threw instanceof ProviderNotConnectedError,
    threw?.name,
  );
  check(
    'not-connected message names the env var and promises no charge',
    /RUNWAYML_API_SECRET/.test(threw?.message || '') && /no charge|not charged/i.test(threw?.message || ''),
    threw?.message,
  );
  check('no network call happens without a secret', calls.length === 0, String(calls.length));

  /* ---------------- submit: exact Runway request ---------------- */
  process.env.RUNWAYML_API_SECRET = FAKE_KEY;
  const statusOn = videoProviderStatus();
  check('integration reports connected once the secret is present', statusOn.connected === true);
  check('status records which env var supplied the secret', statusOn.keySource === 'RUNWAYML_API_SECRET');
  check(
    'status serialisation never contains the secret value',
    !JSON.stringify(statusOn).includes(FAKE_KEY) && !('apiKey' in statusOn),
    Object.keys(statusOn).join(','),
  );

  queue(200, { id: 'task_abc123' });
  calls.length = 0;
  const submitted = await submitVideoJob({
    generation: generation({ durationSeconds: 10, aspectRatio: '9:16' }),
    model: { name: 'Runway Gen-4' },
  });
  const submitCall = calls[0];
  check('exactly one POST is sent to /image_to_video', calls.length === 1 && submitCall.url === 'https://api.dev.runwayml.com/v1/image_to_video', submitCall?.url);
  check('POST method is used', submitCall?.options?.method === 'POST');
  check(
    'Authorization header carries the bearer secret',
    submitCall?.options?.headers?.Authorization === `Bearer ${FAKE_KEY}`,
    submitCall?.options?.headers?.Authorization ? 'header present' : 'missing',
  );
  check(
    'X-Runway-Version header is pinned',
    submitCall?.options?.headers?.['X-Runway-Version'] === RUNWAY_DEFAULT_API_VERSION,
  );
  const body = JSON.parse(submitCall?.options?.body || '{}');
  check('body sends the Runway model id', body.model === 'gen4_turbo', body.model);
  check('body sends the prompt text', /cinematic push-in/.test(body.promptText || ''), body.promptText);
  check('body sends the image as a data URI', String(body.promptImage || '').startsWith('data:image/png;base64,'), String(body.promptImage || '').slice(0, 24));
  check('body sends a Runway ratio string, not the UI label', body.ratio === '720:1280', body.ratio);
  check('body sends the duration as a number', body.duration === 10, String(body.duration));
  check('submit returns the provider task id', submitted.providerTaskId === 'task_abc123', submitted.providerTaskId);
  check('submit reports queued, not completed', submitted.status === 'queued', submitted.status);

  /* ---------------- submit: refusals that protect the user ---------------- */
  calls.length = 0;
  let lumaError = null;
  try {
    await submitVideoJob({ generation: generation({ modelId: 'luma-ray-2' }), model: { name: 'Luma Ray 2' } });
  } catch (error) {
    lumaError = error;
  }
  check('an unmapped card is refused before any network call', lumaError instanceof ProviderModelUnavailableError && calls.length === 0, lumaError?.name);
  check('the refusal names the model', /Luma Ray 2/.test(lumaError?.message || ''), lumaError?.message);

  let durationError = null;
  try {
    await submitVideoJob({ generation: generation({ durationSeconds: 7 }), model: { name: 'Runway Gen-4' } });
  } catch (error) {
    durationError = error;
  }
  check(
    'a duration the provider cannot render is refused, not rounded',
    durationError?.code === 'duration_not_supported_by_provider',
    durationError?.code,
  );
  check('refusals cost no network call', calls.length === 0, String(calls.length));

  /* ---------------- provider errors surface honestly ---------------- */
  queue(401, { error: 'invalid API key' });
  let authError = null;
  try {
    await submitVideoJob({ generation: generation(), model: { name: 'Runway Gen-4' } });
  } catch (error) {
    authError = error;
  }
  check('a rejected key becomes an unauthorized error', authError instanceof RunwayError && authError.code === 'runway_unauthorized', authError?.code);
  check('the provider message is passed through', /invalid API key/i.test(authError?.message || ''), authError?.message);
  check('a rejected key is not marked retryable', authError?.retryable === false);

  queue(200, {});
  let missingId = null;
  try {
    await createImageToVideoTask({
      credentials: runwayCredentials(),
      model: 'gen4_turbo',
      promptImage: PNG,
      promptText: 'test prompt text',
      ratio: '1280:720',
      durationSeconds: 5,
    });
  } catch (error) {
    missingId = error;
  }
  check('a response without a task id is an error, not a success', missingId?.code === 'runway_missing_task_id', missingId?.code);

  /* ---------------- task normalisation ---------------- */
  const succeeded = normalizeTask({ id: 't', status: 'SUCCEEDED', output: ['https://cdn.example/clip.mp4'], progress: 1 });
  check('SUCCEEDED with a file becomes completed', succeeded.status === 'completed' && succeeded.videoUrl === 'https://cdn.example/clip.mp4');

  const succeededNoFile = normalizeTask({ id: 't', status: 'SUCCEEDED', output: [] });
  check('SUCCEEDED without a file is a failure, never a fake clip', succeededNoFile.status === 'failed' && succeededNoFile.videoUrl === null);

  check('RUNNING maps to processing', normalizeTask({ status: 'RUNNING', progress: 0.4 }).status === 'processing');
  check('PENDING maps to queued', normalizeTask({ status: 'PENDING' }).status === 'queued');
  check('THROTTLED maps to queued', normalizeTask({ status: 'THROTTLED' }).status === 'queued');
  const failedTask = normalizeTask({ status: 'FAILED', failure: 'content policy' });
  check('FAILED carries the provider reason', failedTask.status === 'failed' && failedTask.failure === 'content policy');
  check('CANCELLED is a failure with a reason', normalizeTask({ status: 'CANCELLED' }).status === 'failed');
  check('progress is clamped to 0..1', normalizeTask({ status: 'RUNNING', progress: 1.7 }).progress === 1);

  /* ---------------- polling contract ---------------- */
  queue(200, { id: 'task_abc123', status: 'RUNNING', progress: 0.5 });
  calls.length = 0;
  const polled = await retrieveTask({ credentials: runwayCredentials(), taskId: 'task_abc123' });
  check('poll uses GET /tasks/{id}', calls[0]?.options?.method === 'GET' && calls[0]?.url.endsWith('/tasks/task_abc123'), calls[0]?.url);
  check('poll sends the auth header', calls[0]?.options?.headers?.Authorization === `Bearer ${FAKE_KEY}`);
  check('poll normalises the status', polled.normalized.status === 'processing' && polled.normalized.progress === 0.5);

  queue(200, { id: 'task_abc123', status: 'SUCCEEDED', output: ['https://cdn.example/clip.mp4'] });
  const finished = await retrieveTask({ credentials: runwayCredentials(), taskId: 'task_abc123' });
  check('a finished task exposes the video URL', finished.normalized.videoUrl === 'https://cdn.example/clip.mp4');

  /* ---------------- optional env override ---------------- */
  process.env.RUNWAY_MODEL_MAP = 'veo-3-fast=veo3.1_fast,kling-2-1=not_a_real_model';
  const overridden = resolveRoute('veo-3-fast');
  check('RUNWAY_MODEL_MAP can enable a card without a code change', overridden.enabled === true && overridden.providerModel === 'veo3.1_fast', overridden.providerModel);
  check('the override is reported as such', overridden.overridden === true);
  const overrideStatus = videoProviderStatus();
  check('an unknown model id in the override is ignored', resolveRoute('kling-2-1').enabled === false);
  check(
    'invalid overrides are reported instead of silently dropped',
    overrideStatus.invalidOverrides.includes('kling-2-1=not_a_real_model'),
    JSON.stringify(overrideStatus.invalidOverrides),
  );
  delete process.env.RUNWAY_MODEL_MAP;
} catch (error) {
  failures.push(`unexpected error: ${error.stack || error.message}`);
} finally {
  globalThis.fetch = realFetch;
  delete process.env.RUNWAYML_API_SECRET;
  delete process.env.RUNWAY_MODEL_MAP;
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.error('\nFailures:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log('Runway Dev adapter contract checks passed.');
