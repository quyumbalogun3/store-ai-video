/* HeyGen Avatar 6 Turbo 1080p adapter (prepared for Phase 2 live integration).
 *
 * Official Model API contract (verified against developers.heygen.com):
 *   submit: POST https://api.heygen.com/v3/models/avatars
 *     { model: "heygen-avatar-6-turbo",
 *       reference_images: [{ type: "url" | "asset_id" | "base64", ... }],
 *       audio: { type: "url" | "asset_id" | "base64", ... },
 *       resolution: "1080p",
 *       motion_prompt: "<= 1200 chars" (optional),
 *       motion_expressiveness: "default" | "less" }
 *     -> 202 { data: { video_id, status: "pending" } }
 *   status: GET https://api.heygen.com/v3/models/videos/{video_id}
 *     data.status: pending | processing | completed | failed | cancelled
 *     data.video_url (signed MP4 link), data.duration, failure_code/message
 *
 * SAFETY RULE: LIVE_TRANSPORT_ENABLED must remain false in this phase. The live
 * transport below is written, but unreachable through the app until the gate is
 * deliberately enabled after review and real-credential testing. `mode: "mock"`
 * is only for the test suite and is never selected by environment variables or
 * API endpoints.
 */

import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { ProviderError, readJson } from './base.js';

export const HEYGEN_AVATAR_PROVIDER_ID = 'heygen-avatar-6';
export const HEYGEN_AVATAR_PROVIDER_NAME = 'HeyGen';
export const HEYGEN_AVATAR_MODEL = 'heygen-avatar-6-turbo';
export const HEYGEN_AVATAR_MODEL_NAME = 'HeyGen Avatar 6 Turbo 1080p';
export const HEYGEN_AVATAR_RESOLUTION = '1080p';
export const HEYGEN_AVATAR_BASE_URL = 'https://api.heygen.com';
export const HEYGEN_AVATAR_SUBMIT_ENDPOINT = '/v3/models/avatars';
export const HEYGEN_AVATAR_STATUS_ENDPOINT = '/v3/models/videos/:id';
export const HEYGEN_AVATAR_MAX_MOTION_PROMPT = 1200;
export const HEYGEN_AVATAR_EXPRESSIVENESS = ['default', 'less'];
export const HEYGEN_AVATAR_TIMEOUT_MS_DEFAULT = 60_000;
export const HEYGEN_AVATAR_DOWNLOAD_TIMEOUT_MS_DEFAULT = 120_000;
export const HEYGEN_AVATAR_MAX_VIDEO_BYTES = 500 * 1024 * 1024;

/* Hard safety gate for this build. Flipping this alone is NOT enough for live
 * use: the transport below must still be reviewed and live-tested with real
 * credentials before it is enabled. */
const LIVE_TRANSPORT_ENABLED = false;

export class HeyGenAvatarNotConnectedError extends Error {
  constructor(message, { missingEnv = [], code = 'provider_not_connected' } = {}) {
    super(message);
    this.name = 'HeyGenAvatarNotConnectedError';
    this.code = code;
    this.missingEnv = missingEnv;
  }
}

export function avatarProviderStatus(env = process.env) {
  const keyPresent = Boolean(String(env.HEYGEN_API_KEY || '').trim());
  const liveEnabled = LIVE_TRANSPORT_ENABLED && keyPresent;
  let message;
  if (!LIVE_TRANSPORT_ENABLED) {
    message =
      'Provider not connected — Full-Body Presenter Phase 1 is preparation only. Live HeyGen Avatar 6 Turbo generation is disabled in this build, so no video request will be sent.';
  } else if (!keyPresent) {
    message = 'Provider not connected — add HEYGEN_API_KEY in Settings → Environment variables.';
  } else {
    message = 'HeyGen Avatar 6 Turbo is configured.';
  }
  return {
    id: HEYGEN_AVATAR_PROVIDER_ID,
    providerName: HEYGEN_AVATAR_PROVIDER_NAME,
    model: HEYGEN_AVATAR_MODEL,
    modelName: HEYGEN_AVATAR_MODEL_NAME,
    resolution: HEYGEN_AVATAR_RESOLUTION,
    submitEndpoint: HEYGEN_AVATAR_SUBMIT_ENDPOINT,
    statusEndpoint: HEYGEN_AVATAR_STATUS_ENDPOINT,
    connected: liveEnabled,
    liveEnabled,
    configured: keyPresent,
    ready: liveEnabled,
    phase: LIVE_TRANSPORT_ENABLED ? 2 : 1,
    keyPresent,
    missingEnv: keyPresent ? [] : ['HEYGEN_API_KEY'],
    message,
  };
}

/**
 * Pure request-shape builder for the official Model API. Kept side-effect free
 * so the live transport and tests assert the exact fields.
 */
export function buildAvatarRequest({
  image,
  audio,
  motionPrompt = '',
  motionExpressiveness = 'default',
} = {}) {
  const reference = normalizeMediaInput(image, 'reference image');
  const speech = normalizeMediaInput(audio, 'speech audio');
  const prompt = String(motionPrompt || '').trim();
  if (prompt.length > HEYGEN_AVATAR_MAX_MOTION_PROMPT) {
    throw new Error(`motion_prompt exceeds ${HEYGEN_AVATAR_MAX_MOTION_PROMPT} characters`);
  }
  if (!HEYGEN_AVATAR_EXPRESSIVENESS.includes(motionExpressiveness)) {
    throw new Error('motion_expressiveness must be "default" or "less"');
  }
  const body = {
    model: HEYGEN_AVATAR_MODEL,
    reference_images: [reference],
    audio: speech,
    resolution: HEYGEN_AVATAR_RESOLUTION,
    motion_expressiveness: motionExpressiveness,
  };
  if (prompt) body.motion_prompt = prompt;
  return body;
}

function normalizeMediaInput(value, label) {
  const input = typeof value === 'string' ? { type: 'url', url: value } : value;
  if (!input || typeof input !== 'object') throw new Error(`${label} is required`);
  if (input.type === 'url' && typeof input.url === 'string' && input.url) {
    return { type: 'url', url: input.url };
  }
  if (input.type === 'asset_id' && typeof input.assetId === 'string' && input.assetId) {
    return { type: 'asset_id', asset_id: input.assetId };
  }
  if (input.type === 'base64' && typeof input.data === 'string' && input.data && input.mediaType) {
    return { type: 'base64', media_type: input.mediaType, data: input.data };
  }
  throw new Error(`${label} must be a URL, uploaded asset ID or inline base64 media`);
}

function sanitizeProviderCode(value) {
  const code = String(value || '').trim();
  if (!code) return null;
  const cleaned = code.slice(0, 64).replace(/[^A-Za-z0-9_.-]/g, '_');
  return cleaned || null;
}

function safeFailureMessage(failureCode, status) {
  const code = String(failureCode || '').toLowerCase();
  if (status === 'cancelled') {
    return 'HeyGen cancelled the video generation. No charge was captured and any wallet hold was released.';
  }
  if (/credit|quota|balance|insufficient|fund/.test(code)) {
    return 'HeyGen credits are insufficient for this generation. Add credits to your HeyGen account and try again. No charge was captured and any wallet hold was released.';
  }
  return 'HeyGen could not complete the video. No charge was captured and any wallet hold was released.';
}

/** Normalize the Model API result payload. Raw provider messages are not exposed. */
export function parseAvatarStatus(payload) {
  const data = payload?.data ?? payload ?? {};
  const raw = String(data.status || '').toLowerCase();
  const status = ['pending', 'processing', 'completed', 'failed', 'cancelled'].includes(raw) ? raw : 'processing';
  const result = {
    providerJobId: data.video_id || null,
    providerStatus: status,
    durationSeconds: Number.isFinite(Number(data.duration)) ? Number(data.duration) : null,
  };
  if (status === 'completed') result.videoUrl = data.video_url || null;
  if (status === 'failed' || status === 'cancelled') {
    const fallbackCode = status === 'cancelled' ? 'generation_cancelled' : 'generation_failed';
    result.failureCode = sanitizeProviderCode(data.failure_code) || fallbackCode;
    result.failure = safeFailureMessage(result.failureCode, status);
  }
  return result;
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
}

function providerFailureFor(status, payload) {
  const providerCode = sanitizeProviderCode(
    payload?.error?.code || payload?.error?.type || payload?.code || payload?.data?.failure_code,
  );
  if (status === 401 || status === 403) {
    return new ProviderError('HeyGen rejected the API key or permission. Check HEYGEN_API_KEY in Settings.', {
      provider: HEYGEN_AVATAR_PROVIDER_ID,
      code: 'heygen_unauthorized',
      status: 502,
    });
  }
  if (status === 402) {
    return new ProviderError(
      'HeyGen credits are insufficient for this generation. Add credits to your HeyGen account and try again. No wallet charge was made.',
      { provider: HEYGEN_AVATAR_PROVIDER_ID, code: 'heygen_insufficient_credits', status: 402 },
    );
  }
  if (status === 429) {
    return new ProviderError(
      'HeyGen rate-limited the request. Try again shortly. No wallet charge was made.',
      { provider: HEYGEN_AVATAR_PROVIDER_ID, code: 'heygen_rate_limited', status: 503, retryable: true },
    );
  }
  if (status === 404) {
    return new ProviderError('HeyGen could not find that video job.', {
      provider: HEYGEN_AVATAR_PROVIDER_ID,
      code: 'heygen_job_not_found',
      status: 502,
    });
  }
  const suffix = providerCode ? ` (provider code: ${providerCode})` : '';
  return new ProviderError(`HeyGen could not accept or retrieve the video request${suffix}. No wallet charge was made.`, {
    provider: HEYGEN_AVATAR_PROVIDER_ID,
    code: 'heygen_provider_error',
    status: 502,
  });
}

function assertSafeVideoUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || ''));
  } catch {
    throw new ProviderError('HeyGen returned an invalid video download URL.', {
      provider: HEYGEN_AVATAR_PROVIDER_ID,
      code: 'heygen_invalid_video_url',
      status: 502,
    });
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new ProviderError('HeyGen returned an unsupported video download URL.', {
      provider: HEYGEN_AVATAR_PROVIDER_ID,
      code: 'heygen_invalid_video_url',
      status: 502,
    });
  }
  const host = parsed.hostname.toLowerCase();
  const ipVersion = isIP(host);
  const isPrivate =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    (ipVersion === 4 &&
      (/^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^0\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host))) ||
    (ipVersion === 6 && (host === '::1' || /^f[cd]/.test(host) || /^fe80:/.test(host)));
  if (isPrivate) {
    throw new ProviderError('HeyGen returned a restricted video download host.', {
      provider: HEYGEN_AVATAR_PROVIDER_ID,
      code: 'heygen_invalid_video_url',
      status: 502,
    });
  }
  return parsed;
}

/**
 * Server-side HTTP transport for the official Avatar 6 Model API. Exported for
 * unit tests with an injected fetch implementation; the app adapter only
 * instantiates it while LIVE_TRANSPORT_ENABLED is true.
 */
export function createHeyGenAvatarTransport({
  env = process.env,
  fetchImpl = globalThis.fetch,
  baseUrl = null,
  timeoutMs = HEYGEN_AVATAR_TIMEOUT_MS_DEFAULT,
  downloadTimeoutMs = HEYGEN_AVATAR_DOWNLOAD_TIMEOUT_MS_DEFAULT,
} = {}) {
  const apiKey = String(env.HEYGEN_API_KEY || '').trim();
  if (!apiKey) {
    throw new HeyGenAvatarNotConnectedError(
      'Provider not connected — add HEYGEN_API_KEY in Settings → Environment variables.',
      { missingEnv: ['HEYGEN_API_KEY'] },
    );
  }
  if (typeof fetchImpl !== 'function') {
    throw new ProviderError('The server HTTP client is unavailable, so no HeyGen request can be sent.', {
      provider: HEYGEN_AVATAR_PROVIDER_ID,
      code: 'heygen_http_unavailable',
      status: 503,
    });
  }
  const base = String(baseUrl || env.HEYGEN_AVATAR_BASE_URL || HEYGEN_AVATAR_BASE_URL).replace(/\/+$/, '');
  const requestTimeout = positiveInt(env.HEYGEN_AVATAR_TIMEOUT_MS, timeoutMs);
  const downloadTimeout = positiveInt(env.HEYGEN_AVATAR_DOWNLOAD_TIMEOUT_MS, downloadTimeoutMs);

  async function fetchWithTimeout(url, options, ms, { label, timeoutMessage, unreachableMessage }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await fetchImpl(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new ProviderError(timeoutMessage, {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_timeout',
          status: 504,
          retryable: true,
          cause: error,
        });
      }
      throw new ProviderError(unreachableMessage || `Could not reach ${label}.`, {
        provider: HEYGEN_AVATAR_PROVIDER_ID,
        code: 'heygen_unreachable',
        status: 502,
        retryable: true,
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function authHeaders(extra = {}) {
    return {
      Accept: 'application/json',
      'x-api-key': apiKey,
      ...extra,
    };
  }

  return {
    id: HEYGEN_AVATAR_PROVIDER_ID,
    model: HEYGEN_AVATAR_MODEL,
    live: true,

    async submit({ image, audio, motionPrompt, motionExpressiveness = 'default', idempotencyKey = null } = {}) {
      let body;
      try {
        body = buildAvatarRequest({ image, audio, motionPrompt, motionExpressiveness });
      } catch (error) {
        throw new ProviderError('The HeyGen request was incomplete and was not sent. No wallet charge was made.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_invalid_request',
          status: 400,
          cause: error,
        });
      }
      const headers = authHeaders({ 'Content-Type': 'application/json' });
      if (idempotencyKey) headers['Idempotency-Key'] = String(idempotencyKey).slice(0, 160);

      const response = await fetchWithTimeout(
        `${base}${HEYGEN_AVATAR_SUBMIT_ENDPOINT}`,
        { method: 'POST', headers, body: JSON.stringify(body) },
        requestTimeout,
        {
          label: 'HeyGen',
          timeoutMessage: 'HeyGen did not respond in time. No video was confirmed and any wallet hold was released.',
          unreachableMessage: 'Could not reach HeyGen. No video was confirmed and any wallet hold was released.',
        },
      );
      const payload = await readJson(response);
      if (!response.ok) throw providerFailureFor(response.status, payload);

      const parsed = parseAvatarStatus(payload);
      if (!parsed.providerJobId) {
        throw new ProviderError('HeyGen returned an incomplete response without a video id. No wallet charge was made.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_invalid_response',
          status: 502,
        });
      }
      return {
        providerJobId: parsed.providerJobId,
        providerStatus: parsed.providerStatus,
        mock: false,
      };
    },

    async fetchStatus(providerJobId) {
      const id = String(providerJobId || '').trim();
      if (!id || !/^[A-Za-z0-9_.:-]{1,200}$/.test(id)) {
        throw new ProviderError('HeyGen returned an invalid video id.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_invalid_job_id',
          status: 502,
        });
      }
      const endpoint = HEYGEN_AVATAR_STATUS_ENDPOINT.replace(':id', encodeURIComponent(id));
      const response = await fetchWithTimeout(
        `${base}${endpoint}`,
        { method: 'GET', headers: authHeaders() },
        requestTimeout,
        {
          label: 'HeyGen',
          timeoutMessage: 'HeyGen status check timed out. The current wallet hold remains in place until the video is confirmed or released.',
          unreachableMessage: 'Could not reach HeyGen to check the video status. The current wallet hold remains in place.',
        },
      );
      const payload = await readJson(response);
      if (!response.ok) throw providerFailureFor(response.status, payload);

      const parsed = parseAvatarStatus(payload);
      parsed.providerJobId = parsed.providerJobId || id;
      parsed.mock = false;
      if (parsed.providerStatus === 'completed' && !parsed.videoUrl) {
        throw new ProviderError('HeyGen reported completion without a video download URL. No wallet charge was made.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_invalid_response',
          status: 502,
        });
      }
      return parsed;
    },

    /** Download the completed MP4 server-side. No HeyGen API key is sent to the signed URL host. */
    async downloadVideo(videoUrl) {
      const safeUrl = assertSafeVideoUrl(videoUrl);
      const response = await fetchWithTimeout(
        safeUrl,
        { method: 'GET', headers: { Accept: 'video/mp4,*/*' } },
        downloadTimeout,
        {
          label: 'the HeyGen video download',
          timeoutMessage: 'The completed video download timed out. It will be retried; the wallet hold is not captured yet.',
          unreachableMessage: 'The completed video could not be downloaded from HeyGen. It will be retried; the wallet hold is not captured yet.',
        },
      );
      if (!response.ok) {
        throw new ProviderError('HeyGen video download failed. It will be retried; the wallet hold is not captured yet.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_download_failed',
          status: 502,
          retryable: response.status >= 500 || response.status === 429,
        });
      }
      const contentLength = Number(response.headers?.get?.('content-length') || 0);
      if (Number.isFinite(contentLength) && contentLength > HEYGEN_AVATAR_MAX_VIDEO_BYTES) {
        throw new ProviderError('The HeyGen video file is larger than this server can archive safely.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_video_too_large',
          status: 502,
        });
      }
      let buffer;
      try {
        buffer = Buffer.from(await response.arrayBuffer());
      } catch (error) {
        throw new ProviderError('The completed video download was interrupted. It will be retried; the wallet hold is not captured yet.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_download_failed',
          status: 502,
          retryable: true,
          cause: error,
        });
      }
      if (!buffer.length) {
        throw new ProviderError('HeyGen returned an empty video file.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_empty_video',
          status: 502,
        });
      }
      if (buffer.length > HEYGEN_AVATAR_MAX_VIDEO_BYTES) {
        throw new ProviderError('The HeyGen video file is larger than this server can archive safely.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_video_too_large',
          status: 502,
        });
      }
      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      if (contentType && !contentType.startsWith('video/') && !contentType.includes('octet-stream')) {
        throw new ProviderError('HeyGen returned a non-video file for the completed video.', {
          provider: HEYGEN_AVATAR_PROVIDER_ID,
          code: 'heygen_invalid_video_type',
          status: 502,
        });
      }
      return {
        buffer,
        mimeType: contentType.startsWith('video/') ? contentType.split(';')[0].trim() : 'video/mp4',
      };
    },
  };
}

/**
 * Creates an isolated adapter. Modes:
 *   - "disabled" / "auto" (default in this build): throws Provider not connected.
 *   - "live": official transport only when LIVE_TRANSPORT_ENABLED and a key exist.
 *   - "mock": test-only deterministic responses; never enabled via runtime env.
 */
export function createHeyGenAvatarAdapter({
  mode = 'auto',
  mockFixtures = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const isMock = mode === 'mock';
  const status = avatarProviderStatus(env);
  const wantsLive = mode === 'live' || mode === 'auto';
  const isLive = !isMock && wantsLive && status.liveEnabled;
  const notConnected = () => {
    const message = !LIVE_TRANSPORT_ENABLED
      ? status.message
      : String(env.HEYGEN_API_KEY || '').trim()
        ? status.message
        : 'Provider not connected — add HEYGEN_API_KEY in Settings → Environment variables.';
    throw new HeyGenAvatarNotConnectedError(message, {
      missingEnv: status.missingEnv,
    });
  };
  const transport = isLive ? createHeyGenAvatarTransport({ env, fetchImpl }) : null;

  return {
    id: HEYGEN_AVATAR_PROVIDER_ID,
    providerName: HEYGEN_AVATAR_PROVIDER_NAME,
    model: HEYGEN_AVATAR_MODEL,
    resolution: HEYGEN_AVATAR_RESOLUTION,
    mode: isMock ? 'mock' : isLive ? 'live' : 'disabled',
    isMock,
    live: isLive,

    async submit(input = {}) {
      if (isMock) {
        return {
          providerJobId: `mock-heygen-${randomUUID()}`,
          providerStatus: 'processing',
          mock: true,
        };
      }
      if (!isLive) return notConnected();
      return transport.submit(input);
    },

    async fetchStatus(providerJobId) {
      if (isMock) {
        return { providerStatus: 'processing', mock: true };
      }
      if (!isLive) return notConnected();
      return transport.fetchStatus(providerJobId);
    },

    async downloadVideo(videoUrl) {
      if (!isLive) return notConnected();
      return transport.downloadVideo(videoUrl);
    },

    /** Test-only completion helper. Never produces a fake video URL: fixtures
     *  must supply an explicit test buffer, otherwise no video is attached. */
    mockComplete(providerJobId, fixtures = mockFixtures) {
      if (!isMock) throw new Error('mockComplete is only available on the test adapter');
      const result = {
        providerJobId,
        providerStatus: 'completed',
        durationSeconds: Number(fixtures?.durationSeconds) || 12.4,
        mock: true,
      };
      if (fixtures?.videoBuffer && Buffer.isBuffer(fixtures.videoBuffer)) {
        result.videoBuffer = fixtures.videoBuffer;
        result.mimeType = fixtures.mimeType || 'video/mp4';
        result.originalName = fixtures.originalName || 'mock-test-video.mp4';
      }
      return result;
    },

    /** Test-only failure helper for wallet release and failure-state tests. */
    mockFail(providerJobId, { code = 'generation_failed', message = 'The render did not complete.' } = {}) {
      if (!isMock) throw new Error('mockFail is only available on the test adapter');
      return {
        providerJobId,
        providerStatus: 'failed',
        failureCode: code,
        failure: message,
        mock: true,
      };
    },
  };
}
