/**
 * BytePlus ModelArk — Seedance 1.0 image-to-video client (server-side only).
 *
 *   POST {base}/contents/generations/tasks      -> { id }
 *   GET  {base}/contents/generations/tasks/{id} -> { status, content: { video_url }, error }
 *   auth: Authorization: Bearer <ARK_API_KEY>
 *   model: seedance-1-0-pro-250528, durations 5 or 10 seconds
 *
 * ModelArk takes generation parameters as command flags inside the text item
 * and the source frame as an image_url item (base64 data URI accepted).
 *
 * Credentials come from the environment only:
 *   ARK_API_KEY          required (BytePlus ModelArk key)
 *   ARK_API_BASE_URL     optional, defaults to the Asia-Pacific endpoint
 */
import { ProviderError, clampProgress, jsonHeaders, providerMessage, requestJson } from './base.js';

export const SEEDANCE_PROVIDER_ID = 'byteplus';
export const SEEDANCE_PROVIDER_NAME = 'BytePlus ModelArk';
export const SEEDANCE_MODEL_ID = 'seedance-1-0-pro-250528';
export const SEEDANCE_DEFAULT_BASE_URL = 'https://ark.ap-southeast.bytepluses.com/api/v3';
export const SEEDANCE_REQUIRED_ENV = ['ARK_API_KEY'];
export const SEEDANCE_OPTIONAL_ENV = ['ARK_API_BASE_URL'];

export function seedanceCredentials() {
  const apiKey = (process.env.ARK_API_KEY || process.env.SEEDANCE_API_KEY || '').trim();
  return {
    apiKey,
    configured: Boolean(apiKey),
    keySource: process.env.ARK_API_KEY ? 'ARK_API_KEY' : apiKey ? 'SEEDANCE_API_KEY' : null,
    baseUrl: (process.env.ARK_API_BASE_URL || SEEDANCE_DEFAULT_BASE_URL).replace(/\/+$/, ''),
  };
}

function authHeaders(credentials) {
  return jsonHeaders({ Authorization: `Bearer ${credentials.apiKey}` });
}

/** ModelArk reads generation options as flags appended to the text prompt. */
export function seedanceText(promptText, { durationSeconds, aspectRatio, resolution = '720p' }) {
  const ratio = aspectRatio === '9:16' ? '9:16' : aspectRatio === '1:1' ? '1:1' : '16:9';
  return `${promptText} --resolution ${resolution} --duration ${durationSeconds} --ratio ${ratio} --watermark false`;
}

export async function createSeedanceJob({
  credentials,
  promptText,
  image,
  durationSeconds,
  aspectRatio,
  timeoutMs = 60_000,
}) {
  if (!credentials?.configured) {
    throw new ProviderError('BytePlus ModelArk is not configured on the server.', {
      provider: SEEDANCE_PROVIDER_ID,
      code: 'byteplus_not_configured',
    });
  }
  const dataUrl = image?.dataUrl;
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,/.test(String(dataUrl || ''))) {
    throw new ProviderError('Seedance needs a PNG, JPG or WebP source image.', {
      provider: SEEDANCE_PROVIDER_ID,
      code: 'byteplus_invalid_image',
    });
  }

  const body = {
    model: SEEDANCE_MODEL_ID,
    content: [
      { type: 'text', text: seedanceText(promptText, { durationSeconds, aspectRatio }) },
      { type: 'image_url', image_url: { url: dataUrl } },
    ],
  };

  const { ok, status, payload } = await requestJson(`${credentials.baseUrl}/contents/generations/tasks`, {
    method: 'POST',
    headers: authHeaders(credentials),
    body: JSON.stringify(body),
    provider: SEEDANCE_PROVIDER_ID,
    label: 'BytePlus ModelArk',
    timeoutMs,
  });

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) || `BytePlus ModelArk rejected the job (HTTP ${status}).`,
      {
        provider: SEEDANCE_PROVIDER_ID,
        status,
        code: status === 401 || status === 403 ? 'byteplus_unauthorized' : 'byteplus_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  const taskId = payload?.id;
  if (!taskId || typeof taskId !== 'string') {
    throw new ProviderError('BytePlus ModelArk accepted the request but returned no task id.', {
      provider: SEEDANCE_PROVIDER_ID,
      status,
      code: 'byteplus_missing_task_id',
    });
  }

  return { providerTaskId: taskId, raw: payload };
}

export async function fetchSeedanceTask({ credentials, taskId, timeoutMs = 30_000 }) {
  if (!credentials?.configured) {
    throw new ProviderError('BytePlus ModelArk is not configured on the server.', {
      provider: SEEDANCE_PROVIDER_ID,
      code: 'byteplus_not_configured',
    });
  }

  const { ok, status, payload } = await requestJson(
    `${credentials.baseUrl}/contents/generations/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'GET',
      headers: authHeaders(credentials),
      provider: SEEDANCE_PROVIDER_ID,
      label: 'BytePlus ModelArk',
      timeoutMs,
    },
  );

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) || `BytePlus ModelArk status check failed (HTTP ${status}).`,
      {
        provider: SEEDANCE_PROVIDER_ID,
        status,
        code: status === 404 ? 'byteplus_task_not_found' : 'byteplus_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  return { task: payload, normalized: normalizeSeedanceTask(payload) };
}

export function normalizeSeedanceTask(task) {
  const providerStatus = String(task?.status || '').toLowerCase();
  const videoUrl = task?.content?.video_url || null;
  const progress = clampProgress(Number.isFinite(task?.progress) ? task.progress : null);

  if (providerStatus === 'succeeded') {
    if (typeof videoUrl === 'string' && videoUrl) {
      return { status: 'completed', providerStatus: 'succeeded', videoUrl, failure: null, progress: 1 };
    }
    return {
      status: 'failed',
      providerStatus: 'succeeded',
      videoUrl: null,
      failure: 'BytePlus ModelArk reported success but returned no video file.',
      progress: 1,
    };
  }

  if (providerStatus === 'failed' || providerStatus === 'cancelled') {
    return {
      status: 'failed',
      providerStatus,
      videoUrl: null,
      failure:
        providerMessage(task) ||
        (providerStatus === 'cancelled'
          ? 'The job was cancelled at BytePlus ModelArk.'
          : 'BytePlus ModelArk could not render this job.'),
      progress,
    };
  }

  if (providerStatus === 'running') {
    return { status: 'processing', providerStatus: 'running', videoUrl: null, failure: null, progress };
  }

  return {
    status: 'queued',
    providerStatus: providerStatus || 'queued',
    videoUrl: null,
    failure: null,
    progress,
  };
}
