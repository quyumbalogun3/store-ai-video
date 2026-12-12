/**
 * Luma AI Dream Machine client (server-side only).
 *
 *   POST {base}/generations      -> { id, state }
 *   GET  {base}/generations/{id} -> { state, failure_reason, assets: { video } }
 *   auth: Authorization: Bearer <LUMA_API_KEY>
 *   model: ray-2, durations 5s or 9s
 *
 * Luma's image-to-video keyframe accepts a PUBLIC image URL only (their docs:
 * "upload and use your own cdn image urls"). The registry therefore hosts the
 * uploaded frame on our own /media route and hands Luma that absolute URL.
 *
 * Credentials come from the environment only:
 *   LUMA_API_KEY        required
 *   LUMA_API_BASE_URL   optional
 */
import { ProviderError, clampProgress, jsonHeaders, providerMessage, requestJson } from './base.js';

export const LUMA_PROVIDER_ID = 'luma';
export const LUMA_PROVIDER_NAME = 'Luma API';
export const LUMA_MODEL_ID = 'ray-2';
export const LUMA_DEFAULT_BASE_URL = 'https://api.lumalabs.ai/dream-machine/v1';
export const LUMA_REQUIRED_ENV = ['LUMA_API_KEY'];
export const LUMA_OPTIONAL_ENV = ['LUMA_API_BASE_URL', 'PUBLIC_BASE_URL'];

export function lumaCredentials() {
  const apiKey = (process.env.LUMA_API_KEY || '').trim();
  return {
    apiKey,
    configured: Boolean(apiKey),
    keySource: apiKey ? 'LUMA_API_KEY' : null,
    baseUrl: (process.env.LUMA_API_BASE_URL || LUMA_DEFAULT_BASE_URL).replace(/\/+$/, ''),
  };
}

function authHeaders(credentials) {
  return jsonHeaders({ Authorization: `Bearer ${credentials.apiKey}` });
}

export async function createLumaJob({
  credentials,
  promptText,
  imageUrl,
  durationSeconds,
  aspectRatio,
  timeoutMs = 60_000,
}) {
  if (!credentials?.configured) {
    throw new ProviderError('Luma is not configured on the server.', {
      provider: LUMA_PROVIDER_ID,
      code: 'luma_not_configured',
    });
  }
  if (!/^https?:\/\//.test(String(imageUrl || ''))) {
    throw new ProviderError(
      'Luma needs the source image at a public https URL. Set PUBLIC_BASE_URL on the server so the uploaded frame can be hosted for Luma.',
      { provider: LUMA_PROVIDER_ID, code: 'luma_image_url_required' },
    );
  }

  const body = {
    generation_type: 'video',
    model: LUMA_MODEL_ID,
    prompt: promptText,
    keyframes: { frame0: { type: 'image', url: imageUrl } },
    duration: `${durationSeconds}s`,
    aspect_ratio: aspectRatio,
    resolution: '720p',
  };

  const { ok, status, payload } = await requestJson(`${credentials.baseUrl}/generations`, {
    method: 'POST',
    headers: authHeaders(credentials),
    body: JSON.stringify(body),
    provider: LUMA_PROVIDER_ID,
    label: 'Luma',
    timeoutMs,
  });

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) || `Luma rejected the job (HTTP ${status}).`,
      {
        provider: LUMA_PROVIDER_ID,
        status,
        code: status === 401 || status === 403 ? 'luma_unauthorized' : 'luma_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  const id = payload?.id;
  if (!id || typeof id !== 'string') {
    throw new ProviderError('Luma accepted the request but returned no generation id.', {
      provider: LUMA_PROVIDER_ID,
      status,
      code: 'luma_missing_generation_id',
    });
  }

  return { providerTaskId: id, raw: payload };
}

export async function fetchLumaGeneration({ credentials, generationId, timeoutMs = 30_000 }) {
  if (!credentials?.configured) {
    throw new ProviderError('Luma is not configured on the server.', {
      provider: LUMA_PROVIDER_ID,
      code: 'luma_not_configured',
    });
  }

  const { ok, status, payload } = await requestJson(
    `${credentials.baseUrl}/generations/${encodeURIComponent(generationId)}`,
    {
      method: 'GET',
      headers: authHeaders(credentials),
      provider: LUMA_PROVIDER_ID,
      label: 'Luma',
      timeoutMs,
    },
  );

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) || `Luma status check failed (HTTP ${status}).`,
      {
        provider: LUMA_PROVIDER_ID,
        status,
        code: status === 404 ? 'luma_generation_not_found' : 'luma_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  return { generation: payload, normalized: normalizeLumaGeneration(payload) };
}

export function normalizeLumaGeneration(generation) {
  const state = String(generation?.state || '').toLowerCase();
  const videoUrl = generation?.assets?.video || null;
  const progress = clampProgress(Number.isFinite(generation?.progress) ? generation.progress : null);

  if (state === 'completed') {
    if (typeof videoUrl === 'string' && videoUrl) {
      return { status: 'completed', providerStatus: 'completed', videoUrl, failure: null, progress: 1 };
    }
    return {
      status: 'failed',
      providerStatus: 'completed',
      videoUrl: null,
      failure: 'Luma reported completion but returned no video file.',
      progress: 1,
    };
  }

  if (state === 'failed') {
    return {
      status: 'failed',
      providerStatus: 'failed',
      videoUrl: null,
      failure: generation?.failure_reason || 'Luma could not render this job.',
      progress,
    };
  }

  if (state === 'dreaming') {
    return { status: 'processing', providerStatus: 'dreaming', videoUrl: null, failure: null, progress };
  }

  return {
    status: 'queued',
    providerStatus: state || 'queued',
    videoUrl: null,
    failure: null,
    progress,
  };
}
