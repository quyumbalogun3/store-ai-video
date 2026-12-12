/**
 * Google Veo image-to-video client (server-side only).
 *
 * Veo 3 Fast is served by Vertex AI on Google Cloud:
 *   model: veo-3.0-fast-generate-001
 *   POST {base}/projects/{project}/locations/{location}/publishers/google/models/{model}:predictLongRunning
 *   POST {base}/{operationName}:fetchPredictOperation
 *   auth: OAuth2 bearer token (service-account JWT -> access token)
 *
 * Credentials come from the environment only:
 *   GOOGLE_SERVICE_ACCOUNT_JSON  full service-account JSON (client_email + private_key)
 *   GOOGLE_CLOUD_PROJECT         project id (falls back to project_id in the JSON)
 *   GOOGLE_CLOUD_LOCATION        default us-central1
 *   GOOGLE_ACCESS_TOKEN          optional short-lived token for local testing
 *
 * Veo renders 4, 6 or 8 second clips — never 5 or 10 — so the studio refuses a
 * duration Google cannot produce instead of trimming the customer's order.
 */
import crypto from 'node:crypto';
import { ProviderError, clampProgress, imageParts, jsonHeaders, providerMessage, requestJson } from './base.js';

export const GOOGLE_PROVIDER_ID = 'google';
export const GOOGLE_PROVIDER_NAME = 'Google Vertex AI';
export const GOOGLE_VEO_MODEL_ID = 'veo-3.0-fast-generate-001';
export const GOOGLE_DEFAULT_LOCATION = 'us-central1';
export const GOOGLE_REQUIRED_ENV = ['GOOGLE_SERVICE_ACCOUNT_JSON', 'GOOGLE_CLOUD_PROJECT'];
export const GOOGLE_OPTIONAL_ENV = ['GOOGLE_CLOUD_LOCATION', 'GOOGLE_ACCESS_TOKEN'];

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

const tokenCache = new Map();

export function googleCredentials() {
  const accessToken = (process.env.GOOGLE_ACCESS_TOKEN || '').trim();
  const rawJson = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();

  let serviceAccount = null;
  let parseError = null;
  if (rawJson) {
    try {
      serviceAccount = JSON.parse(rawJson);
    } catch {
      parseError = 'GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON.';
    }
  }

  const hasSigner = Boolean(serviceAccount?.client_email && serviceAccount?.private_key);
  const project = (process.env.GOOGLE_CLOUD_PROJECT || serviceAccount?.project_id || '').trim();
  const location = (process.env.GOOGLE_CLOUD_LOCATION || GOOGLE_DEFAULT_LOCATION).trim();

  return {
    accessToken,
    serviceAccount,
    project,
    location,
    parseError,
    hasSigner,
    configured: Boolean(project) && (Boolean(accessToken) || hasSigner),
    keySource: accessToken ? 'GOOGLE_ACCESS_TOKEN' : hasSigner ? 'GOOGLE_SERVICE_ACCOUNT_JSON' : null,
    baseUrl: `https://${location}-aiplatform.googleapis.com/v1`,
  };
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

/** Exchanges a service-account assertion for an OAuth2 access token (cached). */
export async function googleAccessToken(credentials, { timeoutMs = 30_000 } = {}) {
  if (credentials?.accessToken) return credentials.accessToken;

  const account = credentials?.serviceAccount;
  if (!account?.client_email || !account?.private_key) {
    throw new ProviderError(
      'Google credentials are incomplete. Add GOOGLE_SERVICE_ACCOUNT_JSON (with client_email and private_key) and GOOGLE_CLOUD_PROJECT on the server.',
      { provider: GOOGLE_PROVIDER_ID, code: 'google_not_configured' },
    );
  }

  const cacheKey = `${account.client_email}:${credentials.project}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const issuedAt = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: CLOUD_PLATFORM_SCOPE,
      aud: TOKEN_URL,
      iat: issuedAt,
      exp: issuedAt + 3600,
    }),
  );

  let assertion;
  try {
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    assertion = `${header}.${claims}.${signer.sign(account.private_key).toString('base64url')}`;
  } catch (error) {
    throw new ProviderError(
      'GOOGLE_SERVICE_ACCOUNT_JSON contains a private key Google cannot use. Paste the full JSON key file again.',
      { provider: GOOGLE_PROVIDER_ID, code: 'google_bad_private_key', cause: error },
    );
  }

  const { ok, status, payload } = await requestJson(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
    provider: GOOGLE_PROVIDER_ID,
    label: 'Google authentication',
    timeoutMs,
  });

  if (!ok || !payload?.access_token) {
    throw new ProviderError(
      providerMessage(payload) || `Google refused the service account (HTTP ${status}).`,
      {
        provider: GOOGLE_PROVIDER_ID,
        status,
        code: status === 400 || status === 401 || status === 403 ? 'google_unauthorized' : 'google_auth_failed',
      },
    );
  }

  tokenCache.set(cacheKey, {
    token: payload.access_token,
    expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000,
  });
  return payload.access_token;
}

function operationUrl(credentials) {
  return `${credentials.baseUrl}/projects/${credentials.project}/locations/${credentials.location}/publishers/google/models/${GOOGLE_VEO_MODEL_ID}`;
}

export async function createVeoJob({
  credentials,
  promptText,
  image,
  durationSeconds,
  aspectRatio,
  timeoutMs = 60_000,
}) {
  if (!credentials?.configured) {
    throw new ProviderError('Google Veo is not configured on the server.', {
      provider: GOOGLE_PROVIDER_ID,
      code: 'google_not_configured',
    });
  }
  const parts = image?.base64 ? image : imageParts(image?.dataUrl);
  if (!parts) {
    throw new ProviderError('Google needs a PNG, JPG or WebP source image.', {
      provider: GOOGLE_PROVIDER_ID,
      code: 'google_invalid_image',
    });
  }

  const accessToken = await googleAccessToken(credentials);
  const body = {
    instances: [
      {
        prompt: promptText,
        image: { bytesBase64Encoded: parts.base64, mimeType: parts.mimeType },
      },
    ],
    parameters: {
      aspectRatio,
      durationSeconds,
      /* Vertex requires 1080p to be paired with an 8 second clip. */
      resolution: durationSeconds >= 8 ? '1080p' : '720p',
      sampleCount: 1,
      personGeneration: 'allow_adult',
      generateAudio: false,
    },
  };

  const { ok, status, payload } = await requestJson(`${operationUrl(credentials)}:predictLongRunning`, {
    method: 'POST',
    headers: jsonHeaders({ Authorization: `Bearer ${accessToken}` }),
    body: JSON.stringify(body),
    provider: GOOGLE_PROVIDER_ID,
    label: 'Google Veo',
    timeoutMs,
  });

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) || `Google rejected the job (HTTP ${status}).`,
      {
        provider: GOOGLE_PROVIDER_ID,
        status,
        code: status === 401 || status === 403 ? 'google_unauthorized' : 'google_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  const operationName = payload?.name;
  if (!operationName || typeof operationName !== 'string') {
    throw new ProviderError('Google accepted the request but returned no operation name.', {
      provider: GOOGLE_PROVIDER_ID,
      status,
      code: 'google_missing_operation',
    });
  }

  return { providerTaskId: operationName, raw: payload };
}

export async function fetchVeoOperation({ credentials, operationName, timeoutMs = 30_000 }) {
  if (!credentials?.configured) {
    throw new ProviderError('Google Veo is not configured on the server.', {
      provider: GOOGLE_PROVIDER_ID,
      code: 'google_not_configured',
    });
  }
  const accessToken = await googleAccessToken(credentials);
  const { ok, status, payload } = await requestJson(`${credentials.baseUrl}/${operationName}:fetchPredictOperation`, {
    method: 'POST',
    headers: jsonHeaders({ Authorization: `Bearer ${accessToken}` }),
    body: JSON.stringify({ operationName }),
    provider: GOOGLE_PROVIDER_ID,
    label: 'Google Veo',
    timeoutMs,
  });

  if (!ok) {
    throw new ProviderError(
      providerMessage(payload) || `Google status check failed (HTTP ${status}).`,
      {
        provider: GOOGLE_PROVIDER_ID,
        status,
        code: status === 404 ? 'google_operation_not_found' : 'google_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  return { operation: payload, normalized: normalizeVeoOperation(payload) };
}

/**
 * Maps a Vertex long-running operation onto our status vocabulary.
 * `completed` is only returned with a real video payload; a Google Cloud
 * Storage URI is reported as needing a bucket instead of being handed to the
 * browser as if it were playable.
 */
export function normalizeVeoOperation(operation) {
  if (!operation || typeof operation !== 'object') {
    return { status: 'queued', providerStatus: 'UNKNOWN', videoUrl: null, failure: null, progress: null };
  }

  if (operation.error) {
    return {
      status: 'failed',
      providerStatus: 'FAILED',
      videoUrl: null,
      failure: operation.error.message || 'Google could not render this job.',
      progress: null,
    };
  }

  const metadata = operation.metadata || {};
  const progress = clampProgress(
    Number.isFinite(metadata.progressPercent) ? metadata.progressPercent / 100 : null,
  );

  if (!operation.done) {
    return { status: 'processing', providerStatus: 'RUNNING', videoUrl: null, failure: null, progress };
  }

  const response = operation.response || {};
  const filtered = Number(response.raiMediaFilteredCount || 0);
  if (filtered > 0) {
    const reasons = Array.isArray(response.raiMediaFilteredReasons)
      ? response.raiMediaFilteredReasons.filter(Boolean).join(' ')
      : '';
    return {
      status: 'failed',
      providerStatus: 'FILTERED',
      videoUrl: null,
      failure: `Google filtered this render (${reasons || 'responsible AI policy'}).`,
      progress: 1,
    };
  }

  const videos = Array.isArray(response.videos) ? response.videos : [];
  const first = videos[0] || {};
  if (first.bytesBase64Encoded) {
    return {
      status: 'completed',
      providerStatus: 'SUCCEEDED',
      videoUrl: null,
      videoBase64: first.bytesBase64Encoded,
      videoMimeType: first.mimeType || 'video/mp4',
      failure: null,
      progress: 1,
    };
  }
  if (typeof first.gcsUri === 'string' && /^https?:\/\//.test(first.gcsUri)) {
    return {
      status: 'completed',
      providerStatus: 'SUCCEEDED',
      videoUrl: first.gcsUri,
      failure: null,
      progress: 1,
    };
  }
  if (typeof first.gcsUri === 'string' && first.gcsUri.startsWith('gs://')) {
    return {
      status: 'failed',
      providerStatus: 'SUCCEEDED',
      videoUrl: null,
      failure:
        'Google stored this render in Cloud Storage (' +
        first.gcsUri +
        '). Configure a public output bucket so the clip can be served to the customer.',
      progress: 1,
    };
  }

  return {
    status: 'failed',
    providerStatus: 'SUCCEEDED',
    videoUrl: null,
    failure: 'Google reported success but returned no video file.',
    progress: 1,
  };
}
