/**
 * Runway Dev adapter contract check.
 *
 * Verifies the exact request the server sends to Runway (URL, auth header,
 * version header, body shape), how Runway task states are normalised, that a
 * duration Runway cannot render is refused rather than rounded, and that the
 * secret never appears in anything serialised to the browser.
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

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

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
  /* ---------------- routing: Runway owns only its own card ---------------- */
  const route = resolveRoute('runway-gen4');
  check('Runway Gen-4 keeps its own card', route?.providerId === 'runway' && route?.providerModel === 'gen4_turbo', `${route?.providerId}/${route?.providerModel}`);
  check('Runway Gen-4 offers 5s and 10s', JSON.stringify(route?.durations) === JSON.stringify([5, 10]), JSON.stringify(route?.durations));
  check(
    'no other card is re-pointed at a Runway model',
    Object.entries(MODEL_ROUTES)
      .filter(([modelId]) => modelId !== 'runway-gen4')
      .every(([, entry]) => entry.providerId !== 'runway'),
    JSON.stringify(Object.entries(MODEL_ROUTES).map(([id, entry]) => `${id}:${entry.providerId}`)),
  );

  /* ---------------- credentials & redaction ---------------- */
  delete process.env.RUNWAYML_API_SECRET;
  delete process.env.RUNWAY_API_KEY;

  calls.length = 0;
  let missing = null;
  try {
    await submitVideoJob({ generation: generation(), model: { name: 'Runway Gen-4' } });
  } catch (error) {
    missing = error;
  }
  check(
    'without a secret the job is refused as not connected',
    missing instanceof ProviderNotConnectedError,
    missing?.name,
  );
  check(
    'the refusal names the exact env var to add',
    /RUNWAYML_API_SECRET/.test(missing?.message || ''),
    missing?.message,
  );
  check('no network call happens without a secret', calls.length === 0, String(calls.length));

  /* ---------------- submit: exact Runway request ---------------- */
  process.env.RUNWAYML_API_SECRET = FAKE_KEY;
  const statusOn = videoProviderStatus();
  check('integration reports connected once the secret is present', statusOn.connected === true);
  check(
    'status records which env var supplied the secret',
    statusOn.providers.runway.keySource === 'RUNWAYML_API_SECRET',
    statusOn.providers.runway.keySource,
  );
  check(
    'status serialisation never contains the secret value',
    !JSON.stringify(statusOn).includes(FAKE_KEY) && !('apiKey' in statusOn.providers.runway),
    Object.keys(statusOn.providers.runway).join(','),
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
  check('submit reports which provider owns the job', submitted.providerId === 'runway' && submitted.providerModel === 'gen4_turbo', `${submitted.providerId}/${submitted.providerModel}`);
  check(
    'submit never claims a finished clip',
    !('videoUrl' in submitted) && !('status' in submitted),
    Object.keys(submitted).join(','),
  );

  /* ---------------- refusals that protect the user ---------------- */
  calls.length = 0;
  let durationError = null;
  try {
    await submitVideoJob({ generation: generation({ durationSeconds: 7 }), model: { name: 'Runway Gen-4' } });
  } catch (error) {
    durationError = error;
  }
  check(
    'a duration the provider cannot render is refused, not rounded',
    durationError instanceof ProviderModelUnavailableError &&
      durationError.code === 'provider_duration_unsupported',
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
} catch (error) {
  failures.push(`unexpected error: ${error.stack || error.message}`);
} finally {
  globalThis.fetch = realFetch;
  delete process.env.RUNWAYML_API_SECRET;
  delete process.env.RUNWAY_API_KEY;
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.error('\nFailures:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log('Runway Dev adapter contract checks passed.');
