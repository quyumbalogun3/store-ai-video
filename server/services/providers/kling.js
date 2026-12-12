/**
 * Kling (Kuaishou) image-to-video client (server-side only).
 *
 *   POST {base}/v1/videos/image2video        -> { code, data: { task_id, task_status } }
 *   GET  {base}/v1/videos/image2video/{id}   -> { code, data: { task_status, task_result } }
 *   auth: Authorization: Bearer <JWT HS256 signed with the secret key>
 *   model: kling-v2-1 (standard mode), durations 5 or 10 seconds
 *
 * Credentials come from the environment only:
 *   KLING_ACCESS_KEY, KLING_SECRET_KEY   (API key pair from the Kling console)
 *   KLING_API_BASE_URL                   optional, defaults to the global endpoint
 */
import crypto from 'node:crypto';
import { ProviderError, clampProgress, imageParts, jsonHeaders, providerMessage, requestJson } from './base.js';

export const KLING_PROVIDER_ID = 'kling';
export const KLING_PROVIDER_NAME = 'Kling API';
export const KLING_MODEL_ID = 'kling-v2-1';
export const KLING_DEFAULT_BASE_URL = 'https://api-singapore.klingai.com';
export const KLING_REQUIRED_ENV = ['KLING_ACCESS_KEY', 'KLING_SECRET_KEY'];
export const KLING_OPTIONAL_ENV = ['KLING_API_BASE_URL', 'KLING_MODE'];

export function klingCredentials() {
  const accessKey = (process.env.KLING_ACCESS_KEY || '').trim();
  const secretKey = (process.env.KLING_SECRET_KEY || '').trim();
  const single = (process.env.KLING_API_KEY || '').trim();
  return {
    accessKey,
    secretKey,
    apiKey: single,
    /* Kling signs a JWT, so both halves of the key pair are required. */
    configured: Boolean(accessKey && secretKey) || Boolean(single),
    keySource: accessKey && secretKey ? 'KLING_ACCESS_KEY' : single ? 'KLING_API_KEY' : null,
    mode: (process.env.KLING_MODE || 'std').trim() === 'pro' ? 'pro' : 'std',
    baseUrl: (process.env.KLING_API_BASE_URL || KLING_DEFAULT_BASE_URL).replace(/\/+$/, ''),
  };
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

/** Builds Kling's short-lived HS256 token from the key pair. */
export function klingToken({ accessKey, secretKey }, now = Date.now()) {
  if (!accessKey || !secretKey) {
    throw new ProviderError('Kling needs both KLING_ACCESS_KEY and KLING_SECRET_KEY.', {
      provider: KLING_PROVIDER_ID,
      code: 'kling_not_configured',
    });
  }
  const issuedAt = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: accessKey, exp: issuedAt + 1800, nbf: issuedAt - 5 }));
  const signature = crypto
    .createHmac('sha256', secretKey)
    .update(`${header}.${claims}`)
    .digest('base64url');
  return `${header}.${claims}.${signature}`;
}

function authHeaders(credentials) {
  const token = credentials.apiKey
    ? credentials.apiKey
    : klingToken({ accessKey: credentials.accessKey, secretKey: credentials.secretKey });
  return jsonHeaders({ Authorization: `Bearer ${token}` });
}

export async function createKlingJob({
  credentials,
  promptText,
  image,
  durationSeconds,
  timeoutMs = 60_000,
}) {
  if (!credentials?.configured) {
    throw new ProviderError('Kling is not configured on the server.', {
      provider: KLING_PROVIDER_ID,
      code: 'kling_not_configured',
    });
  }
  const parts = image?.base64 ? image : imageParts(image?.dataUrl);
  if (!parts) {
    throw new ProviderError('Kling needs a PNG, JPG or WebP source image.', {
      provider: KLING_PROVIDER_ID,
      code: 'kling_invalid_image',
    });
  }

  const body = {
    model_name: KLING_MODEL_ID,
    /* Kling takes raw base64 (no data: prefix) or a public URL. */
    image: parts.base64,
    prompt: promptText,
    negative_prompt: '',
    cfg_scale: 0.5,
    mode: credentials.mode || 'std',
    duration: String(durationSeconds),
  };

  const { ok, status, payload } = await requestJson(`${credentials.baseUrl}/v1/videos/image2video`, {
    method: 'POST',
    headers: authHeaders(credentials),
    body: JSON.stringify(body),
    provider: KLING_PROVIDER_ID,
    label: 'Kling',
    timeoutMs,
  });

  const providerCode = payload?.code;
  if (!ok || (providerCode !== undefined && providerCode !== 0)) {
    throw new ProviderError(
      providerMessage(payload) || `Kling rejected the job (HTTP ${status}).`,
      {
        provider: KLING_PROVIDER_ID,
        status,
        code: status === 401 || status === 403 ? 'kling_unauthorized' : 'kling_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  const taskId = payload?.data?.task_id;
  if (!taskId || typeof taskId !== 'string') {
    throw new ProviderError('Kling accepted the request but returned no task id.', {
      provider: KLING_PROVIDER_ID,
      status,
      code: 'kling_missing_task_id',
    });
  }

  return { providerTaskId: taskId, raw: payload };
}

export async function fetchKlingTask({ credentials, taskId, timeoutMs = 30_000 }) {
  if (!credentials?.configured) {
    throw new ProviderError('Kling is not configured on the server.', {
      provider: KLING_PROVIDER_ID,
      code: 'kling_not_configured',
    });
  }

  const { ok, status, payload } = await requestJson(
    `${credentials.baseUrl}/v1/videos/image2video/${encodeURIComponent(taskId)}`,
    {
      method: 'GET',
      headers: authHeaders(credentials),
      provider: KLING_PROVIDER_ID,
      label: 'Kling',
      timeoutMs,
    },
  );

  const providerCode = payload?.code;
  if (!ok || (providerCode !== undefined && providerCode !== 0)) {
    throw new ProviderError(
      providerMessage(payload) || `Kling status check failed (HTTP ${status}).`,
      {
        provider: KLING_PROVIDER_ID,
        status,
        code: status === 404 ? 'kling_task_not_found' : 'kling_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  return { task: payload?.data || null, normalized: normalizeKlingTask(payload?.data) };
}

export function normalizeKlingTask(task) {
  const providerStatus = String(task?.task_status || '').toLowerCase();
  const videos = Array.isArray(task?.task_result?.videos) ? task.task_result.videos : [];
  const url = videos.find((video) => typeof video?.url === 'string' && video.url)?.url || null;
  const progress = clampProgress(
    Number.isFinite(task?.progress) ? task.progress / 100 : null,
  );

  if (providerStatus === 'succeed') {
    if (url) {
      return { status: 'completed', providerStatus: 'succeed', videoUrl: url, failure: null, progress: 1 };
    }
    return {
      status: 'failed',
      providerStatus: 'succeed',
      videoUrl: null,
      failure: 'Kling reported success but returned no video file.',
      progress: 1,
    };
  }

  if (providerStatus === 'failed') {
    return {
      status: 'failed',
      providerStatus: 'failed',
      videoUrl: null,
      failure: task?.task_status_msg || 'Kling could not render this job.',
      progress,
    };
  }

  if (providerStatus === 'processing') {
    return { status: 'processing', providerStatus: 'processing', videoUrl: null, failure: null, progress };
  }

  return {
    status: 'queued',
    providerStatus: providerStatus || 'submitted',
    videoUrl: null,
    failure: null,
    progress,
  };
}
