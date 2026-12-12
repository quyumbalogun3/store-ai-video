import express from 'express';
import crypto from 'node:crypto';
import { mutate, pruneExpired, readDb } from './store.js';
import {
  createSessionToken,
  hashPassword,
  publicUser,
  sha256,
  verifyPassword,
} from './auth.js';
import {
  ASPECT_RATIOS,
  CURRENCY,
  DURATIONS,
  MODELS,
  durationsFor,
  estimateCostKobo,
  formatDurations,
  getModel,
} from './models.js';
import { PaymentNotConnectedError, initiateTopUp, paymentStatus } from './services/payments.js';
import {
  ProviderModelUnavailableError,
  ProviderNotConnectedError,
  fetchJobStatus,
  resolveRoute,
  submitVideoJob,
  videoProviderStatus,
} from './services/videoProviders.js';

export const api = express.Router();

const SESSION_COOKIE = 'sav_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_IMAGE_CHARS = 6_000_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* ------------------------------------------------------------------ */
/* helpers                                                            */
/* ------------------------------------------------------------------ */

function parseCookies(header = '') {
  const jar = {};
  for (const chunk of header.split(';')) {
    const index = chunk.indexOf('=');
    if (index === -1) continue;
    const key = chunk.slice(0, index).trim();
    if (!key) continue;
    try {
      jar[key] = decodeURIComponent(chunk.slice(index + 1).trim());
    } catch {
      jar[key] = chunk.slice(index + 1).trim();
    }
  }
  return jar;
}

function isSecure(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function setSessionCookie(req, res, token) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure(req),
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookie(req, res) {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure(req),
    path: '/',
  });
}

async function sessionUser(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const db = await readDb();
  const tokenHash = sha256(token);
  const session = db.sessions.find(
    (entry) => entry.tokenHash === tokenHash && entry.expiresAt > Date.now(),
  );
  if (!session) return null;
  return db.users.find((user) => user.id === session.userId) || null;
}

async function requireAuth(req, res, next) {
  try {
    const user = await sessionUser(req);
    if (!user) {
      return res.status(401).json({
        error: 'unauthorized',
        message: 'Please sign in to continue.',
      });
    }
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

const authAttempts = new Map();
function authLimiter(req, res, next) {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    authAttempts.set(key, { count: 1, resetAt: now + 10 * 60 * 1000 });
    return next();
  }
  entry.count += 1;
  if (entry.count > 40) {
    return res.status(429).json({
      error: 'rate_limited',
      message: 'Too many attempts. Please wait a few minutes and try again.',
    });
  }
  return next();
}

function publicGeneration(generation) {
  return {
    id: generation.id,
    prompt: generation.prompt,
    modelId: generation.modelId,
    modelName: generation.modelName,
    durationSeconds: generation.durationSeconds,
    aspectRatio: generation.aspectRatio,
    status: generation.status,
    estimatedCostKobo: generation.estimatedCostKobo,
    createdAt: generation.createdAt,
    imageName: generation.imageName || null,
    providerId: generation.providerId || null,
    providerName: generation.providerName || null,
    providerModel: generation.providerModel || null,
    thumbnail: generation.imageDataUrl,
    videoUrl: generation.videoUrl || null,
    message: generation.message || null,
  };
}

/* ------------------------------------------------------------------ */
/* platform status                                                    */
/* ------------------------------------------------------------------ */

api.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'store-ai-video', uptimeSeconds: Math.round(process.uptime()) });
});

api.get('/catalog', (req, res) => {
  res.json({
    currency: CURRENCY,
    /*
     * Names and Naira prices are the product catalogue and are unchanged.
     * providerAvailable/providerModel are read-only routing facts so the UI and
     * tests can tell which provider serves each card, and which cards that
     * provider cannot render at the card's version or duration.
     */
    models: MODELS.map((model) => {
      const route = resolveRoute(model.id);
      return {
        ...model,
        providerAvailable: route.enabled,
        providerId: route.providerId,
        providerName: route.providerName,
        providerModel: route.providerModel,
        providerDurations: route.durations,
        providerNote: route.note,
      };
    }),
    durations: DURATIONS,
    aspectRatios: ASPECT_RATIOS,
    integrations: {
      video: videoProviderStatus(),
      payments: paymentStatus(),
    },
  });
});

/* ------------------------------------------------------------------ */
/* auth                                                               */
/* ------------------------------------------------------------------ */

api.get('/auth/me', async (req, res, next) => {
  try {
    const user = await sessionUser(req);
    res.json({ user: user ? publicUser(user) : null });
  } catch (error) {
    next(error);
  }
});

api.post('/auth/register', authLimiter, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (name.length < 2 || name.length > 60) {
      return res.status(400).json({
        error: 'invalid_name',
        message: 'Enter your full name (2–60 characters).',
      });
    }
    if (!EMAIL_PATTERN.test(email) || email.length > 160) {
      return res.status(400).json({
        error: 'invalid_email',
        message: 'Enter a valid email address.',
      });
    }
    if (password.length < 8) {
      return res.status(400).json({
        error: 'weak_password',
        message: 'Use a password with at least 8 characters.',
      });
    }
    if (password.length > 200) {
      return res.status(400).json({ error: 'invalid_password', message: 'That password is too long.' });
    }

    const db = await readDb();
    if (db.users.some((user) => user.email === email)) {
      return res.status(409).json({
        error: 'email_taken',
        message: 'An account with this email already exists. Try signing in instead.',
      });
    }

    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      passwordHash: hashPassword(password),
      walletBalanceKobo: 0,
      createdAt: new Date().toISOString(),
    };
    const token = createSessionToken();

    await mutate((store) => {
      store.users.push(user);
      pruneExpired(store);
      store.sessions.push({
        tokenHash: sha256(token),
        userId: user.id,
        createdAt: Date.now(),
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
    });

    setSessionCookie(req, res, token);
    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

api.post('/auth/login', authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const db = await readDb();
    const user = db.users.find((entry) => entry.email === email);

    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({
        error: 'invalid_credentials',
        message: 'Email or password is incorrect.',
      });
    }

    const token = createSessionToken();
    await mutate((store) => {
      pruneExpired(store);
      store.sessions.push({
        tokenHash: sha256(token),
        userId: user.id,
        createdAt: Date.now(),
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
    });

    setSessionCookie(req, res, token);
    res.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

api.post('/auth/logout', async (req, res, next) => {
  try {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) {
      const tokenHash = sha256(token);
      await mutate((store) => {
        store.sessions = store.sessions.filter((session) => session.tokenHash !== tokenHash);
      });
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* generations                                                        */
/* ------------------------------------------------------------------ */

/* Statuses that still need polling from the provider. */
const ACTIVE_STATUSES = new Set(['queued', 'processing']);

/**
 * Refreshes one generation from the provider that owns its card. Only ever
 * called for jobs that were really submitted (they carry a providerTaskId) and
 * only while they are still active, so a finished job is never re-polled and a
 * job whose provider is not connected is never rewritten.
 */
async function refreshGeneration(generation) {
  if (!generation || !ACTIVE_STATUSES.has(generation.status) || !generation.providerTaskId) {
    return generation;
  }
  if (!resolveRoute(generation.modelId)?.configured) return generation;
  const providerLabel = generation.providerName || 'The provider';

  try {
    const result = await fetchJobStatus(generation);
    const now = new Date().toISOString();
    generation.status = result.status;
    generation.providerStatus = result.providerStatus || generation.providerStatus;
    if (result.progress !== null && result.progress !== undefined) {
      generation.progress = result.progress;
    }
    if (result.status === 'completed') {
      generation.videoUrl = result.videoUrl;
      generation.completedAt = now;
      generation.failure = null;
      generation.message = 'Render complete. Your clip is ready to preview and download.';
    } else if (result.status === 'failed') {
      generation.videoUrl = null;
      generation.failure = result.failure || `${providerLabel} could not render this job.`;
      generation.message = generation.failure;
    } else if (result.status === 'processing') {
      generation.message = `${providerLabel} is rendering your clip.`;
    }
    generation.updatedAt = now;
  } catch (error) {
    /* A failed status check must not fabricate progress or failure. */
    generation.lastProviderError =
      error?.message || `Could not refresh this job with ${providerLabel}.`;
    generation.updatedAt = new Date().toISOString();
  }
  return generation;
}

async function persistGeneration(generation) {
  await mutate((store) => {
    const index = store.generations.findIndex((entry) => entry.id === generation.id);
    if (index >= 0) store.generations[index] = generation;
  });
}

api.get('/generations', requireAuth, async (req, res, next) => {
  try {
    const db = await readDb();
    const own = db.generations.filter((generation) => generation.userId === req.user.id);

    /* Refresh a few active jobs per request so history stays accurate. */
    const active = own.filter((generation) => ACTIVE_STATUSES.has(generation.status)).slice(0, 3);
    for (const generation of active) {
      const before = generation.status;
      await refreshGeneration(generation);
      if (generation.status !== before || generation.progress !== undefined) {
        await persistGeneration(generation);
      }
    }

    const items = own
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 100)
      .map(publicGeneration);

    res.json({
      generations: items,
      integration: videoProviderStatus(),
    });
  } catch (error) {
    next(error);
  }
});

api.get('/generations/:id', requireAuth, async (req, res, next) => {
  try {
    const db = await readDb();
    const generation = db.generations.find(
      (entry) => entry.id === req.params.id && entry.userId === req.user.id,
    );
    if (!generation) {
      return res.status(404).json({ error: 'not_found', message: 'That video job was not found.' });
    }

    await refreshGeneration(generation);
    await persistGeneration(generation);

    res.json({ generation: publicGeneration(generation), integration: videoProviderStatus() });
  } catch (error) {
    next(error);
  }
});

api.post('/generations', requireAuth, async (req, res, next) => {
  try {
    const prompt = String(req.body?.prompt || '').trim();
    const model = getModel(String(req.body?.modelId || ''));
    const durationSeconds = Number(req.body?.durationSeconds);
    const aspectRatio = ASPECT_RATIOS.includes(req.body?.aspectRatio)
      ? req.body.aspectRatio
      : ASPECT_RATIOS[0];
    const imageDataUrl = String(req.body?.imageDataUrl || '');
    const imageName = String(req.body?.imageName || 'source-image').slice(0, 120);

    if (prompt.length < 8) {
      return res.status(400).json({
        error: 'prompt_too_short',
        message: 'Describe the video you want in at least 8 characters.',
      });
    }
    if (prompt.length > 1200) {
      return res.status(400).json({
        error: 'prompt_too_long',
        message: 'Keep the prompt under 1,200 characters.',
      });
    }
    if (!model) {
      return res.status(400).json({ error: 'invalid_model', message: 'Choose a supported AI model.' });
    }
    /*
     * Durations belong to the chosen card: Veo 3 Fast renders 8 s, Luma Ray 2
     * renders 5 s or 9 s, and Kling, Runway and Seedance render 5 s or 10 s.
     * An unsupported length is refused with that card's real options — it is
     * never silently shortened or replaced with a different length.
     */
    const allowedDurations = durationsFor(model);
    if (!allowedDurations.includes(durationSeconds)) {
      return res.status(400).json({
        error: 'invalid_duration',
        message: `Choose ${formatDurations(allowedDurations)} for ${model.name}.`,
      });
    }
    if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(imageDataUrl)) {
      return res.status(400).json({
        error: 'invalid_image',
        message: 'Upload a PNG, JPG or WebP image to continue.',
      });
    }
    if (imageDataUrl.length > MAX_IMAGE_CHARS) {
      return res.status(413).json({
        error: 'image_too_large',
        message: 'That image is too large. Please use an image under 4 MB.',
      });
    }

    const route = resolveRoute(model.id);
    const generation = {
      id: crypto.randomUUID(),
      userId: req.user.id,
      prompt,
      modelId: model.id,
      modelName: model.name,
      durationSeconds,
      aspectRatio,
      imageName,
      imageDataUrl,
      status: 'awaiting_provider',
      estimatedCostKobo: estimateCostKobo(model, durationSeconds),
      videoUrl: null,
      providerTaskId: null,
      providerId: route?.providerId || null,
      providerName: route?.providerName || null,
      providerModel: route?.providerModel || null,
      providerStatus: null,
      progress: null,
      failure: null,
      failureCode: null,
      submittedAt: null,
      completedAt: null,
      message: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Real provider boundary. Nothing is charged and no status is invented: the
    // job becomes "queued" only once the card's own provider returns a task id,
    // and becomes "completed" only when that provider returns a video file.
    try {
      const job = await submitVideoJob({ generation, model });
      generation.status = 'queued';
      generation.providerTaskId = job.providerTaskId;
      generation.providerId = job.providerId;
      generation.providerName = job.providerName;
      generation.providerModel = job.providerModel;
      generation.submittedAt = new Date().toISOString();
      generation.message = `Submitted to ${job.providerName} (${job.providerModel}). We keep checking its status until the clip is ready.`;
    } catch (error) {
      if (error instanceof ProviderNotConnectedError || error instanceof ProviderModelUnavailableError) {
        generation.status = 'awaiting_provider';
        generation.failureCode = error.code;
        generation.message = error.message;
      } else {
        generation.status = 'failed';
        generation.failureCode = error?.code || 'provider_error';
        generation.failure = error?.message || 'The video provider could not accept this job.';
        generation.message = generation.failure;
      }
    }

    await mutate((store) => {
      store.generations.unshift(generation);
    });

    res.status(202).json({
      generation: publicGeneration(generation),
      integration: videoProviderStatus(),
    });
  } catch (error) {
    next(error);
  }
});

api.get('/generations/:id/download', requireAuth, async (req, res, next) => {
  try {
    const db = await readDb();
    const generation = db.generations.find(
      (entry) => entry.id === req.params.id && entry.userId === req.user.id,
    );
    if (!generation) {
      return res.status(404).json({ error: 'not_found', message: 'That video job was not found.' });
    }
    if (!generation.videoUrl) {
      return res.status(409).json({
        error: 'no_video_file',
        message:
          'There is no video file to download yet — video generation is not connected to a provider.',
      });
    }
    return res.redirect(generation.videoUrl);
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* wallet                                                             */
/* ------------------------------------------------------------------ */

api.get('/wallet', requireAuth, async (req, res, next) => {
  try {
    const db = await readDb();
    const user = db.users.find((entry) => entry.id === req.user.id);
    const transactions = db.transactions
      .filter((entry) => entry.userId === req.user.id)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 50);

    res.json({
      balanceKobo: user?.walletBalanceKobo ?? 0,
      currency: CURRENCY,
      payments: paymentStatus(),
      transactions,
    });
  } catch (error) {
    next(error);
  }
});

api.post('/wallet/topup', requireAuth, async (req, res, next) => {
  try {
    const amountKobo = Math.round(Number(req.body?.amountKobo));
    if (!Number.isFinite(amountKobo) || amountKobo < 100_000 || amountKobo > 50_000_000) {
      return res.status(400).json({
        error: 'invalid_amount',
        message: 'Choose an amount between ₦1,000 and ₦500,000.',
      });
    }

    const topUp = await initiateTopUp({
      amountKobo,
      userId: req.user.id,
      email: req.user.email,
    });

    res.status(201).json({ topUp });
  } catch (error) {
    if (error instanceof PaymentNotConnectedError) {
      return res.status(503).json({
        error: error.code,
        message: error.message,
        payments: paymentStatus(),
      });
    }
    next(error);
  }
});
