/**
 * OpenAI Images API — AI avatar image generation for the Advertising Maker
 * "Create Your Presenter" step (server-side only).
 *
 *   POST {base}/v1/images/generations -> { data: [ { b64_json | url } ] }
 *   auth: Authorization: Bearer <OPENAI_API_KEY>
 *
 * The adapter never returns a credential — only configuration facts or a
 * generated image buffer. When OPENAI_API_KEY is missing the provider is
 * reported as "not connected" and no image is ever invented.
 *
 * Credentials come from the environment only:
 *   OPENAI_API_KEY         required
 *   OPENAI_API_BASE_URL    optional, defaults to https://api.openai.com
 *   OPENAI_IMAGE_MODEL     optional, defaults to gpt-image-1
 */
import { ProviderError, jsonHeaders, providerMessage, requestJson } from './base.js';

export const AVATAR_PROVIDER_ID = 'openai-images';
export const AVATAR_PROVIDER_NAME = 'OpenAI Images';
export const AVATAR_MODEL_ID = 'gpt-image-1';
export const AVATAR_DEFAULT_BASE_URL = 'https://api.openai.com';
export const AVATAR_REQUIRED_ENV = ['OPENAI_API_KEY'];
export const AVATAR_OPTIONAL_ENV = ['OPENAI_API_BASE_URL', 'OPENAI_IMAGE_MODEL'];

export const AVATAR_SIZE = '1024x1024';

export const AVATAR_APPEARANCE_MIN = 4;
export const AVATAR_APPEARANCE_MAX = 400;
export const AVATAR_DETAIL_MAX = 240;

export function avatarImageCredentials() {
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  const baseUrl = (process.env.OPENAI_API_BASE_URL || AVATAR_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = (process.env.OPENAI_IMAGE_MODEL || AVATAR_MODEL_ID).trim() || AVATAR_MODEL_ID;
  return {
    apiKey,
    configured: Boolean(apiKey),
    keySource: apiKey ? 'OPENAI_API_KEY' : null,
    baseUrl,
    model,
  };
}

/* Safely describe the connection status to the browser (never the key). */
export function avatarGenerationStatus() {
  const credentials = avatarImageCredentials();
  const missingEnv = credentials.configured ? [] : [...AVATAR_REQUIRED_ENV];
  const message = credentials.configured
    ? 'The AI avatar image provider is connected. Images are generated only after the provider really answers.'
    : 'Provider not connected: add OPENAI_API_KEY in Settings → Environment variables to generate AI avatars. No image is generated until then.';

  return {
    providerId: AVATAR_PROVIDER_ID,
    providerName: AVATAR_PROVIDER_NAME,
    providerModel: credentials.model,
    configured: credentials.configured,
    ready: credentials.configured,
    keySource: credentials.keySource,
    requiredEnv: AVATAR_REQUIRED_ENV,
    optionalEnv: AVATAR_OPTIONAL_ENV,
    missingEnv,
    message,
  };
}

function field(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

/** Compose the avatar prompt from the four descriptive fields. */
export function buildAvatarPrompt({ appearance, clothing, background, presentationStyle } = {}) {
  const look = field(appearance, AVATAR_APPEARANCE_MAX);
  const outfit = field(clothing, AVATAR_DETAIL_MAX);
  const scene = field(background, AVATAR_DETAIL_MAX);
  const style = field(presentationStyle, AVATAR_DETAIL_MAX);

  const parts = [
    'A realistic, high-quality, front-facing portrait photograph of a single presenter for a talking-avatar video.',
    `Appearance: ${look}.`,
  ];
  if (outfit) parts.push(`Clothing: ${outfit}.`);
  if (scene) parts.push(`Background: ${scene}.`);
  if (style) parts.push(`Presentation style: ${style}.`);
  parts.push('Only one person, clear natural lighting, sharp facial detail, no text, no watermark, no logos.');
  return parts.join(' ');
}

/**
 * Generate a single avatar image through the real OpenAI Images API.
 * Returns { buffer, mimeType, providerModel, prompt } or throws ProviderError.
 */
export async function generateAvatarImage({
  credentials,
  prompt,
  size = AVATAR_SIZE,
  timeoutMs = 120_000,
}) {
  if (!credentials?.configured) {
    throw new ProviderError('The AI avatar image provider is not configured on the server.', {
      provider: AVATAR_PROVIDER_ID,
      code: 'avatar_provider_not_configured',
    });
  }
  const text = String(prompt || '').trim();
  if (!text) {
    throw new ProviderError('Describe the avatar you want before generating an image.', {
      provider: AVATAR_PROVIDER_ID,
      code: 'avatar_prompt_required',
    });
  }

  const { ok, status, payload } = await requestJson(`${credentials.baseUrl}/v1/images/generations`, {
    method: 'POST',
    headers: jsonHeaders({ authorization: `Bearer ${credentials.apiKey}` }),
    body: JSON.stringify({ model: credentials.model, prompt: text, size, n: 1 }),
    provider: AVATAR_PROVIDER_ID,
    label: 'OpenAI Images',
    timeoutMs,
  });

  if (!ok) {
    const unauthorized = status === 401 || status === 403;
    throw new ProviderError(
      providerMessage(payload) ||
        (unauthorized
          ? 'OpenAI Images rejected the API key. Check OPENAI_API_KEY in Settings → Environment variables.'
          : `OpenAI Images rejected the request (HTTP ${status}).`),
      {
        provider: AVATAR_PROVIDER_ID,
        status,
        code: unauthorized ? 'avatar_provider_unauthorized' : 'avatar_provider_request_failed',
        retryable: status === 429 || status >= 500,
      },
    );
  }

  const first = Array.isArray(payload?.data) ? payload.data[0] : null;
  if (!first) {
    throw new ProviderError('OpenAI Images accepted the request but returned no image.', {
      provider: AVATAR_PROVIDER_ID,
      status,
      code: 'avatar_provider_empty_response',
    });
  }

  let buffer = null;
  let mimeType = 'image/png';
  if (typeof first.b64_json === 'string' && first.b64_json.trim()) {
    buffer = Buffer.from(first.b64_json.trim(), 'base64');
  } else if (typeof first.url === 'string' && /^https?:\/\//i.test(first.url)) {
    const response = await fetch(first.url, { signal: AbortSignal.timeout(Math.min(timeoutMs, 30_000)) });
    if (!response.ok) {
      throw new ProviderError(`Could not download the generated avatar image (HTTP ${response.status}).`, {
        provider: AVATAR_PROVIDER_ID,
        status: response.status,
        code: 'avatar_provider_download_failed',
      });
    }
    mimeType = response.headers.get('content-type') || 'image/png';
    buffer = Buffer.from(await response.arrayBuffer());
  }

  if (!buffer || !buffer.length) {
    throw new ProviderError('OpenAI Images returned no usable image data.', {
      provider: AVATAR_PROVIDER_ID,
      status,
      code: 'avatar_provider_empty_response',
    });
  }

  return { buffer, mimeType, providerModel: credentials.model, prompt: text };
}
