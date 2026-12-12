/**
 * Runway Dev API client (server-side only).
 *
 * This module is the ONLY place the Runway secret is read. It is never
 * imported by client code, never bundled by Vite and never echoed back in an
 * API response — see videoProviderStatus() for the redacted shape the browser
 * is allowed to see.
 *
 * Contract (docs.dev.runwayml.com):
 *   POST {base}/image_to_video   -> { id }
 *   GET  {base}/tasks/{id}       -> { id, status, output[], failure, failureCode, progress }
 *   headers: Authorization: Bearer <secret>, X-Runway-Version: <version>
 *   statuses: PENDING | THROTTLED | RUNNING | SUCCEEDED | FAILED | CANCELLED
 */

export const RUNWAY_DEFAULT_BASE_URL = 'https://api.dev.runwayml.com/v1';
export const RUNWAY_DEFAULT_API_VERSION = '2024-11-06';

/** Model ids Runway Dev serves for image-to-video (from its model guide). */
export const RUNWAY_MODEL_IDS = [
  'gen4.5',
  'gen4_turbo',
  'veo3.1',
  'veo3.1_fast',
  'kling2.5_turbo_pro',
  'kling3.0_standard',
  'kling3.0_pro',
  'kling3.0_4k',
  'seedance2',
  'seedance2_fast',
  'seedance2_mini',
  'seedance2_5',
  'seedance2_5_flash',
  'hailuo3',
  'wan3',
  'wan3_prime',
];

export class RunwayError extends Error {
  constructor(message, { status = null, code = 'runway_error', retryable = false, cause } = {}) {
    super(message);
    this.name = 'RunwayError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.cause = cause;
  }
}

/**
 * Reads credentials from the environment. Accepts Runway's documented name
 * (RUNWAYML_API_SECRET) and the shorter RUNWAY_API_KEY alias.
 */
export function runwayCredentials() {
  const secret = (process.env.RUNWAYML_API_SECRET || '').trim();
  const alias = (process.env.RUNWAY_API_KEY || '').trim();
  const apiKey = secret || alias;
  return {
    apiKey,
    configured: Boolean(apiKey),
    keySource: secret ? 'RUNWAYML_API_SECRET' : alias ? 'RUNWAY_API_KEY' : null,
    baseUrl: (process.env.RUNWAY_API_BASE_URL || RUNWAY_DEFAULT_BASE_URL).replace(/\/+$/, ''),
    apiVersion: (process.env.RUNWAY_API_VERSION || RUNWAY_DEFAULT_API_VERSION).trim(),
  };
}

function authHeaders(credentials) {
  return {
    Authorization: `Bearer ${credentials.apiKey}`,
    'X-Runway-Version': credentials.apiVersion,
    'Content-Type': 'application/json',
  };
}

function providerMessage(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidate = payload.error || payload.message || payload.detail;
  if (typeof candidate === 'string') return candidate;
  if (candidate && typeof candidate === 'object') {
    return candidate.message || candidate.code || null;
  }
  return null;
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 400) };
  }
}

/**
 * Submits an image-to-video task. `promptImage` may be a public URL or a
 * data:image/...;base64 URI, both of which Runway accepts.
 */
export async function createImageToVideoTask({
  credentials,
  model,
  promptImage,
  promptText,
  ratio,
  durationSeconds,
  timeoutMs = 60_000,
}) {
  if (!credentials?.apiKey) {
    throw new RunwayError('Runway API secret is not configured.', {
      code: 'runway_not_configured',
    });
  }

  const body = { model, promptImage, promptText };
  if (ratio) body.ratio = ratio;
  if (durationSeconds) body.duration = durationSeconds;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${credentials.baseUrl}/image_to_video`, {
      method: 'POST',
      headers: authHeaders(credentials),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    throw new RunwayError(
      error?.name === 'AbortError'
        ? 'Runway did not respond in time. The job was not confirmed.'
        : 'Could not reach Runway. Check the server network and try again.',
      { code: 'runway_unreachable', retryable: true, cause: error },
    );
  } finally {
    clearTimeout(timer);
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw new RunwayError(providerMessage(payload) || `Runway rejected the job (HTTP ${response.status}).`, {
      status: response.status,
      code: response.status === 401 || response.status === 403 ? 'runway_unauthorized' : 'runway_request_failed',
      retryable: response.status === 429 || response.status >= 500,
    });
  }

  const id = payload?.id;
  if (!id || typeof id !== 'string') {
    throw new RunwayError('Runway accepted the request but returned no task id.', {
      status: response.status,
      code: 'runway_missing_task_id',
    });
  }

  return { providerTaskId: id, raw: payload };
}

/** Fetches one task and normalises it into the app's own status vocabulary. */
export async function retrieveTask({ credentials, taskId, timeoutMs = 30_000 }) {
  if (!credentials?.apiKey) {
    throw new RunwayError('Runway API secret is not configured.', { code: 'runway_not_configured' });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${credentials.baseUrl}/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      headers: authHeaders(credentials),
      signal: controller.signal,
    });
  } catch (error) {
    throw new RunwayError('Could not reach Runway to refresh this job.', {
      code: 'runway_unreachable',
      retryable: true,
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw new RunwayError(providerMessage(payload) || `Runway status check failed (HTTP ${response.status}).`, {
      status: response.status,
      code: response.status === 404 ? 'runway_task_not_found' : 'runway_request_failed',
      retryable: response.status === 429 || response.status >= 500,
    });
  }

  return { task: payload, normalized: normalizeTask(payload) };
}

/**
 * Maps Runway's task vocabulary onto ours. `completed` is only ever returned
 * when Runway reports SUCCEEDED *and* hands back a playable URL, so the UI can
 * never show a finished clip that does not exist.
 */
export function normalizeTask(task) {
  const providerStatus = String(task?.status || '').toUpperCase();
  const output = Array.isArray(task?.output) ? task.output.filter((url) => typeof url === 'string' && url) : [];
  const failure =
    typeof task?.failure === 'string' && task.failure.trim()
      ? task.failure.trim()
      : typeof task?.failureCode === 'string' && task.failureCode.trim()
        ? task.failureCode.trim()
        : null;
  const progress = Number.isFinite(task?.progress) ? Math.max(0, Math.min(1, task.progress)) : null;

  if (providerStatus === 'SUCCEEDED') {
    if (output.length) {
      return { status: 'completed', providerStatus, videoUrl: output[0], failure: null, progress: 1 };
    }
    return {
      status: 'failed',
      providerStatus,
      videoUrl: null,
      failure: 'Runway reported success but returned no video file.',
      progress: 1,
    };
  }

  if (providerStatus === 'FAILED' || providerStatus === 'CANCELLED') {
    return {
      status: 'failed',
      providerStatus,
      videoUrl: null,
      failure: failure || (providerStatus === 'CANCELLED' ? 'The job was cancelled.' : 'Runway could not render this job.'),
      progress,
    };
  }

  if (providerStatus === 'RUNNING') {
    return { status: 'processing', providerStatus, videoUrl: null, failure: null, progress };
  }

  if (providerStatus === 'PENDING' || providerStatus === 'THROTTLED' || providerStatus === '') {
    return { status: 'queued', providerStatus: providerStatus || 'UNKNOWN', videoUrl: null, failure: null, progress };
  }

  return { status: 'queued', providerStatus, videoUrl: null, failure: null, progress };
}
