/**
 * WaveSpeed AI — InfiniteTalk Fast adapter (server-side only).
 *
 * Verified against the official WaveSpeed API documentation:
 *
 *   POST {base}/wavespeed-ai/infinitetalk-fast
 *     Authorization: Bearer WAVESPEED_API_KEY
 *     { "image": "<url or data URI>", "audio": "<url or data URI>",
 *       "prompt": "optional", "seed": 0, "resolution": "480p|720p" }
 *
 *   GET {base}/predictions/{task_id}/result
 *     Authorization: Bearer WAVESPEED_API_KEY
 *     -> { data: { id, status, outputs: [videoUrl], error } }
 *
 * Limits confirmed in the docs: the audio input may be up to 600 seconds,
 * billing is $0.015 per rendered second with a 3-second minimum, and rendering
 * takes roughly 10–30 seconds of wall time per second of video in a SINGLE
 * generation (a 600 s clip is one long render, not stitched clips).
 *
 * The response shape is read defensively so both the documented envelope
 * (`data.id`, `data.status`, `data.outputs`) and a flat payload are understood.
 * Nothing here invents a task id or a video URL.
 */
import { ProviderError, jsonHeaders, providerMessage, readJson } from './base.js';

export const INFINITETALK_PROVIDER_ID = 'wavespeed';
export const INFINITETALK_PROVIDER_NAME = 'WaveSpeed AI';
export const INFINITETALK_MODEL_ID = 'wavespeed-ai/infinitetalk-fast';
export const INFINITETALK_REQUIRED_ENV = ['WAVESPEED_API_KEY'];
export const INFINITETALK_OPTIONAL_ENV = ['WAVESPEED_API_BASE_URL', 'PUBLIC_BASE_URL'];
export const INFINITETALK_MAX_SECONDS = 600;
export const INFINITETALK_MIN_BILLED_SECONDS = 3;
export const INFINITETALK_USD_PER_SECOND = 0.015;

export const INFINITETALK_MISSING_ENV_MESSAGE =
  'InfiniteTalk Fast is not connected yet. Add WAVESPEED_API_KEY in Settings → Environment variables.';

export function infiniteTalkCredentials(env = process.env) {
  const apiKey = String(env.WAVESPEED_API_KEY || '').trim();
  return {
    apiKey,
    configured: Boolean(apiKey),
    baseUrl: String(env.WAVESPEED_API_BASE_URL || 'https://api.wavespeed.ai/api/v3').replace(/\/+$/, ''),
  };
}

export function infiniteTalkStatus(env = process.env) {
  const credentials = infiniteTalkCredentials(env);
  return {
    providerId: INFINITETALK_PROVIDER_ID,
    providerName: INFINITETALK_PROVIDER_NAME,
    modelId: INFINITETALK_MODEL_ID,
    connected: credentials.configured,
    missingEnv: credentials.configured ? [] : ['WAVESPEED_API_KEY'],
    message: credentials.configured
      ? `${INFINITETALK_PROVIDER_NAME} is connected for InfiniteTalk Fast renders.`
      : INFINITETALK_MISSING_ENV_MESSAGE,
    maxDurationSeconds: INFINITETALK_MAX_SECONDS,
    minBilledSeconds: INFINITETALK_MIN_BILLED_SECONDS,
    usdPerSecond: INFINITETALK_USD_PER_SECOND,
  };
}

/** Maps WaveSpeed's status strings to the studio's honest job statuses. */
export function normalizeWaveSpeedStatus(rawStatus) {
  const value = String(rawStatus || '').toLowerCase();
  if (['completed', 'succeeded', 'success'].includes(value)) return 'completed';
  if (['failed', 'error', 'cancelled', 'canceled', 'timeout', 'timed_out'].includes(value)) return 'failed';
  if (['processing', 'running', 'in_progress'].includes(value)) return 'processing';
  if (['created', 'pending', 'queued', 'starting'].includes(value)) return 'queued';
  return null;
}

function unwrap(payload) {
  if (!payload || typeof payload !== 'object') return {};
  return payload.data && typeof payload.data === 'object' ? payload.data : payload;
}

/**
 * Submits one InfiniteTalk Fast render. Returns the provider task id only when
 * WaveSpeed really accepted the job.
 */
export async function submitInfiniteTalk(
  { image, audio, prompt = '', seed = undefined, resolution = undefined, env = process.env, fetchImpl = fetch },
) {
  const credentials = infiniteTalkCredentials(env);
  if (!credentials.configured) {
    throw new ProviderError(INFINITETALK_MISSING_ENV_MESSAGE, {
      provider: INFINITETALK_PROVIDER_ID,
      code: 'provider_not_connected',
      status: 503,
    });
  }
  if (!image || !audio) {
    throw new ProviderError('InfiniteTalk Fast needs both an image and a generated audio track.', {
      provider: INFINITETALK_PROVIDER_ID,
      code: 'missing_inputs',
      status: 400,
    });
  }

  const body = { image, audio };
  if (typeof prompt === 'string' && prompt.trim()) body.prompt = prompt.trim().slice(0, 1200);

  const url = `${credentials.baseUrl}/${INFINITETALK_MODEL_ID}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: jsonHeaders({ Authorization: `Bearer ${credentials.apiKey}` }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  } catch (error) {
    throw new ProviderError(
      error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? `${INFINITETALK_PROVIDER_NAME} did not respond in time. The job was not submitted and the customer is refunded.`
        : `Could not reach ${INFINITETALK_PROVIDER_NAME}. The job was not submitted and the customer is refunded.`,
      { provider: INFINITETALK_PROVIDER_ID, code: 'wavespeed_unreachable', retryable: true, cause: error },
    );
  }
  const payload = await readJson(response);

  if (!response.ok) {
    const detail = providerMessage(payload) || '';
    if (response.status === 401 || response.status === 403) {
      throw new ProviderError(
        `${INFINITETALK_PROVIDER_NAME} rejected the API key. Check WAVESPEED_API_KEY in Settings.`,
        { provider: INFINITETALK_PROVIDER_ID, code: 'wavespeed_unauthorized', status: 502 },
      );
    }
    if (response.status === 429) {
      throw new ProviderError(
        `${INFINITETALK_PROVIDER_NAME} rate-limited the request or the account is out of credit. Try again shortly.`,
        { provider: INFINITETALK_PROVIDER_ID, code: 'wavespeed_rate_limited', status: 502, retryable: true },
      );
    }
    throw new ProviderError(
      `${INFINITETALK_PROVIDER_NAME} refused the job${detail ? `: ${detail}` : '.'}`,
      { provider: INFINITETALK_PROVIDER_ID, code: 'wavespeed_submit_failed', status: 502 },
    );
  }

  const data = unwrap(payload);
  const taskId = data.id || data.taskId || data.prediction_id || payload?.id;
  if (!taskId) {
    throw new ProviderError(
      `${INFINITETALK_PROVIDER_NAME} replied without a task id, so the job is not confirmed.`,
      { provider: INFINITETALK_PROVIDER_ID, code: 'wavespeed_no_task_id', status: 502 },
    );
  }

  return {
    providerTaskId: String(taskId),
    providerStatus: data.status ? String(data.status) : 'created',
    providerId: INFINITETALK_PROVIDER_ID,
    providerName: INFINITETALK_PROVIDER_NAME,
    providerModel: INFINITETALK_MODEL_ID,
    status: normalizeWaveSpeedStatus(data.status) || 'queued',
  };
}

/** Polls one WaveSpeed prediction. Never invents progress or a video URL. */
export async function fetchInfiniteTalkResult({ taskId, env = process.env, fetchImpl = fetch }) {
  const credentials = infiniteTalkCredentials(env);
  if (!credentials.configured) {
    throw new ProviderError(INFINITETALK_MISSING_ENV_MESSAGE, {
      provider: INFINITETALK_PROVIDER_ID,
      code: 'provider_not_connected',
      status: 503,
    });
  }
  const url = `${credentials.baseUrl}/predictions/${encodeURIComponent(taskId)}/result`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${credentials.apiKey}` },
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    throw new ProviderError(`Could not reach ${INFINITETALK_PROVIDER_NAME} to check this job.`, {
      provider: INFINITETALK_PROVIDER_ID,
      code: 'wavespeed_unreachable',
      retryable: true,
      cause: error,
    });
  }
  const payload = await readJson(response);
  if (!response.ok) {
    const detail = providerMessage(payload) || '';
    throw new ProviderError(
      `${INFINITETALK_PROVIDER_NAME} could not report this job${detail ? `: ${detail}` : '.'}`,
      { provider: INFINITETALK_PROVIDER_ID, code: 'wavespeed_poll_failed', retryable: response.status >= 500 },
    );
  }

  const data = unwrap(payload);
  const status = normalizeWaveSpeedStatus(data.status);
  const outputs = Array.isArray(data.outputs) ? data.outputs : [];
  const videoUrl = outputs.find((item) => typeof item === 'string' && /^https?:\/\//i.test(item)) || null;
  const error = data.error || data.failure || data.message || null;
  const rawProgress = Number(data.progress);

  return {
    status: status || 'processing',
    providerStatus: data.status ? String(data.status) : null,
    progress: Number.isFinite(rawProgress)
      ? Math.max(0, Math.min(100, Math.round(rawProgress <= 1 ? rawProgress * 100 : rawProgress)))
      : null,
    videoUrl: status === 'completed' ? videoUrl : null,
    failure: status === 'failed' ? String(error || `${INFINITETALK_PROVIDER_NAME} could not render this job.`) : null,
  };
}
