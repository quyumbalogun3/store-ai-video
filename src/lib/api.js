async function request(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    const error = new Error('Cannot reach the Store AI Video server. Check your connection.');
    error.status = 0;
    throw error;
  }

  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: 'Unexpected response from the server.' };
    }
  }

  if (!response.ok) {
    const error = new Error(data.message || 'Something went wrong. Please try again.');
    error.status = response.status;
    error.code = data.error;
    error.data = data;
    throw error;
  }

  return data;
}

export const api = {
  me: () => request('/auth/me'),
  catalog: () => request('/catalog'),
  login: (email, password) => request('/auth/login', { method: 'POST', body: { email, password } }),
  register: (name, email, password) =>
    request('/auth/register', { method: 'POST', body: { name, email, password } }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  generations: () => request('/generations'),
  generation: (id) => request(`/generations/${id}`),
  createGeneration: (payload) => request('/generations', { method: 'POST', body: payload }),
  estimateGeneration: (script) =>
    request('/generations/estimate', { method: 'POST', body: { script } }),
  generateVoice: (payload) => request('/generations/voice', { method: 'POST', body: payload }),
  wallet: () => request('/wallet'),
  topUp: (amountKobo) => request('/wallet/topup', { method: 'POST', body: { amountKobo } }),
  uploadFile: (payload) => request('/files', { method: 'POST', body: payload }),
  advertisingCatalog: () => request('/advertising/catalog'),
  advertisingAvatarsStatus: () => request('/advertising/avatars/status'),
  generateAdvertisingAvatar: (payload) =>
    request('/advertising/avatars/generate', { method: 'POST', body: payload }),
  advertisingVoices: () => request('/advertising/voices'),
  advertisingJobs: () => request('/advertising/jobs'),
  advertisingJob: (id) => request(`/advertising/jobs/${id}`),
  createAdvertisingJob: (payload) => request('/advertising/jobs', { method: 'POST', body: payload }),
  fullBodyPresenterCatalog: () => request('/full-body-presenter/catalog'),
  fullBodyPresenterJobs: () => request('/full-body-presenter/jobs'),
  fullBodyPresenterJob: (id) => request(`/full-body-presenter/jobs/${id}`),
  createFullBodyPresenterJob: (payload) =>
    request('/full-body-presenter/jobs', { method: 'POST', body: payload }),
};
