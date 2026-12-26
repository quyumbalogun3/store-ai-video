/* HeyGen Avatar 6 Turbo 1080p adapter (Phase 1 preparation).
 *
 * Official Model API contract (verified against developers.heygen.com):
 *   submit: POST https://api.heygen.com/v3/models/avatars
 *     { model: "heygen-avatar-6-turbo",
 *       reference_images: [{ type: "url" | "asset_id" | "base64", ... }],
 *       audio: { type: "url" | "asset_id" | "base64", ... },
 *       resolution: "1080p",
 *       motion_prompt: "<= 1200 chars" (optional),
 *       motion_expressiveness: "default" | "less" }
 *   status: GET https://api.heygen.com/v3/models/videos/{video_id}
 *     data.status: pending | processing | completed | failed | cancelled
 *     data.video_url (signed MP4 link), data.duration, failure_code/message
 *
 * PHASE 1 RULE: this build must not call the real HeyGen API, must not read or
 * request a live key, and must not produce pretend videos. The live transport
 * is deliberately disabled below. `mode: "mock"` is only for the test suite
 * and is never selected by environment variables or API endpoints.
 */

import { randomUUID } from 'node:crypto';

export const HEYGEN_AVATAR_PROVIDER_ID = 'heygen-avatar-6';
export const HEYGEN_AVATAR_PROVIDER_NAME = 'HeyGen';
export const HEYGEN_AVATAR_MODEL = 'heygen-avatar-6-turbo';
export const HEYGEN_AVATAR_MODEL_NAME = 'HeyGen Avatar 6 Turbo 1080p';
export const HEYGEN_AVATAR_RESOLUTION = '1080p';
export const HEYGEN_AVATAR_SUBMIT_ENDPOINT = '/v3/models/avatars';
export const HEYGEN_AVATAR_STATUS_ENDPOINT = '/v3/models/videos/:id';
export const HEYGEN_AVATAR_MAX_MOTION_PROMPT = 1200;
export const HEYGEN_AVATAR_EXPRESSIVENESS = ['default', 'less'];

/* Hard safety gate for this Phase 1 build. Flipping this alone is NOT enough
 * for Phase 2: the live HTTP implementation must also be reviewed and tested
 * with real credentials before it is enabled. */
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
  const message = LIVE_TRANSPORT_ENABLED
    ? 'HeyGen Avatar 6 Turbo is configured.'
    : 'Provider not connected — Full-Body Presenter Phase 1 is preparation only. Live HeyGen Avatar 6 Turbo generation is disabled in this build, so no video request will be sent.';
  return {
    id: HEYGEN_AVATAR_PROVIDER_ID,
    providerName: HEYGEN_AVATAR_PROVIDER_NAME,
    model: HEYGEN_AVATAR_MODEL,
    modelName: HEYGEN_AVATAR_MODEL_NAME,
    resolution: HEYGEN_AVATAR_RESOLUTION,
    submitEndpoint: HEYGEN_AVATAR_SUBMIT_ENDPOINT,
    statusEndpoint: HEYGEN_AVATAR_STATUS_ENDPOINT,
    connected: false,
    liveEnabled: false,
    configured: keyPresent,
    ready: false,
    phase: 1,
    keyPresent,
    missingEnv: LIVE_TRANSPORT_ENABLED || keyPresent ? [] : ['HEYGEN_API_KEY'],
    message,
  };
}

/**
 * Pure request-shape builder for the official Model API. Kept side-effect free
 * so Phase 2 can reuse it and tests can assert the exact fields. It is NOT
 * called by any live code path in Phase 1.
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

/** Normalize the Model API result payload without exposing provider URLs. */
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
    result.failureCode = data.failure_code || (status === 'cancelled' ? 'generation_cancelled' : 'generation_failed');
    result.failure = data.failure_message || 'The provider did not complete the video.';
  }
  return result;
}

/**
 * Creates an isolated adapter. Produced and documented modes:
 *   - "disabled" (default in this app): throws Provider not connected.
 *   - "mock": test-only deterministic responses; never enabled via runtime env.
 * Real transport stays unreachable in Phase 1 even if an env key exists.
 */
export function createHeyGenAvatarAdapter({ mode = 'disabled', mockFixtures = null } = {}) {
  const isMock = mode === 'mock';
  const status = avatarProviderStatus({});
  const notConnected = () => {
    throw new HeyGenAvatarNotConnectedError(status.message, {
      missingEnv: status.missingEnv,
    });
  };

  return {
    id: HEYGEN_AVATAR_PROVIDER_ID,
    providerName: HEYGEN_AVATAR_PROVIDER_NAME,
    model: HEYGEN_AVATAR_MODEL,
    resolution: HEYGEN_AVATAR_RESOLUTION,
    mode: isMock ? 'mock' : 'disabled',
    isMock,
    live: false,

    async submit() {
      if (isMock) {
        return {
          providerJobId: `mock-heygen-${randomUUID()}`,
          providerStatus: 'processing',
          mock: true,
        };
      }
      return notConnected();
    },

    async fetchStatus() {
      if (isMock) {
        return { providerStatus: 'processing', mock: true };
      }
      return notConnected();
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
