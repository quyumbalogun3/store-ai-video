import express from 'express';
import crypto from 'node:crypto';
import {
  createSessionToken,
  hashPassword,
  publicUser,
  sha256,
  verifyPassword,
} from './auth.js';
import { getRepo } from './db/index.js';
import { DbConflictError, DbUnavailableError } from './db/errors.js';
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
import { getStorage } from './storage/index.js';
import {
  StorageValidationError,
  buildStorageKey,
  parseUpload,
  sniffMime,
} from './storage/validate.js';

export const api = express.Router();

const SESSION_COOKIE = 'sav_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SIGNED_URL_TTL_SECONDS = 300;
const VIDEO_LIMIT_BYTES = 200 * 1024 * 1024;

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
  /* The session lookup joins the owning profile, so a token can only ever
     resolve to its own user. */
  return getRepo().findSessionUser(sha256(token));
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

/**
 * Short-lived URL for a private object. Storage credentials and object keys
 * never reach the browser: only this time-limited signed link does.
 */
async function signedUrlFor(file, { filename = null, expiresInSeconds = SIGNED_URL_TTL_SECONDS } = {}) {
  if (!file?.storageKey) return null;
  const signed = await getStorage().signedGetUrl({
    key: file.storageKey,
    expiresInSeconds,
    filename: filename || file.originalName || null,
  });
  return signed.url;
}

async function fileUrl(fileId, userId) {
  if (!fileId) return null;
  const file = await getRepo().getFile(fileId, userId);
  return file ? signedUrlFor(file) : null;
}

/** Public projection of a stored file — no keys, no credentials, no bucket. */
function publicFile(file, url = null) {
  return {
    id: file.id,
    kind: file.kind,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    originalName: file.originalName || null,
    createdAt: file.createdAt,
    url,
    urlExpiresInSeconds: url ? SIGNED_URL_TTL_SECONDS : null,
  };
}

async function publicGeneration(generation) {
  const [thumbnail, storedVideo] = await Promise.all([
    fileUrl(generation.imageFileId, generation.userId),
    generation.videoFileId ? fileUrl(generation.videoFileId, generation.userId) : null,
  ]);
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
    imageFileId: generation.imageFileId || null,
    providerId: generation.providerId || null,
    providerName: generation.providerName || null,
    providerModel: generation.providerModel || null,
    thumbnail,
    videoUrl: storedVideo || generation.videoUrl || null,
    message: generation.message || null,
  };
}

/* ------------------------------------------------------------------ */
/* platform status                                                    */
/* ------------------------------------------------------------------ */

api.get('/health', async (req, res) => {
  let database;
  let storage;
  try {
    database = await getRepo().health();
  } catch (error) {
    database = { connected: false, error: error?.message ?? 'Database unavailable.' };
  }
  try {
    storage = await getStorage().health();
  } catch (error) {
    storage = { connected: false, error: error?.message ?? 'Storage unavailable.' };
  }
  res.json({
    status: 'ok',
    service: 'store-ai-video',
    uptimeSeconds: Math.round(process.uptime()),
    database,
    storage,
  });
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

    const repo = getRepo();
    if (await repo.findUserByEmail(email)) {
      return res.status(409).json({
        error: 'email_taken',
        message: 'An account with this email already exists. Try signing in instead.',
      });
    }

    let user;
    try {
      user = await repo.createUser({ name, email, passwordHash: hashPassword(password) });
    } catch (error) {
      if (error instanceof DbConflictError) {
        return res.status(409).json({
          error: 'email_taken',
          message: 'An account with this email already exists. Try signing in instead.',
        });
      }
      throw error;
    }

    const token = createSessionToken();
    await repo.pruneSessions();
    await repo.createSession({
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt: Date.now() + SESSION_TTL_MS,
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
    const repo = getRepo();
    const user = await repo.findUserByEmail(email);

    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({
        error: 'invalid_credentials',
        message: 'Email or password is incorrect.',
      });
    }

    const token = createSessionToken();
    await repo.pruneSessions();
    await repo.createSession({
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt: Date.now() + SESSION_TTL_MS,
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
    if (token) await getRepo().deleteSession(sha256(token));
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* files (private storage)                                            */
/* ------------------------------------------------------------------ */

/**
 * Stores an uploaded file for the signed-in user.
 *
 * Type and size are validated server-side from the bytes themselves, the object
 * key is generated from the owner id, and the response contains only a
 * short-lived signed URL.
 */
api.post('/files', requireAuth, async (req, res, next) => {
  try {
    const kind = req.body?.kind === 'video' ? 'video' : 'source_image';
    const upload = parseUpload(String(req.body?.dataUrl || ''), { kind });
    const originalName = String(req.body?.filename || (kind === 'video' ? 'clip.mp4' : 'source-image'))
      .replace(/[\r\n"]/g, '')
      .slice(0, 120);

    const storage = getStorage();
    const objectId = crypto.randomUUID();
    const storageKey = buildStorageKey({
      userId: req.user.id,
      kind,
      extension: upload.extension,
      id: objectId,
    });

    await storage.putObject({
      key: storageKey,
      body: upload.buffer,
      contentType: upload.mimeType,
    });

    const file = await getRepo().createFile({
      id: objectId,
      userId: req.user.id,
      kind,
      storageKey,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      originalName,
      storageProvider: storage.mode,
    });

    const url = await signedUrlFor(file);
    res.status(201).json({ file: publicFile(file, url) });
  } catch (error) {
    next(error);
  }
});

api.get('/files', requireAuth, async (req, res, next) => {
  try {
    const kind = req.query?.kind === 'video' ? 'video' : req.query?.kind === 'source_image' ? 'source_image' : null;
    const files = await getRepo().listFiles(req.user.id, { kind, limit: 100 });
    const items = await Promise.all(
      files.map(async (file) => publicFile(file, await signedUrlFor(file))),
    );
    res.json({ files: items, storage: await getStorage().health() });
  } catch (error) {
    next(error);
  }
});

api.get('/files/:id', requireAuth, async (req, res, next) => {
  try {
    /* Ownership is part of the query: another customer's id returns null. */
    const file = await getRepo().getFile(req.params.id, req.user.id);
    if (!file) {
      return res.status(404).json({ error: 'not_found', message: 'That file was not found.' });
    }
    res.json({ file: publicFile(file, await signedUrlFor(file)) });
  } catch (error) {
    next(error);
  }
});

api.get('/files/:id/download', requireAuth, async (req, res, next) => {
  try {
    const file = await getRepo().getFile(req.params.id, req.user.id);
    if (!file) {
      return res.status(404).json({ error: 'not_found', message: 'That file was not found.' });
    }
    const url = await signedUrlFor(file, { filename: file.originalName || undefined });
    if (!url) {
      return res.status(409).json({ error: 'no_file', message: 'That file has no stored object.' });
    }
    return res.redirect(url);
  } catch (error) {
    next(error);
  }
});

api.delete('/files/:id', requireAuth, async (req, res, next) => {
  try {
    const repo = getRepo();
    const file = await repo.getFile(req.params.id, req.user.id);
    if (!file) {
      return res.status(404).json({ error: 'not_found', message: 'That file was not found.' });
    }
    /* Remove the object first, then the record, so a failed delete never leaves
       a row pointing at a live object. */
    try {
      await getStorage().deleteObject({ key: file.storageKey });
    } catch (error) {
      return res.status(502).json({
        error: 'storage_delete_failed',
        message: 'The stored file could not be deleted. Please try again.',
      });
    }
    await repo.deleteFile(file.id, req.user.id);
    res.json({ ok: true, deleted: file.id });
  } catch (error) {
    next(error);
  }
});

/**
 * Signed local download (development fallback only). The signature is checked
 * here, so the filesystem path is never public.
 */
api.get('/files/local', async (req, res, next) => {
  try {
    const storage = getStorage();
    if (typeof storage.verifySignature !== 'function') {
      return res.status(404).json({ error: 'not_found', message: 'Unknown storage route.' });
    }
    const check = storage.verifySignature({
      key: req.query?.key,
      exp: req.query?.exp,
      sig: req.query?.sig,
    });
    if (!check.ok) {
      return res.status(403).json({
        error: 'invalid_signature',
        message: 'This download link is invalid or has expired.',
      });
    }
    const object = await storage.getObject({ key: req.query.key });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type(object.contentType || 'application/octet-stream');
    res.send(object.body);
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
 * Copies a finished provider video into private storage so the customer keeps a
 * durable file even if the provider's link expires. Best-effort: a failure here
 * never changes the job's status or invents a result.
 */
async function archiveVideo(generation, videoUrl) {
  const storage = getStorage();
  if (!videoUrl || !/^https?:\/\//i.test(videoUrl)) return null;
  try {
    const response = await fetch(videoUrl, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > VIDEO_LIMIT_BYTES) return null;
    const mimeType = sniffMime(buffer);
    if (!mimeType || !mimeType.startsWith('video/')) return null;

    const objectId = crypto.randomUUID();
    const storageKey = buildStorageKey({
      userId: generation.userId,
      kind: 'video',
      extension: mimeType === 'video/mp4' ? 'mp4' : 'bin',
      id: objectId,
    });
    await storage.putObject({ key: storageKey, body: buffer, contentType: mimeType });
    const file = await getRepo().createFile({
      id: objectId,
      userId: generation.userId,
      kind: 'video',
      storageKey,
      mimeType,
      sizeBytes: buffer.length,
      originalName: `clip-${generation.id.slice(0, 8)}.mp4`,
      storageProvider: storage.mode,
    });
    return file.id;
  } catch {
    return null;
  }
}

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
      const archived = await archiveVideo(generation, result.videoUrl);
      if (archived) generation.videoFileId = archived;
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
  return getRepo().updateGeneration(generation.id, generation.userId, {
    status: generation.status,
    providerStatus: generation.providerStatus ?? null,
    progress: generation.progress ?? null,
    videoUrl: generation.videoUrl ?? null,
    videoFileId: generation.videoFileId ?? null,
    completedAt: generation.completedAt ?? null,
    failure: generation.failure ?? null,
    message: generation.message ?? null,
    lastProviderError: generation.lastProviderError ?? null,
    updatedAt: new Date().toISOString(),
  });
}

api.get('/generations', requireAuth, async (req, res, next) => {
  try {
    const repo = getRepo();
    /* Scoped to the signed-in user by the query itself. */
    const own = await repo.listGenerations(req.user.id, 100);

    /* Refresh a few active jobs per request so history stays accurate. */
    const active = own.filter((generation) => ACTIVE_STATUSES.has(generation.status)).slice(0, 3);
    for (const generation of active) {
      const before = generation.status;
      await refreshGeneration(generation);
      if (generation.status !== before || generation.progress !== undefined) {
        await persistGeneration(generation);
      }
    }

    const items = await Promise.all(own.slice(0, 100).map(publicGeneration));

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
    const repo = getRepo();
    const generation = await repo.getGeneration(req.params.id, req.user.id);
    if (!generation) {
      return res.status(404).json({ error: 'not_found', message: 'That video job was not found.' });
    }

    await refreshGeneration(generation);
    await persistGeneration(generation);

    res.json({ generation: await publicGeneration(generation), integration: videoProviderStatus() });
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
    if (!imageDataUrl) {
      return res.status(400).json({
        error: 'invalid_image',
        message: 'Upload a PNG, JPG or WebP image to continue.',
      });
    }

    /* Real server-side validation of the bytes, not just the declared type. */
    const upload = parseUpload(imageDataUrl, { kind: 'source_image' });

    const storage = getStorage();
    const objectId = crypto.randomUUID();
    const storageKey = buildStorageKey({
      userId: req.user.id,
      kind: 'source_image',
      extension: upload.extension,
      id: objectId,
    });
    await storage.putObject({
      key: storageKey,
      body: upload.buffer,
      contentType: upload.mimeType,
    });
    const imageFile = await getRepo().createFile({
      id: objectId,
      userId: req.user.id,
      kind: 'source_image',
      storageKey,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      originalName: imageName,
      storageProvider: storage.mode,
    });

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
      imageFileId: imageFile.id,
      status: 'awaiting_provider',
      estimatedCostKobo: estimateCostKobo(model, durationSeconds),
      videoUrl: null,
      videoFileId: null,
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
      /* The provider needs the image bytes in-flight; they are never persisted
         in the database, only in private object storage. */
      const job = await submitVideoJob({ generation: { ...generation, imageDataUrl }, model });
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

    await getRepo().createGeneration(generation);

    res.status(202).json({
      generation: await publicGeneration(generation),
      integration: videoProviderStatus(),
    });
  } catch (error) {
    next(error);
  }
});

api.get('/generations/:id/download', requireAuth, async (req, res, next) => {
  try {
    const generation = await getRepo().getGeneration(req.params.id, req.user.id);
    if (!generation) {
      return res.status(404).json({ error: 'not_found', message: 'That video job was not found.' });
    }
    /* Prefer the private archived copy; fall back to the provider's own link. */
    if (generation.videoFileId) {
      const url = await fileUrl(generation.videoFileId, req.user.id);
      if (url) return res.redirect(url);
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
    const repo = getRepo();
    const wallet = await repo.getWallet(req.user.id);
    const transactions = await repo.listTransactions(req.user.id, 50);

    res.json({
      balanceKobo: wallet?.balanceKobo ?? wallet?.walletBalanceKobo ?? 0,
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

/* ------------------------------------------------------------------ */
/* error mapping for the storage/database layers                      */
/* ------------------------------------------------------------------ */

api.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof StorageValidationError) {
    return res.status(error.status || 400).json({
      error: error.code || 'invalid_file',
      message: error.message,
    });
  }
  if (error instanceof DbUnavailableError) {
    return res.status(503).json({
      error: error.code || 'database_unavailable',
      message: error.message,
      hint: error.hint || null,
    });
  }
  if (error instanceof DbConflictError) {
    return res.status(409).json({ error: error.code || 'conflict', message: error.message });
  }
  return next(error);
});
