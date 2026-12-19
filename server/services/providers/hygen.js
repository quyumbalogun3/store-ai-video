/**
 * HeyGen API v2 — AI Advertising Maker talking-avatar client (server-side only).
 *
 *   POST {base}/v2/videos              -> { data: { video_id, status } }
 *   GET  {base}/v2/videos/{video_id}   -> { data: { status, video_url, thumbnail_url, duration, failure_code, failure_message } }
 *   GET  {base}/v1/audio/voices        -> { data: [ { voice_id, name, gender, language, preview_audio } ] }
 *   auth: x-api-key: <HEYGEN_API_KEY>
 *
 * The adapter is used only by the server. It never returns a credential — only
 * configuration facts, task ids, statuses and the provider's own video URL.
 * A job is reported queued/completed only when HeyGen really answered.
 *
 * Credentials come from the environment only:
 *   HEYGEN_API_KEY        required
 *   HEYGEN_API_BASE_URL   optional, defaults to https://api.heygen.com
 *   PUBLIC_BASE_URL       optional here; needed by the caller when local media
 *                         hosting must turn a signed /api/files/local link into
 *                         a public HTTPS URL HeyGen can fetch.
 */
import { ProviderError, jsonHeaders, providerMessage, requestJson } from './base.js';

export const HEYGEN_PROVIDER_ID = 'heygen';
export const HEYGEN_PROVIDER_NAME = 'HeyGen';
export const HEYGEN_MODEL_ID = 'Avatar Video v2';
export const HEYGEN_DEFAULT_BASE_URL = 'https://api.heygen.com';
export const HEYGEN_REQUIRED_ENV = ['HEYGEN_API_KEY'];
export const HEYGEN_OPTIONAL_ENV = ['HEYGEN_API_BASE_URL', 'PUBLIC_BASE_URL'];

/** Advertisement lengths offered by the Advertising Maker (target durations). */
export const AD_DURATIONS = [15, 30, 60];
export const AD_ASPECT_RATIO = '9:16';
export const AD_RESOLUTION = '720p';

export function heygenCredentials() {
  const apiKey = (process.env.HEYGEN_API_KEY || '').trim();
  return {
    apiKey,
    configured: Boolean(apiKey),
    keySource: apiKey ? 'HEYGEN_API_KEY' : null,
    baseUrl: (process.env.HEYGEN_API_BASE_URL || HEYGEN_DEFAULT_BASE_URL).replace(/\/+$/, ''),
  };
}

function authHeaders(credentials) {
  /* HeyGen authenticates with x-api-key (not Authorization: Bearer). */
  return jsonHeaders({ 'x-api-key': credentials.apiKey });
}

function unauthorized(status) {
  return status === 401 || status === 403;
}

/* ------------------------------------------------------------------ */
/* status projection (safe to send to the browser)                    */
/* ------------------------------------------------------------------ */

export function advertisingProviderStatus({ storageMode = null, publicBaseUrl = null } = {}) {
  const credentials = heygenCredentials();
  const mediaReady = storageMode !== 'local' || Boolean(publicBaseUrl);
  const missingEnv = credentials.configured ? [] : [...HEYGEN_REQUIRED_ENV];
  if (!mediaReady) missingEnv.push('PUBLIC_BASE_URL');

  let message;
  if (!credentials.configured) {
    message =
      'Provider not connected: add HEYGEN_API_KEY in Settings → Environment variables to generate AI advertisements.';
  } else if (!mediaReady) {
    message =
      'HeyGen is connected, but it must fetch the uploaded avatar and product images from a public HTTPS address. Add PUBLIC_BASE_URL (this app’s public URL) in Settings → Environment variables, then redeploy.';
  } else {
    message =
      'HeyGen is connected. A job is only marked queued or completed after HeyGen really answers.';
  }

  return {
    providerId: HEYGEN_PROVIDER_ID,
    providerName: HEYGEN_PROVIDER_NAME,
    providerModel: HEYGEN_MODEL_ID,
    configured: credentials.configured,
    ready: credentials.configured && mediaReady,
    keySource: credentials.keySource,
    requiredEnv: HEYGEN_REQUIRED_ENV,
    optionalEnv: HEYGEN_OPTIONAL_ENV,
    missingEnv,
    mediaHosting: {
      storageMode,
      publicBaseUrl: Boolean(publicBaseUrl),
      ready: mediaReady,
    },
    aspectRatio: AD_ASPECT_RATIO,
    resolution: AD_RESOLUTION,
    durations: AD_DURATIONS,
    price: {
      amountKobo: null,
      status: 'pending_provider_costs',
      note: 'The Naira price will be shown only after HeyGen provider costs are established.',
    },
    message,
  };
}

/* ------------------------------------------------------------------ */
/* provider calls                                                     */
/* ------------------------------------------------------------------ */

export async function submitAdvertisingJob({
  credentials,
  avatarImageUrl,
  productImageUrl = null,
  script,
  voiceId,
  title,
  adMode = 'product_advertisement',
  timeoutMs = 60_000,
}) {
  if (!credentials?.configured) {
    throw new ProviderError('HeyGen is not configured on the server.', {
      provider: HEYGEN_PROVIDER_ID,
      code: 'heygen_not_configured',
    });
  }
  if (!/^https:\/\//i.test(String(avatarImageUrl || ''))) {
    throw new ProviderError(
      'HeyGen needs the avatar image at a public HTTPS URL. Set PUBLIC_BASE_URL on the server so the uploaded image can be hosted for HeyGen.',
      { provider: HEYGEN_PROVIDER_ID, code: 'heygen_image_url_required' },
    );
  }
  /* Product Advertisement shows the product image as the background.
     General Explanation has no product image, so HeyGen renders its own
     background and the product background is omitted. */
  const requiresProduct = adMode !== 'general_explanation';
  if (requiresProduct && !/^https:\/\//i.test(String(productImageUrl || ''))) {
    throw new ProviderError(
      'HeyGen needs the product image at a public HTTPS URL. Set PUBLIC_BASE_URL on the server so the uploaded image can be hosted for HeyGen.',
      { provider: HEYGEN_PROVIDER_ID, code: 'heygen_image_url_required' },
    );
  }
  if (!String(script || '').trim() || !String(voiceId || '').trim()) {
    throw new ProviderError('HeyGen needs a script and a voice for the avatar.', {
      provider: HEYGEN_PROVIDER_ID,
      code: 'heygen_invalid_request',
    });
  }

  /* Minimal request verified against the HeyGen OpenAPI spec: image_url (the
     talking avatar photo), script (what it says), voice_id, background image
     (the product being presented), aspect_ratio and resolution. */
  const body = {
    image_url: avatarImageUrl,
    script,
    voice_id: voiceId,
    ...(requiresProduct && productImageUrl ? { background: { type: 'image', url: productImageUrl } } : {}),
    title: String(title || 'Store AI Video advertisement').slice(0, 120),
    aspect_ratio: AD_ASPECT_RATIO,
    resolution: AD_RESOLUTION,
  };

  const { ok, status, payload } = await requestJson(`${credentials.baseUrl}/v2/videos`, {
    method: 'POST',
    headers: authHeaders(credentials),
    body: JSON.stringify(body),
    provider: HEYGEN_PROVIDER_ID,
    label: 'HeyGen',
    timeoutMs,
  });

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) ||
        (unauthorized(status)
          ? 'HeyGen rejected the API key. Check HEYGEN_API_KEY in Settings → Environment variables.'
          : `HeyGen rejected the job (HTTP ${status}).`),
      {
        provider: HEYGEN_PROVIDER_ID,
        status,
        code: unauthorized(status) ? 'heygen_unauthorized' : 'heygen_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  const data = payload?.data ?? payload ?? {};
  const videoId = data.video_id || payload?.video_id;
  if (!videoId || typeof videoId !== 'string') {
    throw new ProviderError('HeyGen accepted the request but returned no video id.', {
      provider: HEYGEN_PROVIDER_ID,
      status,
      code: 'heygen_missing_video_id',
    });
  }

  return { providerTaskId: videoId, status: data.status || 'waiting', raw: payload };
}

export async function fetchAdvertisingTask({ credentials, videoId, timeoutMs = 30_000 }) {
  if (!credentials?.configured) {
    throw new ProviderError('HeyGen is not configured on the server.', {
      provider: HEYGEN_PROVIDER_ID,
      code: 'heygen_not_configured',
    });
  }

  const { ok, status, payload } = await requestJson(
    `${credentials.baseUrl}/v2/videos/${encodeURIComponent(videoId)}`,
    {
      method: 'GET',
      headers: authHeaders(credentials),
      provider: HEYGEN_PROVIDER_ID,
      label: 'HeyGen',
      timeoutMs,
    },
  );

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) ||
        (unauthorized(status)
          ? 'HeyGen rejected the API key. Check HEYGEN_API_KEY in Settings → Environment variables.'
          : `HeyGen status check failed (HTTP ${status}).`),
      {
        provider: HEYGEN_PROVIDER_ID,
        status,
        code: status === 404 ? 'heygen_video_not_found' : 'heygen_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  return { task: payload, normalized: normalizeAdvertisingTask(payload) };
}

export function normalizeAdvertisingTask(payload) {
  const data = payload?.data ?? payload ?? {};
  const raw = String(data.status || '').toLowerCase();

  let state;
  if (raw === 'waiting' || raw === 'pending' || raw === 'queued') state = 'queued';
  else if (raw === 'processing' || raw === 'rendering') state = 'processing';
  else if (raw === 'completed' || raw === 'success') state = 'completed';
  else if (raw === 'failed' || raw === 'error') state = 'failed';
  else state = 'processing';

  let progress = null;
  if (typeof data.progress === 'number' && Number.isFinite(data.progress)) {
    progress = data.progress > 1 ? data.progress / 100 : data.progress;
    progress = Math.max(0, Math.min(1, progress));
  }

  const failure =
    (typeof data.failure_message === 'string' && data.failure_message.trim()) ||
    providerMessage(data.error) ||
    null;

  return {
    status: state,
    providerStatus: raw || null,
    progress,
    videoUrl: state === 'completed' ? data.video_url || null : null,
    thumbnailUrl: data.thumbnail_url || null,
    durationSeconds:
      typeof data.duration === 'number' && Number.isFinite(data.duration) ? data.duration : null,
    failure,
    failureCode: data.failure_code || null,
  };
}

export async function listVoices({ credentials, language = 'English', limit = 24, timeoutMs = 20_000 }) {
  if (!credentials?.configured) {
    throw new ProviderError('HeyGen is not configured on the server.', {
      provider: HEYGEN_PROVIDER_ID,
      code: 'heygen_not_configured',
    });
  }
  const query = new URLSearchParams({ language, limit: String(limit) });

  const { ok, status, payload } = await requestJson(
    `${credentials.baseUrl}/v1/audio/voices?${query.toString()}`,
    {
      method: 'GET',
      headers: authHeaders(credentials),
      provider: HEYGEN_PROVIDER_ID,
      label: 'HeyGen',
      timeoutMs,
    },
  );

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) ||
        (unauthorized(status)
          ? 'HeyGen rejected the API key. Check HEYGEN_API_KEY in Settings → Environment variables.'
          : `HeyGen voice list failed (HTTP ${status}).`),
      {
        provider: HEYGEN_PROVIDER_ID,
        status,
        code: unauthorized(status) ? 'heygen_unauthorized' : 'heygen_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  const list = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.data?.voices)
      ? payload.data.voices
      : Array.isArray(payload?.voices)
        ? payload.voices
        : [];

  return list.slice(0, limit).map((voice) => ({
    voiceId: voice.voice_id || voice.voiceId || null,
    name: voice.name || voice.voice_name || 'Voice',
    gender: voice.gender || null,
    language: voice.language || null,
    previewAudio: voice.preview_audio || voice.previewAudio || null,
  })).filter((voice) => voice.voiceId);
}
