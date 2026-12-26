/**
 * Read-only HeyGen credential verification.
 *
 * Calls only GET https://api.heygen.com/v3/users/me with the saved
 * HEYGEN_API_KEY in the X-Api-Key header. The upstream response body is
 * discarded without being parsed, logged or returned. The browser receives
 * only an `authenticated` boolean and a safe message.
 */

export const HEYGEN_USER_ME_ENDPOINT = 'https://api.heygen.com/v3/users/me';

function result(httpStatus, authenticated, message) {
  return {
    httpStatus,
    body: { authenticated, message },
  };
}

async function discardResponseBody(response) {
  try {
    if (response?.body && typeof response.body.cancel === 'function') {
      await response.body.cancel();
    }
  } catch {
    /* Never inspect, log or expose the provider response body. */
  }
}

export async function checkHeyGenAuthentication({
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
} = {}) {
  const apiKey = String(env?.HEYGEN_API_KEY || '').trim();
  if (!apiKey) {
    return result(503, false, 'HeyGen API key is not configured on the server.');
  }

  let response;
  try {
    response = await fetchImpl(HEYGEN_USER_ME_ENDPOINT, {
      method: 'GET',
      headers: {
        'X-Api-Key': apiKey,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      return result(504, false, 'HeyGen authentication check timed out.');
    }
    return result(502, false, 'Unable to reach HeyGen to check authentication.');
  }

  await discardResponseBody(response);

  if (response.status === 200) {
    return result(200, true, 'HeyGen authentication succeeded.');
  }
  if (response.status === 401 || response.status === 403) {
    return result(502, false, 'HeyGen rejected the API key. Check that it is valid and has account:read access.');
  }
  if (response.status === 429) {
    return result(503, false, 'HeyGen is rate-limiting authentication checks. Try again shortly.');
  }
  return result(502, false, 'HeyGen could not verify the API key right now.');
}
