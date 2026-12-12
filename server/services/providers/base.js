/**
 * Shared plumbing for the official video providers (server-side only).
 *
 * Nothing here is imported by client code, and no function in this module
 * returns a credential — only redacted configuration facts.
 */

export class ProviderError extends Error {
  constructor(message, { provider = 'provider', status = null, code = 'provider_error', retryable = false, cause } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    if (cause) this.cause = cause;
  }
}

/** Pulls a human-readable message out of whatever shape a provider returned. */
export function providerMessage(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidate = payload.error || payload.message || payload.detail || payload.error_msg;
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  if (candidate && typeof candidate === 'object') {
    const nested = candidate.message || candidate.msg || candidate.code;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return null;
}

export async function readJson(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return null;
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 400) };
  }
}

export function clampProgress(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null;
}

/** Splits a data:image/...;base64 URI into provider-ready parts. */
export function imageParts(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
    String(dataUrl || ''),
  );
  if (!match) return null;
  return {
    mimeType: match[1] === 'image/jpg' ? 'image/jpeg' : match[1],
    base64: match[2],
  };
}

/**
 * One JSON request with a hard timeout. Network and timeout failures become
 * ProviderError so callers never mistake "unreachable" for "queued".
 */
export async function requestJson(
  url,
  { method = 'GET', headers = {}, body, provider = 'provider', label = 'The provider', timeoutMs = 60_000, unreachable } = {},
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, { method, headers, body, signal: controller.signal });
  } catch (error) {
    throw new ProviderError(
      error?.name === 'AbortError'
        ? `${label} did not respond in time. The job was not confirmed.`
        : unreachable || `Could not reach ${label}. Check the server network and try again.`,
      { provider, code: `${provider}_unreachable`, retryable: true, cause: error },
    );
  } finally {
    clearTimeout(timer);
  }
  const payload = await readJson(response);
  return { status: response.status, ok: response.ok, payload };
}

export function jsonHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}
