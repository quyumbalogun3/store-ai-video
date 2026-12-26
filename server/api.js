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
import { ProviderError } from './services/providers/base.js';
import {
  AD_ASPECT_RATIO,
  AD_DURATIONS,
  AD_RESOLUTION,
  HEYGEN_PROVIDER_ID,
  HEYGEN_PROVIDER_NAME,
  advertisingProviderStatus,
  fetchAdvertisingTask,
  heygenCredentials,
  listVoices,
  submitAdvertisingJob,
} from './services/providers/hygen.js';
import {
  AVATAR_APPEARANCE_MAX,
  AVATAR_APPEARANCE_MIN,
  AVATAR_DETAIL_MAX,
  avatarGenerationStatus,
  avatarImageCredentials,
  buildAvatarPrompt,
  generateAvatarImage,
} from './services/providers/openaiImages.js';
import {
  MAX_DURATION_SECONDS as STUDIO_MAX_DURATION_SECONDS,
  estimateTtsCostKobo,
} from './models.js';
import {
  INFINITETALK_MODEL_ID,
  INFINITETALK_PROVIDER_ID,
  INFINITETALK_PROVIDER_NAME,
  fetchInfiniteTalkResult,
  infiniteTalkStatus,
  submitInfiniteTalk,
} from './services/providers/infiniteTalk.js';
import {
  TtsNotConnectedError,
  estimateSpeechSeconds,
  measureWavDurationMs,
  synthesizeSpeech,
  ttsStatus,
} from './services/providers/textToSpeech.js';
import { publicBaseUrl } from './media.js';
import { getStorage } from './storage/index.js';
import {
  PresenterInsufficientFundsError,
  PresenterNotFoundError,
  PresenterValidationError,
  defaultFullBodyPresenterService,
} from './services/fullBodyPresenter.js';
import { HeyGenAvatarNotConnectedError } from './services/providers/heygenAvatar.js';
import { checkHeyGenAuthentication } from './services/providers/heygenAuthCheck.js';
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

const heygenAuthCheckAttempts = new Map();
function heygenAuthCheckLimiter(req, res, next) {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const entry = heygenAuthCheckAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    heygenAuthCheckAttempts.set(key, { count: 1, resetAt: now + 10 * 60 * 1000 });
    return next();
  }
  entry.count += 1;
  if (entry.count > 20) {
    return res.status(429).json({
      authenticated: false,
      message: 'Too many HeyGen authentication checks. Please try again later.',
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
  const sourceFileId = generation.sourceFileId || generation.imageFileId || null;
  const [thumbnail, storedVideo, voiceUrl] = await Promise.all([
    fileUrl(sourceFileId, generation.userId),
    generation.videoFileId ? fileUrl(generation.videoFileId, generation.userId) : null,
    generation.voiceFileId ? fileUrl(generation.voiceFileId, generation.userId) : null,
  ]);
  return {
    id: generation.id,
    prompt: generation.prompt,
    script: generation.script ?? generation.prompt ?? null,
    modelId: generation.modelId,
    modelName: generation.modelName,
    durationSeconds: generation.durationSeconds,
    aspectRatio: generation.aspectRatio,
    status: generation.status,
    estimatedCostKobo: generation.estimatedCostKobo,
    chargedKobo: Number(generation.chargedKobo || 0),
    refundedKobo: Number(generation.refundedKobo || 0),
    audioCostKobo: Number(generation.audioCostKobo || 0),
    audioDurationMs: generation.audioDurationMs ?? null,
    audioCharacters: generation.audioCharacters ?? null,
    voiceId: generation.voiceId || null,
    voiceName: generation.voiceName || null,
    languageCode: generation.languageCode || null,
    speakingStyle: generation.speakingStyle || null,
    createdAt: generation.createdAt,
    completedAt: generation.completedAt || null,
    imageName: generation.imageName || null,
    imageFileId: sourceFileId,
    voiceFileId: generation.voiceFileId || null,
    providerId: generation.providerId || null,
    providerName: generation.providerName || null,
    providerModel: generation.providerModel || null,
    providerStatus: generation.providerStatus || null,
    progress: generation.progress ?? null,
    thumbnail,
    audioUrl: voiceUrl,
    videoUrl: storedVideo || generation.videoUrl || null,
    message: generation.message || null,
    failure: generation.failure || null,
    failureCode: generation.failureCode || null,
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

/* Read-only HeyGen credential probe. The key stays server-side, the provider
   response body is discarded, and the public response contains only a safe
   boolean and message. Rate limiting limits provider calls. */
api.get('/health/heygen', heygenAuthCheckLimiter, async (req, res) => {
  const result = await checkHeyGenAuthentication();
  res.setHeader('Cache-Control', 'no-store');
  res.status(result.httpStatus).json(result.body);
});

api.get('/catalog', (req, res) => {
  const tts = ttsStatus();
  const generator = infiniteTalkStatus();
  res.json({
    currency: CURRENCY,
    /* The main AI Video Generator offers InfiniteTalk Fast (WaveSpeed AI) only.
       The five earlier cards are kept in the data model but are no longer
       selectable in the studio. */
    models: MODELS.map((model) => ({ ...model })),
    generator: {
      modelId: INFINITETALK_MODEL_ID,
      modelName: 'InfiniteTalk Fast',
      providerId: INFINITETALK_PROVIDER_ID,
      providerName: INFINITETALK_PROVIDER_NAME,
      maxDurationSeconds: STUDIO_MAX_DURATION_SECONDS,
      connected: generator.connected,
      message: generator.message,
      missingEnv: generator.missingEnv,
    },
    tts: {
      providerId: tts.providerId,
      providerName: tts.providerName,
      connected: tts.connected,
      message: tts.message,
      missingEnv: tts.missingEnv,
      voices: tts.voices,
      languages: tts.languages,
      styles: tts.styles,
      minCharacters: tts.minCharacters,
      maxCharacters: tts.maxCharacters,
    },
    durations: [5, 10],
    aspectRatios: ASPECT_RATIOS,
    integrations: {
      video: generator,
      tts,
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
    const requestedKind = req.body?.kind;
    const kind =
      requestedKind === 'video'
        ? 'video'
        : requestedKind === 'avatar_image'
          ? 'avatar_image'
          : requestedKind === 'product_image'
            ? 'product_image'
            : 'source_image';
    const upload = parseUpload(String(req.body?.dataUrl || ''), { kind });
    const originalName = String(
      req.body?.filename ||
        (kind === 'video' ? 'clip.mp4' : kind === 'avatar_image' ? 'avatar.png' : kind === 'product_image' ? 'product.png' : 'source-image'),
    )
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

/**
 * Signed local download (development fallback only). The signature is checked
 * here, so the filesystem path is never public.
 *
 * Registered before /files/:id so the literal path is not captured as an id.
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

api.get('/files', requireAuth, async (req, res, next) => {
  try {
    const requestedKind = req.query?.kind;
    const kind = ['video', 'source_image', 'avatar_image', 'product_image', 'ad_video'].includes(requestedKind)
      ? requestedKind
      : null;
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


/* ------------------------------------------------------------------ */

/* Statuses that still need polling from the provider. */
const ACTIVE_STATUSES = new Set(['queued', 'processing']);

/**
 * Copies a finished provider video into private storage so the customer keeps a
 * durable file even if the provider's link expires. Best-effort: a failure here
 * never changes the job's status or invents a result.
 */
async function archiveVideo(owner, videoUrl, { kind = 'video', originalName = null } = {}) {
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
      userId: owner.userId,
      kind,
      extension: mimeType === 'video/mp4' ? 'mp4' : 'bin',
      id: objectId,
    });
    await storage.putObject({ key: storageKey, body: buffer, contentType: mimeType });
    const file = await getRepo().createFile({
      id: objectId,
      userId: owner.userId,
      kind,
      storageKey,
      mimeType,
      sizeBytes: buffer.length,
      originalName: originalName || `clip-${owner.id.slice(0, 8)}.mp4`,
      storageProvider: storage.mode,
    });
    return file.id;
  } catch {
    return null;
  }
}

/**
 * Refunds a charge exactly once. Safe to call from polling retries: the refund
 * reference is deterministic and a duplicate means it was already credited.
 */
async function refundGenerationCharge(generation, reason = 'render failed') {
  const charged = Math.round(Number(generation.chargedKobo || 0));
  const already = Math.round(Number(generation.refundedKobo || 0));
  if (charged <= 0 || already >= charged) return generation;
  try {
    await getRepo().addTransaction({
      userId: generation.userId,
      kind: 'refund',
      amountKobo: charged - already,
      status: 'succeeded',
      reference: `refund:${generation.id}`,
      description: `Refund for ${generation.modelName || 'InfiniteTalk Fast'} job ${generation.id.slice(0, 8)} — ${reason}`,
    });
    generation.refundedKobo = charged;
  } catch (error) {
    if (error instanceof DbConflictError) {
      generation.refundedKobo = charged;
    } else {
      throw error;
    }
  }
  return generation;
}

/**
 * Refreshes one generation from the provider that actually owns it. Only ever
 * called for jobs that were really submitted (they carry a providerTaskId) and
 * only while they are still active, so a finished job is never re-polled and a
 * job whose provider is not connected is never rewritten. Failed InfiniteTalk
 * renders are refunded in the same step; no status is ever invented.
 */
async function refreshGeneration(generation) {
  if (!generation || !ACTIVE_STATUSES.has(generation.status) || !generation.providerTaskId) {
    return generation;
  }
  if (generation.providerModel === INFINITETALK_MODEL_ID || generation.providerId === INFINITETALK_PROVIDER_ID) {
    return refreshInfiniteTalkGeneration(generation);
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
      await refundGenerationCharge(generation, 'render failed');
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

/** Polls WaveSpeed for an InfiniteTalk Fast task and mirrors its real state. */
async function refreshInfiniteTalkGeneration(generation) {
  const providerLabel = generation.providerName || INFINITETALK_PROVIDER_NAME;
  try {
    const result = await fetchInfiniteTalkResult({ taskId: generation.providerTaskId });
    const now = new Date().toISOString();
    generation.providerStatus = result.providerStatus || generation.providerStatus;
    if (result.progress !== null && result.progress !== undefined) {
      generation.progress = result.progress;
    }
    if (result.status === 'completed' && result.videoUrl) {
      generation.status = 'completed';
      generation.videoUrl = result.videoUrl;
      generation.completedAt = now;
      generation.failure = null;
      generation.failureCode = null;
      generation.message = 'Render complete. Your talking video is ready to preview and download.';
      /* Keep a private archived copy so the download never depends on the
         provider's temporary link. Best effort: failures keep the real URL. */
      try {
        const archived = await archiveVideo(generation, result.videoUrl, {
          originalName: `infinitetalk-${generation.id.slice(0, 8)}.mp4`,
        });
        if (archived) generation.videoFileId = archived;
      } catch (error) {
        generation.lastProviderError = error?.message || null;
      }
    } else if (result.status === 'failed' || result.status === 'completed') {
      /* "completed" without any video file is a provider failure, never a win. */
      generation.status = 'failed';
      generation.videoUrl = null;
      generation.completedAt = now;
      generation.failureCode = 'provider_failed';
      generation.failure = result.failure || `${providerLabel} finished without returning a video file.`;
      generation.message = generation.failure;
      await refundGenerationCharge(generation, 'render failed');
    } else if (result.status === 'queued' || result.status === 'processing') {
      generation.status = result.status;
      generation.message = `${providerLabel} is ${result.status === 'queued' ? 'queuing' : 'rendering'} your talking video.`;
    }
    generation.updatedAt = now;
  } catch (error) {
    generation.lastProviderError = error?.message || `Could not refresh this job with ${providerLabel}.`;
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
    failureCode: generation.failureCode ?? null,
    message: generation.message ?? null,
    lastProviderError: generation.lastProviderError ?? null,
    chargedKobo: Math.round(Number(generation.chargedKobo || 0)),
    refundedKobo: Math.round(Number(generation.refundedKobo || 0)),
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
      integration: { video: infiniteTalkStatus(), tts: ttsStatus() },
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

    res.json({
      generation: await publicGeneration(generation),
      integration: { video: infiniteTalkStatus(), tts: ttsStatus() },
    });
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* main AI Video Generator — InfiniteTalk Fast (WaveSpeed AI)          */
/* with automatic voice generation (ElevenLabs)                       */
/* ------------------------------------------------------------------ */

/**
 * Price estimate before anything is generated: speech cost for the script
 * length plus InfiniteTalk Fast cost for the expected speech length.
 */
api.post('/generations/estimate', (req, res) => {
  const script = String(req.body?.script || '').replace(/\s+/g, ' ').trim();
  const model = getModel(INFINITETALK_MODEL_ID);
  const tts = ttsStatus();
  const characters = script.length;
  const estimatedSeconds = Math.max(1, Math.ceil(estimateSpeechSeconds(script) || 0));
  const billableSeconds = Math.min(STUDIO_MAX_DURATION_SECONDS, estimatedSeconds);
  const audioCostKobo = estimateTtsCostKobo(characters);
  const videoCostKobo = estimateCostKobo(model, billableSeconds);
  res.json({
    characters,
    estimatedSeconds,
    withinDurationLimit: estimatedSeconds <= STUDIO_MAX_DURATION_SECONDS,
    maxDurationSeconds: STUDIO_MAX_DURATION_SECONDS,
    audioCostKobo,
    videoCostKobo,
    totalCostKobo: audioCostKobo + videoCostKobo,
    currency: CURRENCY,
    minCharacters: tts.minCharacters,
    maxCharacters: tts.maxCharacters,
  });
});

/**
 * Generates the narration for a typed script. The audio is saved privately
 * under the signed-in user and returned as a short-lived signed URL for
 * preview; nothing is charged until the video itself is requested.
 */
api.post('/generations/voice', requireAuth, async (req, res, next) => {
  try {
    const script = String(req.body?.script || '').replace(/\s+/g, ' ').trim();
    const voiceId = String(req.body?.voice || req.body?.voiceId || '').trim();
    const languageCode = String(req.body?.language || 'auto').trim();
    const styleId = String(req.body?.style || req.body?.speakingStyle || 'natural').trim();
    const tts = ttsStatus();

    if (script.length < tts.minCharacters) {
      return res.status(400).json({
        error: 'script_too_short',
        message: `Write at least ${tts.minCharacters} characters of script so the presenter has something to say.`,
      });
    }
    if (script.length > tts.maxCharacters) {
      return res.status(400).json({
        error: 'script_too_long',
        message: `Keep the script under ${tts.maxCharacters.toLocaleString()} characters.`,
      });
    }
    const estimatedSeconds = Math.max(1, Math.ceil(estimateSpeechSeconds(script) || 0));
    if (estimatedSeconds > STUDIO_MAX_DURATION_SECONDS) {
      return res.status(400).json({
        error: 'script_exceeds_max_duration',
        message: `This script needs roughly ${estimatedSeconds} seconds of speech, over the 10-minute (600 second) limit. Shorten it — no voice was generated and nothing was charged.`,
      });
    }
    const voice = tts.voices.find((item) => item.id === voiceId);
    if (!voice) {
      return res.status(400).json({ error: 'invalid_voice', message: 'Choose one of the available voices.' });
    }
    if (!tts.connected) {
      return res.status(503).json({
        error: 'provider_not_connected',
        message: tts.message,
        missingEnv: tts.missingEnv || [],
      });
    }

    let speech;
    try {
      speech = await synthesizeSpeech({
        text: script,
        voiceId,
        language: languageCode,
        style: styleId,
      });
    } catch (error) {
      if (error instanceof TtsNotConnectedError) {
        return res.status(503).json({ error: 'provider_not_connected', message: error.message });
      }
      if (error instanceof ProviderError) {
        console.warn('[voice] provider error', {
          code: error.code || 'tts_failed',
          providerStatus: error.status || null,
          message: error.message,
        });
        /* 502 is rewritten to a generic page by the hosting edge, so dependency
           failures use 424 and stay readable JSON for the browser. */
        const status = error.status === 400 ? 400 : error.status === 503 ? 503 : 424;
        return res.status(status).json({
          error: error.code || 'tts_failed',
          message: error.message,
        });
      }
      throw error;
    }

    /* The measured audio must fit inside the 10-minute limit — never trimmed. */
    if (speech.durationSeconds > STUDIO_MAX_DURATION_SECONDS) {
      return res.status(400).json({
        error: 'audio_exceeds_max_duration',
        message: `The generated speech is ${Math.round(speech.durationSeconds)} seconds long, over the 10-minute (600 second) limit. Shorten the script and try again. No audio was saved and nothing was charged.`,
        durationSeconds: speech.durationSeconds,
      });
    }

    const storage = getStorage();
    const objectId = crypto.randomUUID();
    const storageKey = buildStorageKey({
      userId: req.user.id,
      kind: 'generated_audio',
      extension: 'wav',
      id: objectId,
    });
    await storage.putObject({ key: storageKey, body: speech.buffer, contentType: 'audio/wav' });
    const file = await getRepo().createFile({
      id: objectId,
      userId: req.user.id,
      kind: 'generated_audio',
      storageKey,
      mimeType: 'audio/wav',
      sizeBytes: speech.buffer.length,
      originalName: `voice-${voice.id}.wav`,
      storageProvider: storage.mode,
    });
    const url = await signedUrlFor(file);
    const model = getModel(INFINITETALK_MODEL_ID);

    res.status(201).json({
      audio: {
        fileId: file.id,
        url,
        urlExpiresInSeconds: SIGNED_URL_TTL_SECONDS,
        mimeType: 'audio/wav',
        sizeBytes: file.sizeBytes,
        durationMs: speech.durationMs,
        durationSeconds: speech.durationSeconds,
        chunks: speech.chunks,
        characters: speech.characters,
        voice: speech.voice,
        language: speech.language,
        style: speech.style,
        providerId: speech.providerId,
        providerName: speech.providerName,
      },
      estimate: {
        audioCostKobo: estimateTtsCostKobo(speech.characters),
        videoCostKobo: estimateCostKobo(model, Math.max(1, Math.ceil(speech.durationSeconds))),
      },
      integration: { video: infiniteTalkStatus(), tts: ttsStatus() },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Generates the talking video: the uploaded image and the automatically
 * generated speech are submitted together to InfiniteTalk Fast. The wallet is
 * charged once, the job is refunded automatically if the provider fails, and a
 * repeated request (same idempotency key or an unfinished job) is refused
 * instead of charging twice.
 */
api.post('/generations', requireAuth, async (req, res, next) => {
  try {
    const model = getModel(INFINITETALK_MODEL_ID);
    const script = String(req.body?.script || '').replace(/\s+/g, ' ').trim();
    const prompt = String(req.body?.prompt || '').trim();
    const voiceId = String(req.body?.voice || req.body?.voiceId || '').trim();
    const languageCode = String(req.body?.language || 'auto').trim();
    const styleId = String(req.body?.style || req.body?.speakingStyle || 'natural').trim();
    const imageFileId = String(req.body?.imageFileId || '').trim();
    const audioFileId = String(req.body?.audioFileId || '').trim();
    const clientKey = String(req.body?.idempotencyKey || req.headers['idempotency-key'] || '')
      .trim()
      .slice(0, 80);
    const tts = ttsStatus();

    if (String(req.body?.modelId || INFINITETALK_MODEL_ID) !== INFINITETALK_MODEL_ID) {
      return res.status(400).json({
        error: 'invalid_model',
        message: 'InfiniteTalk Fast is the only model available in the AI Video Generator.',
      });
    }
    if (script.length < tts.minCharacters) {
      return res.status(400).json({
        error: 'script_too_short',
        message: `Write at least ${tts.minCharacters} characters of script before generating the voice.`,
      });
    }
    if (script.length > tts.maxCharacters) {
      return res.status(400).json({
        error: 'script_too_long',
        message: `Keep the script under ${tts.maxCharacters.toLocaleString()} characters.`,
      });
    }
    if (!imageFileId) {
      return res.status(400).json({ error: 'invalid_image', message: 'Upload a JPG, PNG or WebP image to continue.' });
    }
    if (!audioFileId) {
      return res.status(400).json({
        error: 'missing_audio',
        message: 'Generate the voice first — the narration is created automatically from your script.',
      });
    }

    const repo = getRepo();
    const [imageFile, audioFile] = await Promise.all([
      repo.getFile(imageFileId, req.user.id),
      repo.getFile(audioFileId, req.user.id),
    ]);
    if (!imageFile || imageFile.kind !== 'source_image') {
      return res.status(400).json({ error: 'invalid_image', message: 'Upload a JPG, PNG or WebP image again before generating.' });
    }
    if (!audioFile || audioFile.kind !== 'generated_audio') {
      return res.status(400).json({ error: 'invalid_audio', message: 'Generate the voice again before generating the video.' });
    }

    /* The stored speech is measured again here; the client's number is never trusted. */
    let audioDurationMs = null;
    try {
      const stored = await getStorage().getObject({ key: audioFile.storageKey });
      audioDurationMs = measureWavDurationMs(stored.body);
    } catch (error) {
      audioDurationMs = null;
    }
    if (!audioDurationMs) {
      return res.status(422).json({
        error: 'audio_unreadable',
        message: 'The generated voice file could not be measured. Generate the voice again.',
      });
    }
    const durationSeconds = Math.max(1, Math.ceil(audioDurationMs / 1000));
    if (durationSeconds > STUDIO_MAX_DURATION_SECONDS) {
      return res.status(400).json({
        error: 'audio_exceeds_max_duration',
        message: `The generated speech is ${durationSeconds} seconds long, over the 10-minute (600 second) limit. Shorten the script and generate the voice again. Nothing was charged.`,
        durationSeconds,
      });
    }

    /* Duplicate-request protection: same key returns the same job, and a
       second unfinished render is refused instead of charging twice. */
    if (clientKey) {
      const existing = await repo.findGenerationByIdempotencyKey(req.user.id, clientKey);
      if (existing) {
        return res.status(200).json({
          generation: await publicGeneration(existing),
          duplicate: true,
          integration: { video: infiniteTalkStatus(), tts: ttsStatus() },
        });
      }
    }
    const active = await repo.findActiveGeneration(req.user.id);
    if (active) {
      return res.status(409).json({
        error: 'generation_in_progress',
        message: 'You already have a talking video rendering. Wait for it to finish before starting another one.',
        generation: await publicGeneration(active),
      });
    }

    const provider = infiniteTalkStatus();
    if (!provider.connected) {
      return res.status(503).json({
        error: 'provider_not_connected',
        message: `${provider.message} Nothing was submitted and nothing was charged.`,
        missingEnv: provider.missingEnv || [],
      });
    }

    const generationId = crypto.randomUUID();
    const videoCostKobo = estimateCostKobo(model, durationSeconds);
    const audioCostKobo = estimateTtsCostKobo(script.length);
    const totalCostKobo = videoCostKobo + audioCostKobo;

    /* Charge once, atomically, before anything leaves the server. */
    let charge;
    try {
      charge = await repo.debitWallet({
        userId: req.user.id,
        amountKobo: totalCostKobo,
        reference: `charge:${generationId}`,
        description: `InfiniteTalk Fast ${durationSeconds}s talking video + generated voice`,
      });
    } catch (error) {
      if (error instanceof DbConflictError) {
        return res.status(409).json({ error: 'duplicate_request', message: 'This generation request was already submitted.' });
      }
      throw error;
    }
    if (!charge.charged) {
      return res.status(402).json({
        error: 'insufficient_balance',
        message: `Your wallet balance is ₦${((charge.balanceKobo || 0) / 100).toFixed(2)}, but this generation costs ₦${(totalCostKobo / 100).toFixed(2)}. Top up your wallet and try again. Nothing was submitted or charged.`,
        neededKobo: totalCostKobo,
        balanceKobo: charge.balanceKobo ?? 0,
      });
    }

    const voice = tts.voices.find((item) => item.id === voiceId);
    const nowIso = new Date().toISOString();
    const generation = {
      id: generationId,
      userId: req.user.id,
      prompt: script,
      script,
      modelId: model.id,
      modelName: model.name,
      durationSeconds,
      aspectRatio: 'auto',
      imageName: imageFile.originalName || null,
      sourceFileId: imageFile.id,
      imageFileId: imageFile.id,
      voiceFileId: audioFile.id,
      voiceId: voice?.id || voiceId || null,
      voiceName: voice?.name || null,
      languageCode,
      speakingStyle: styleId,
      audioDurationMs,
      audioCharacters: script.length,
      audioCostKobo,
      estimatedCostKobo: totalCostKobo,
      chargedKobo: Math.round(Number(charge.amountKobo ?? totalCostKobo)),
      refundedKobo: 0,
      idempotencyKey: clientKey || null,
      status: 'awaiting_provider',
      videoUrl: null,
      videoFileId: null,
      providerTaskId: null,
      providerId: INFINITETALK_PROVIDER_ID,
      providerName: INFINITETALK_PROVIDER_NAME,
      providerModel: INFINITETALK_MODEL_ID,
      providerStatus: null,
      progress: null,
      failure: null,
      failureCode: null,
      submittedAt: null,
      completedAt: null,
      message: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    /* WaveSpeed needs both inputs: short-lived HTTPS links when media hosting
       is reachable, otherwise the exact bytes as a data URI. */
    const mediaInput = async (file) => {
      const url = await providerFetchUrl(file);
      if (url && /^https:\/\//i.test(url)) return url;
      try {
        const stored = await getStorage().getObject({ key: file.storageKey });
        return `data:${file.mimeType};base64,${Buffer.from(stored.body).toString('base64')}`;
      } catch {
        throw new ProviderError(
          `The ${file.kind === 'generated_audio' ? 'generated voice' : 'uploaded image'} is no longer available in temporary storage (files are cleared on redeploy). Upload the image and generate the voice again. Nothing was sent to the video provider.`,
          { provider: INFINITETALK_PROVIDER_ID, code: 'media_unavailable', status: 400 },
        );
      }
    };

    try {
      const submitted = await submitInfiniteTalk({
        image: await mediaInput(imageFile),
        audio: await mediaInput(audioFile),
        prompt,
      });
      generation.status = 'queued';
      generation.providerTaskId = submitted.providerTaskId;
      generation.providerId = submitted.providerId || INFINITETALK_PROVIDER_ID;
      generation.providerName = submitted.providerName || INFINITETALK_PROVIDER_NAME;
      generation.providerModel = submitted.providerModel || INFINITETALK_MODEL_ID;
      generation.providerStatus = submitted.providerStatus || null;
      generation.submittedAt = new Date().toISOString();
      generation.message = `Submitted to ${generation.providerName} (${INFINITETALK_MODEL_ID}). We keep checking until your talking video is ready.`;
      await repo.createGeneration(generation);
      return res.status(202).json({
        generation: await publicGeneration(generation),
        integration: { video: infiniteTalkStatus(), tts: ttsStatus() },
      });
    } catch (error) {
      /* The provider never accepted the job: refund immediately and record it. */
      generation.status = 'failed';
      generation.failureCode = error?.code || 'provider_error';
      generation.failure = error?.message || 'The video provider could not accept this job.';
      generation.message = generation.failure;
      generation.completedAt = new Date().toISOString();
      await refundGenerationCharge(generation, 'job was not accepted');
      await repo.createGeneration(generation);
      return res.status(error instanceof ProviderError && error.status === 400 ? 400 : 502).json({
        error: generation.failureCode,
        message: `${generation.failure} Your wallet was refunded.`,
        generation: await publicGeneration(generation),
      });
    }
  } catch (error) {
    next(error);
  }
});

api.get('/generations/:id/audio', requireAuth, async (req, res, next) => {
  try {
    const generation = await getRepo().getGeneration(req.params.id, req.user.id);
    if (!generation?.voiceFileId) {
      return res.status(404).json({ error: 'not_found', message: 'No generated voice was found for that job.' });
    }
    const url = await fileUrl(generation.voiceFileId, req.user.id);
    if (!url) {
      return res.status(404).json({ error: 'not_found', message: 'The generated voice file is no longer available.' });
    }
    return res.redirect(url);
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
        message: 'There is no video file to download yet — the generation has not finished or it failed.',
      });
    }
    return res.redirect(generation.videoUrl);
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* AI Advertising Maker (talking-avatar adverts)                      */
/* ------------------------------------------------------------------ */

const AD_ACTIVE_STATUSES = new Set(['queued', 'processing']);
const AD_MODES = ['product_advertisement', 'general_explanation'];
const AD_PRESENTER_MODES = ['myself', 'someone_else'];
const AD_PROMPT_MIN = 8;
const AD_PROMPT_MAX = 800;
const AD_SCRIPT_MIN = 10;
const AD_SCRIPT_MAX = 1500;

function advertisingStatus() {
  let storageMode = null;
  try {
    storageMode = getStorage().mode;
  } catch {
    storageMode = null;
  }
  return advertisingProviderStatus({ storageMode, publicBaseUrl: publicBaseUrl() });
}

/**
 * Public HTTPS URL for an uploaded input image that HeyGen fetches itself.
 * R2 signed links are already absolute; local signed links are completed with
 * PUBLIC_BASE_URL. Without a public base the caller reports media hosting as
 * unavailable instead of guessing an origin.
 */
async function providerFetchUrl(file) {
  const url = await signedUrlFor(file, { expiresInSeconds: 3600 });
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  const base = String(publicBaseUrl() || '').replace(/\/+$/, '');
  if (!base) return null;
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

async function publicAdvertisingJob(job) {
  const [avatarUrl, productUrl, storedVideo] = await Promise.all([
    fileUrl(job.avatarFileId, job.userId),
    fileUrl(job.productFileId, job.userId),
    job.videoFileId ? fileUrl(job.videoFileId, job.userId) : null,
  ]);
  const priceKobo = job.priceKobo ?? null;
  return {
    id: job.id,
    title: job.title,
    adPrompt: job.adPrompt,
    script: job.script,
    durationSeconds: job.durationSeconds,
    aspectRatio: AD_ASPECT_RATIO,
    resolution: AD_RESOLUTION,
    voiceId: job.voiceId || null,
    avatarName: job.avatarName || null,
    avatarFileId: job.avatarFileId || null,
    avatarUrl,
    productName: job.productName || null,
    productFileId: job.productFileId || null,
    productUrl,
    adMode: job.adMode || 'product_advertisement',
    presenterMode: job.presenterMode || null,
    status: job.status,
    providerId: job.providerId || HEYGEN_PROVIDER_ID,
    providerName: job.providerName || HEYGEN_PROVIDER_NAME,
    providerModel: job.providerModel || null,
    providerTaskId: job.providerTaskId || null,
    providerStatus: job.providerStatus || null,
    progress: job.progress ?? null,
    videoUrl: storedVideo || job.videoUrl || null,
    thumbnailUrl: job.thumbnailUrl || null,
    priceKobo,
    priceStatus: priceKobo === null ? 'pending_provider_costs' : 'set',
    failure: job.failure || null,
    failureCode: job.failureCode || null,
    message: job.message || null,
    submittedAt: job.submittedAt || null,
    completedAt: job.completedAt || null,
    downloadUrl: `/api/advertising/jobs/${job.id}/download`,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

async function refreshAdvertisingJob(job) {
  if (!job || !AD_ACTIVE_STATUSES.has(job.status) || !job.providerTaskId) return job;
  const credentials = heygenCredentials();
  if (!credentials.configured) return job;
  try {
    const { normalized } = await fetchAdvertisingTask({ credentials, videoId: job.providerTaskId });
    const now = new Date().toISOString();
    job.providerStatus = normalized.providerStatus || job.providerStatus;
    if (normalized.progress !== null && normalized.progress !== undefined) {
      job.progress = Math.round(Math.max(0, Math.min(1, normalized.progress)) * 100);
    }
    if (normalized.status === 'completed') {
      if (normalized.videoUrl) {
        job.status = 'completed';
        job.videoUrl = normalized.videoUrl;
        job.thumbnailUrl = normalized.thumbnailUrl || job.thumbnailUrl;
        job.completedAt = now;
        job.failure = null;
        job.failureCode = null;
        job.message = 'Advertisement complete. Preview and download it below.';
        const archived = await archiveVideo(job, normalized.videoUrl, {
          kind: 'ad_video',
          originalName: `advert-${job.id.slice(0, 8)}.mp4`,
        });
        if (archived) job.videoFileId = archived;
      } else {
        job.status = 'processing';
        job.message = `${HEYGEN_PROVIDER_NAME} finished the render but has not returned a video link yet.`;
      }
    } else if (normalized.status === 'failed') {
      job.status = 'failed';
      job.videoUrl = null;
      job.failure = normalized.failure || `${HEYGEN_PROVIDER_NAME} could not render this advertisement.`;
      job.failureCode = normalized.failureCode || 'provider_failed';
      job.message = job.failure;
      job.completedAt = now;
    } else if (normalized.status === 'processing') {
      job.status = 'processing';
      job.message = `${HEYGEN_PROVIDER_NAME} is rendering your advertisement.`;
    }
    job.updatedAt = now;
  } catch (error) {
    /* A failed status check must not fabricate progress or failure. */
    job.lastProviderError = error?.message || `Could not refresh this advertisement with ${HEYGEN_PROVIDER_NAME}.`;
    job.updatedAt = new Date().toISOString();
  }
  return job;
}

async function persistAdvertisingJob(job) {
  return getRepo().updateAdvertisingJob(job.id, job.userId, {
    status: job.status,
    providerStatus: job.providerStatus ?? null,
    progress: job.progress ?? null,
    videoUrl: job.videoUrl ?? null,
    videoFileId: job.videoFileId ?? null,
    thumbnailUrl: job.thumbnailUrl ?? null,
    completedAt: job.completedAt ?? null,
    failure: job.failure ?? null,
    failureCode: job.failureCode ?? null,
    message: job.message ?? null,
    updatedAt: new Date().toISOString(),
  });
}

api.get('/advertising/catalog', requireAuth, (req, res) => {
  const provider = advertisingStatus();
  res.json({
    currency: CURRENCY,
    provider,
    durations: AD_DURATIONS,
    adModes: AD_MODES,
    presenterModes: AD_PRESENTER_MODES,
    aspectRatio: AD_ASPECT_RATIO,
    resolution: AD_RESOLUTION,
    price: provider.price,
    avatarProvider: avatarGenerationStatus(),
  });
});

api.get('/advertising/avatars/status', requireAuth, (req, res) => {
  res.json({ provider: avatarGenerationStatus() });
});

/**
 * Generate a fictional AI presenter image.
 *
 * Only a connected image-generation provider (OpenAI Images) can produce an
 * avatar. Without OPENAI_API_KEY this returns 503 "Provider not connected" —
 * no placeholder, stock or fake image is ever created. A generated image is
 * validated like any upload, stored privately as an avatar_image owned by the
 * signed-in customer, and returned with a short-lived signed URL for preview.
 */
api.post('/advertising/avatars/generate', requireAuth, async (req, res, next) => {
  try {
    const provider = avatarGenerationStatus();
    if (!provider.configured) {
      return res.status(503).json({
        error: 'provider_not_connected',
        message: provider.message,
        provider,
      });
    }

    const appearance = String(req.body?.appearance || '').trim();
    const clothing = String(req.body?.clothing || '').trim();
    const background = String(req.body?.background || '').trim();
    const presentationStyle = String(req.body?.presentationStyle || '').trim();

    if (appearance.length < AVATAR_APPEARANCE_MIN) {
      return res.status(400).json({
        error: 'avatar_description_required',
        message: 'Describe the avatar you want (appearance) in at least 4 characters.',
      });
    }
    if (
      appearance.length > AVATAR_APPEARANCE_MAX ||
      clothing.length > AVATAR_DETAIL_MAX ||
      background.length > AVATAR_DETAIL_MAX ||
      presentationStyle.length > AVATAR_DETAIL_MAX
    ) {
      return res.status(400).json({
        error: 'avatar_description_too_long',
        message:
          'Keep the appearance under 400 characters and clothing, background and presentation style under 240 characters each.',
      });
    }

    const prompt = buildAvatarPrompt({ appearance, clothing, background, presentationStyle });
    const generated = await generateAvatarImage({
      credentials: avatarImageCredentials(),
      prompt,
    });
    const upload = parseUpload(
      `data:${generated.mimeType};base64,${generated.buffer.toString('base64')}`,
      { kind: 'avatar_image' },
    );

    const storage = getStorage();
    const objectId = crypto.randomUUID();
    const storageKey = buildStorageKey({
      userId: req.user.id,
      kind: 'avatar_image',
      extension: upload.extension,
      id: objectId,
    });
    await storage.putObject({
      key: storageKey,
      body: upload.buffer,
      contentType: upload.mimeType,
    });

    const originalName = `ai-avatar-${new Date().toISOString().slice(0, 10)}.${upload.extension}`;
    const file = await getRepo().createFile({
      id: objectId,
      userId: req.user.id,
      kind: 'avatar_image',
      storageKey,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      originalName,
      storageProvider: storage.mode,
    });
    const url = await signedUrlFor(file);

    res.status(201).json({
      avatar: {
        ...publicFile(file, url),
        source: 'ai',
        name: originalName,
        prompt,
        providerId: provider.providerId,
        providerName: provider.providerName,
        providerModel: generated.providerModel,
      },
      provider: avatarGenerationStatus(),
    });
  } catch (error) {
    if (error instanceof ProviderError) {
      return res.status(502).json({
        error: error.code || 'provider_error',
        message: error.message,
        provider: avatarGenerationStatus(),
      });
    }
    next(error);
  }
});

api.get('/advertising/voices', requireAuth, async (req, res, next) => {
  try {
    const credentials = heygenCredentials();
    if (!credentials.configured) {
      return res.status(503).json({
        error: 'provider_not_connected',
        message: 'Provider not connected: add HEYGEN_API_KEY in Settings → Environment variables to list HeyGen voices.',
        provider: advertisingStatus(),
      });
    }
    const voices = await listVoices({ credentials });
    res.json({ voices, provider: advertisingStatus() });
  } catch (error) {
    if (error instanceof ProviderError) {
      return res.status(502).json({
        error: error.code || 'provider_error',
        message: error.message,
        provider: advertisingStatus(),
      });
    }
    next(error);
  }
});

api.post('/advertising/jobs', requireAuth, async (req, res, next) => {
  try {
    const repo = getRepo();
    const title = String(req.body?.title || '').trim().slice(0, 120) || 'AI advertisement';
    const adPrompt = String(req.body?.adPrompt || '').trim();
    const script = String(req.body?.script || '').trim();
    const durationSeconds = Number(req.body?.durationSeconds);
    const voiceId = String(req.body?.voiceId || '').trim().slice(0, 160) || null;
    const avatarFileId = String(req.body?.avatarFileId || '').trim();
    const productFileId = String(req.body?.productFileId || '').trim();
    const adMode = String(req.body?.adMode || '').trim() || 'product_advertisement';
    const presenterModeRaw = String(req.body?.presenterMode || '').trim();
    const presenterMode = AD_PRESENTER_MODES.includes(presenterModeRaw) ? presenterModeRaw : null;

    if (!AD_MODES.includes(adMode)) {
      return res.status(400).json({
        error: 'invalid_ad_mode',
        message: 'Choose either Product Advertisement or General Explanation.',
      });
    }
    const requiresProduct = adMode === 'product_advertisement';

    if (adPrompt.length < AD_PROMPT_MIN) {
      return res.status(400).json({
        error: 'prompt_too_short',
        message: 'Describe the advertisement in at least 8 characters.',
      });
    }
    if (adPrompt.length > AD_PROMPT_MAX) {
      return res.status(400).json({
        error: 'prompt_too_long',
        message: 'Keep the advertisement description under 800 characters.',
      });
    }
    if (script.length < AD_SCRIPT_MIN) {
      return res.status(400).json({
        error: 'script_too_short',
        message: 'Write what the avatar should say (at least 10 characters).',
      });
    }
    if (script.length > AD_SCRIPT_MAX) {
      return res.status(400).json({
        error: 'script_too_long',
        message: 'Keep the avatar script under 1,500 characters.',
      });
    }
    if (!AD_DURATIONS.includes(durationSeconds)) {
      return res.status(400).json({
        error: 'invalid_duration',
        message: `Choose ${AD_DURATIONS.slice(0, -1).join(', ')} or ${AD_DURATIONS[AD_DURATIONS.length - 1]} seconds for an advertisement.`,
      });
    }
    if (!avatarFileId || (requiresProduct && !productFileId)) {
      return res.status(400).json({
        error: 'invalid_image',
        message: requiresProduct
          ? 'Upload both an avatar image and a product image to continue.'
          : 'Upload an avatar image to continue.',
      });
    }

    /* Ownership is part of both lookups: another customer's file id returns null. */
    const [avatarFile, productFile] = await Promise.all([
      repo.getFile(avatarFileId, req.user.id),
      requiresProduct ? repo.getFile(productFileId, req.user.id) : Promise.resolve(null),
    ]);
    if (!avatarFile || avatarFile.kind !== 'avatar_image') {
      return res.status(400).json({
        error: 'invalid_avatar',
        message: 'Upload the avatar image again as an avatar photo to continue.',
      });
    }
    if (requiresProduct && (!productFile || productFile.kind !== 'product_image')) {
      return res.status(400).json({
        error: 'invalid_product',
        message: 'Upload the product image again as a product photo to continue.',
      });
    }

    const provider = advertisingStatus();
    if (provider.configured && provider.mediaHosting.ready && !voiceId) {
      return res.status(400).json({
        error: 'invalid_voice',
        message: 'Choose a voice for the avatar before generating the advertisement.',
      });
    }

    const job = {
      id: crypto.randomUUID(),
      userId: req.user.id,
      title,
      adPrompt,
      script,
      durationSeconds,
      voiceId,
      adMode,
      presenterMode,
      avatarFileId: avatarFile.id,
      avatarName: avatarFile.originalName || null,
      productFileId: productFile ? productFile.id : null,
      productName: productFile ? productFile.originalName || null : null,
      status: 'awaiting_provider',
      providerId: HEYGEN_PROVIDER_ID,
      providerName: HEYGEN_PROVIDER_NAME,
      providerModel: provider.providerModel || null,
      providerTaskId: null,
      providerStatus: null,
      progress: null,
      videoFileId: null,
      videoUrl: null,
      thumbnailUrl: null,
      priceKobo: null,
      failure: null,
      failureCode: null,
      message: '',
      submittedAt: null,
      completedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    /* Real provider boundary. Nothing is charged and no status is invented: the
       job becomes "queued" only once HeyGen returns a video id, and becomes
       "completed" only when HeyGen returns a real video file. */
    if (!provider.configured) {
      job.failureCode = 'provider_not_connected';
      job.message = provider.message;
    } else if (!provider.mediaHosting.ready) {
      job.failureCode = 'media_hosting_unavailable';
      job.message = provider.message;
    } else {
      try {
        const [avatarUrl, productUrl] = await Promise.all([
          providerFetchUrl(avatarFile),
          productFile ? providerFetchUrl(productFile) : Promise.resolve(null),
        ]);
        const mediaReady =
          Boolean(avatarUrl) &&
          /^https:\/\//i.test(avatarUrl) &&
          (!requiresProduct || (Boolean(productUrl) && /^https:\/\//i.test(productUrl)));
        if (!mediaReady) {
          job.failureCode = 'media_hosting_unavailable';
          job.message = provider.message;
        } else {
          const submitted = await submitAdvertisingJob({
            credentials: heygenCredentials(),
            avatarImageUrl: avatarUrl,
            productImageUrl: productUrl,
            script,
            voiceId,
            title,
            adMode,
          });
          job.status = 'queued';
          job.providerTaskId = submitted.providerTaskId;
          job.providerStatus = submitted.status || null;
          job.submittedAt = new Date().toISOString();
          job.message = `Submitted to ${HEYGEN_PROVIDER_NAME} (${job.providerModel || 'Avatar Video v2'}). We keep checking its status until the advertisement is ready.`;
        }
      } catch (error) {
        job.status = 'failed';
        job.failureCode = error?.code || 'provider_error';
        job.failure = error?.message || 'The avatar provider could not accept this job.';
        job.message = job.failure;
        job.completedAt = new Date().toISOString();
      }
    }

    const saved = await repo.createAdvertisingJob(job);

    res.status(202).json({
      job: await publicAdvertisingJob(saved),
      provider: advertisingStatus(),
    });
  } catch (error) {
    next(error);
  }
});

api.get('/advertising/jobs', requireAuth, async (req, res, next) => {
  try {
    const repo = getRepo();
    /* Scoped to the signed-in user by the query itself. */
    const own = await repo.listAdvertisingJobs(req.user.id, 50);

    /* Refresh a few active jobs per request so status stays accurate. */
    const active = own.filter((job) => AD_ACTIVE_STATUSES.has(job.status)).slice(0, 3);
    for (const job of active) {
      await refreshAdvertisingJob(job);
      await persistAdvertisingJob(job);
    }

    const items = await Promise.all(own.map(publicAdvertisingJob));
    res.json({ jobs: items, provider: advertisingStatus() });
  } catch (error) {
    next(error);
  }
});

api.get('/advertising/jobs/:id', requireAuth, async (req, res, next) => {
  try {
    const repo = getRepo();
    const job = await repo.getAdvertisingJob(req.params.id, req.user.id);
    if (!job) {
      return res.status(404).json({ error: 'not_found', message: 'That advertisement was not found.' });
    }
    if (AD_ACTIVE_STATUSES.has(job.status)) {
      await refreshAdvertisingJob(job);
      await persistAdvertisingJob(job);
    }
    res.json({ job: await publicAdvertisingJob(job), provider: advertisingStatus() });
  } catch (error) {
    next(error);
  }
});

api.get('/advertising/jobs/:id/download', requireAuth, async (req, res, next) => {
  try {
    const job = await getRepo().getAdvertisingJob(req.params.id, req.user.id);
    if (!job) {
      return res.status(404).json({ error: 'not_found', message: 'That advertisement was not found.' });
    }
    /* Prefer the private archived copy; fall back to the provider's own link. */
    if (job.videoFileId) {
      const url = await fileUrl(job.videoFileId, req.user.id);
      if (url) return res.redirect(url);
    }
    if (!job.videoUrl) {
      return res.status(409).json({
        error: 'no_video_file',
        message: 'There is no advertisement video to download yet — the provider has not returned one.',
      });
    }
    return res.redirect(job.videoUrl);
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
/* full-body presenter (Phase 1 — separate from existing generators)   */
/* ------------------------------------------------------------------ */

function fullBodyPresenterService() {
  return defaultFullBodyPresenterService({ repo: getRepo(), storage: getStorage() });
}

async function publicPresenterJob(job) {
  const [characterUrl, storedVideoUrl, audioUrl] = await Promise.all([
    fileUrl(job.characterFileId, job.userId),
    job.videoFileId ? fileUrl(job.videoFileId, job.userId) : null,
    job.audioFileId ? fileUrl(job.audioFileId, job.userId) : null,
  ]);
  return {
    id: job.id,
    providerId: job.providerId,
    providerName: job.providerName,
    providerModel: job.providerModel,
    engineModelId: job.engineModelId,
    resolution: job.resolution,
    status: job.status,
    script: job.script,
    voiceId: job.voiceId,
    voiceName: job.voiceName,
    language: job.language,
    speakingStyle: job.speakingStyle,
    motionPrompt: job.motionPrompt,
    motionExpressiveness: job.motionExpressiveness,
    estimatedSeconds: job.estimatedSeconds,
    durationSeconds: job.durationSeconds,
    estimatedCostKobo: job.estimatedCostKobo,
    isMock: job.isMock,
    walletStatus: job.walletStatus,
    reservedAmountKobo: job.reservedAmountKobo,
    capturedAmountKobo: job.capturedAmountKobo,
    failure: job.failure ?? null,
    failureCode: job.failureCode ?? null,
    message: job.message ?? null,
    characterUrl,
    videoUrl: storedVideoUrl || null,
    audioUrl: audioUrl ?? null,
    createdAt: job.createdAt,
    completedAt: job.completedAt ?? null,
    updatedAt: job.updatedAt ?? null,
  };
}

api.get('/full-body-presenter/catalog', requireAuth, async (req, res, next) => {
  try {
    const service = fullBodyPresenterService();
    const wallet = await getRepo().getWallet(req.user.id);
    res.json({
      ...service.catalog(),
      wallet: {
        balanceKobo: wallet?.balanceKobo ?? wallet?.walletBalanceKobo ?? 0,
        currency: CURRENCY,
      },
    });
  } catch (error) {
    next(error);
  }
});

api.get('/full-body-presenter/jobs', requireAuth, async (req, res, next) => {
  try {
    const jobs = await fullBodyPresenterService().listJobs(req.user.id, 50);
    res.json({ jobs: await Promise.all(jobs.map(publicPresenterJob)) });
  } catch (error) {
    next(error);
  }
});

api.get('/full-body-presenter/jobs/:id', requireAuth, async (req, res, next) => {
  try {
    const job = await fullBodyPresenterService().getJob(req.params.id, req.user.id);
    res.json({ job: await publicPresenterJob(job) });
  } catch (error) {
    next(error);
  }
});

api.post('/full-body-presenter/jobs/:id/sync', requireAuth, async (req, res, next) => {
  try {
    const service = fullBodyPresenterService();
    const result = await service.syncJob({ jobId: req.params.id, userId: req.user.id });
    res.json({
      job: await publicPresenterJob(result.job),
      unchanged: Boolean(result.unchanged),
      provider: result.provider || service.providerStatus(),
    });
  } catch (error) {
    next(error);
  }
});

api.post('/full-body-presenter/jobs', requireAuth, async (req, res, next) => {
  try {
    const repo = getRepo();
    const service = fullBodyPresenterService();
    const input = req.body && typeof req.body === 'object' ? req.body : {};
    let imageUrl = null;
    if (input.characterFileId) {
      const file = await repo.getFile(String(input.characterFileId), req.user.id);
      if (file) imageUrl = await signedUrlFor(file);
    }
    const result = await service.submitJob({ userId: req.user.id, input, imageUrl });
    res.status(result.awaitingProvider ? 202 : 201).json({
      job: await publicPresenterJob(result.job),
      duplicate: Boolean(result.duplicate),
      awaitingProvider: Boolean(result.awaitingProvider),
      mock: Boolean(result.mock),
      provider: result.provider || service.providerStatus(),
    });
  } catch (error) {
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
  if (error instanceof PresenterValidationError) {
    return res.status(error.status || 400).json({ error: error.code || 'invalid_presenter_request', message: error.message });
  }
  if (error instanceof PresenterNotFoundError) {
    return res.status(404).json({ error: error.code, message: error.message });
  }
  if (error instanceof PresenterInsufficientFundsError) {
    return res.status(402).json({
      error: error.code,
      message: error.message,
      balanceKobo: error.balanceKobo,
      requiredKobo: error.requiredKobo,
    });
  }
  if (error instanceof HeyGenAvatarNotConnectedError) {
    return res.status(503).json({ error: error.code, message: error.message, missingEnv: error.missingEnv || [] });
  }
  if (error instanceof ProviderError) {
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 502;
    return res.status(status).json({
      error: error.code || 'provider_error',
      message: error.message,
      retryable: Boolean(error.retryable),
    });
  }
  return next(error);
});
