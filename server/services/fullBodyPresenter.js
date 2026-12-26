import { randomUUID } from 'node:crypto';
import { NGN_PER_USD_DEFAULT, ngnPerUsd, ttsUsdPer1000Chars } from '../models.js';
import {
  LANGUAGES,
  STYLES,
  VOICES,
  estimateSpeechSeconds,
  measureWavDurationMs,
  synthesizeSpeech,
  ttsStatus,
} from './providers/textToSpeech.js';
import {
  HEYGEN_AVATAR_MAX_MOTION_PROMPT,
  HEYGEN_AVATAR_MODEL,
  HEYGEN_AVATAR_MODEL_NAME,
  HEYGEN_AVATAR_PROVIDER_ID,
  HEYGEN_AVATAR_PROVIDER_NAME,
  HEYGEN_AVATAR_RESOLUTION,
  avatarProviderStatus,
  createHeyGenAvatarAdapter,
} from './providers/heygenAvatar.js';
import { buildStorageKey, sniffMime } from '../storage/validate.js';

export const PRESENTER_MAX_SECONDS = 600;
export const PRESENTER_SCRIPT_MIN = 10;
export const PRESENTER_SCRIPT_MAX = 60000;
export const PRESENTER_MOTION_MIN = 4;
export const PRESENTER_USD_PER_MINUTE = 3;
export const PRESENTER_RESOLUTION = HEYGEN_AVATAR_RESOLUTION;

export const PRESENTER_EXPRESSIVENESS = [
  { id: 'default', label: 'Balanced', description: 'Natural body and hand movement (HeyGen “default”).' },
  { id: 'less', label: 'Subtle', description: 'Restrained movement, ideal for calm presenting (HeyGen “less”).' },
];

export const PRESENTER_SPEAKING_STYLES = STYLES.map(({ id, label, description }) => ({
  id,
  label,
  description,
}));

export class PresenterValidationError extends Error {
  constructor(message, code = 'invalid_presenter_request') {
    super(message);
    this.name = 'PresenterValidationError';
    this.code = code;
    this.status = 400;
  }
}

export class PresenterNotFoundError extends Error {
  constructor() {
    super('That Full-Body Presenter job was not found.');
    this.name = 'PresenterNotFoundError';
    this.code = 'not_found';
    this.status = 404;
  }
}

export class PresenterInsufficientFundsError extends Error {
  constructor(balanceKobo, requiredKobo) {
    super(
      `Wallet balance is ₦${(balanceKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} but this generation needs ₦${(
        requiredKobo / 100
      ).toLocaleString('en-NG', { minimumFractionDigits: 2 })}. Top up your wallet first.`,
    );
    this.name = 'PresenterInsufficientFundsError';
    this.code = 'insufficient_balance';
    this.status = 402;
    this.balanceKobo = balanceKobo;
    this.requiredKobo = requiredKobo;
  }
}

function presenterProviderStatus(env = process.env) {
  const base = avatarProviderStatus(env);
  const speech = ttsStatus(env);
  if (!base.liveEnabled) {
    return { ...base, speechReady: speech.connected };
  }
  const speechMissing = speech.connected
    ? []
    : (Array.isArray(speech.missingEnv) && speech.missingEnv.length ? speech.missingEnv : ['ELEVENLABS_API_KEY']);
  const missingEnv = [...new Set([...(base.missingEnv || []), ...speechMissing])];
  const ready = Boolean(base.ready && speech.connected);
  return {
    ...base,
    connected: ready,
    ready,
    speechReady: speech.connected,
    missingEnv,
    message: ready
      ? 'HeyGen Avatar 6 Turbo and ElevenLabs voice generation are configured.'
      : `Provider not connected — add ${missingEnv.join(' and ') || 'the required provider keys'} in Settings → Environment variables.`,
  };
}

export function presenterPricing(env = process.env) {
  const usdPerMinute = PRESENTER_USD_PER_MINUTE;
  const perUsd = ngnPerUsd(env);
  const speechUsdPer1000Chars = ttsUsdPer1000Chars(env);
  return {
    currency: 'NGN',
    estimateOnly: true,
    usdPerMinute,
    speechUsdPer1000Chars,
    ngnPerUsd: perUsd,
    ngnPerUsdDefault: NGN_PER_USD_DEFAULT,
    ngnPerMinuteKobo: Math.round(usdPerMinute * perUsd * 100),
    ngnPer1000CharsKobo: Math.round(speechUsdPer1000Chars * perUsd * 100),
  };
}

export function estimatePresenterCostKobo(estimatedSeconds, env = process.env, scriptCharacters = 0) {
  const seconds = Math.max(0, Math.min(PRESENTER_MAX_SECONDS, Math.ceil(Number(estimatedSeconds) || 0)));
  const characters = Math.max(0, Number(scriptCharacters) || 0);
  const pricing = presenterPricing(env);
  const renderKobo = Math.round((seconds / 60) * pricing.usdPerMinute * pricing.ngnPerUsd * 100);
  const voiceKobo = Math.round((characters / 1000) * pricing.speechUsdPer1000Chars * pricing.ngnPerUsd * 100);
  return renderKobo + voiceKobo;
}

export function presenterCatalog(env = process.env) {
  return {
    provider: presenterProviderStatus(env),
    model: {
      id: HEYGEN_AVATAR_PROVIDER_ID,
      engineModelId: HEYGEN_AVATAR_MODEL,
      name: HEYGEN_AVATAR_MODEL_NAME,
      providerName: HEYGEN_AVATAR_PROVIDER_NAME,
      resolution: PRESENTER_RESOLUTION,
    },
    voices: VOICES,
    languages: LANGUAGES,
    speakingStyles: PRESENTER_SPEAKING_STYLES,
    motionExpressiveness: PRESENTER_EXPRESSIVENESS,
    limits: {
      maxSeconds: PRESENTER_MAX_SECONDS,
      scriptMinChars: PRESENTER_SCRIPT_MIN,
      scriptMaxChars: PRESENTER_SCRIPT_MAX,
      motionPromptMinChars: PRESENTER_MOTION_MIN,
      motionPromptMaxChars: HEYGEN_AVATAR_MAX_MOTION_PROMPT,
    },
    pricing: presenterPricing(env),
  };
}

async function validatePresenterInput(repo, userId, input = {}) {
  const characterFileId = String(input.characterFileId || '').trim();
  if (!characterFileId) throw new PresenterValidationError('Upload one character or person image.', 'missing_character_image');

  const file = await repo.getFile(characterFileId, userId);
  if (!file) throw new PresenterValidationError('The uploaded character image was not found in your account.', 'invalid_character_image');
  if (!['source_image', 'avatar_image'].includes(file.kind) || !String(file.mimeType || '').startsWith('image/')) {
    throw new PresenterValidationError('The character upload must be a JPG, PNG or WEBP image.', 'invalid_character_image');
  }

  const script = String(input.script || '').trim();
  if (script.length < PRESENTER_SCRIPT_MIN) throw new PresenterValidationError('Enter a script of at least 10 characters.', 'missing_script');
  if (script.length > PRESENTER_SCRIPT_MAX) {
    throw new PresenterValidationError('That script is too long. Shorten it before generating.', 'script_too_long');
  }

  const motionPrompt = String(input.motionPrompt || '').trim();
  if (motionPrompt.length < PRESENTER_MOTION_MIN) {
    throw new PresenterValidationError('Describe the movement you want, such as standing, walking or moving hands.', 'missing_movement_prompt');
  }
  if (motionPrompt.length > HEYGEN_AVATAR_MAX_MOTION_PROMPT) {
    throw new PresenterValidationError(`Movement prompt must be ${HEYGEN_AVATAR_MAX_MOTION_PROMPT} characters or fewer.`, 'movement_prompt_too_long');
  }

  const voice = VOICES.find((entry) => entry.id === String(input.voiceId || '').trim());
  if (!voice) throw new PresenterValidationError('Choose an available voice.', 'invalid_voice');

  const language = LANGUAGES.find((entry) => entry.code === String(input.language || 'en').trim());
  if (!language) throw new PresenterValidationError('Choose an available language.', 'invalid_language');

  const styleId = String(input.speakingStyle || 'natural').trim() || 'natural';
  const style = STYLES.find((entry) => entry.id === styleId);
  if (!style) throw new PresenterValidationError('Choose an available speaking style.', 'invalid_speaking_style');

  const expressiveness = String(input.motionExpressiveness || 'default').trim();
  if (!PRESENTER_EXPRESSIVENESS.some((entry) => entry.id === expressiveness)) {
    throw new PresenterValidationError('Choose default or less movement expressiveness.', 'invalid_expressiveness');
  }

  const estimatedSeconds = Math.max(1, Math.round(estimateSpeechSeconds(script)));
  if (estimatedSeconds > PRESENTER_MAX_SECONDS) {
    throw new PresenterValidationError(
      `That script would produce about ${estimatedSeconds} seconds of speech, which exceeds the ${PRESENTER_MAX_SECONDS}-second limit. Shorten the script — it will not be truncated.`,
      'duration_exceeds_limit',
    );
  }

  const idempotencyKey = input.idempotencyKey ? String(input.idempotencyKey).slice(0, 160) : null;

  return {
    characterFileId,
    file,
    script,
    motionPrompt,
    motionExpressiveness: expressiveness,
    voice,
    language,
    style,
    estimatedSeconds,
    idempotencyKey,
  };
}

export function createFullBodyPresenterService({
  repo,
  storage,
  adapter = createHeyGenAvatarAdapter(),
  env = process.env,
  synthesize = synthesizeSpeech,
} = {}) {
  if (!repo) throw new Error('A repository is required for the Full-Body Presenter service.');

  const providerStatus = () => presenterProviderStatus(env);
  const runSpeech = (options) => {
    if (synthesize === synthesizeSpeech) return synthesizeSpeech({ ...options, env });
    return synthesize(options);
  };

  async function submitJob({ userId, input = {}, imageUrl = null }) {
    if (!userId) throw new PresenterValidationError('Sign in to use the Full-Body Presenter.', 'unauthenticated');
    const normalized = await validatePresenterInput(repo, userId, input);
    const pricing = presenterPricing(env);
    const estimatedCostKobo = estimatePresenterCostKobo(normalized.estimatedSeconds, env, normalized.script.length);

    if (normalized.idempotencyKey) {
      const existing = await repo.findPresenterJobByIdempotencyKey(userId, normalized.idempotencyKey);
      if (existing) return { job: existing, duplicate: true, awaitingProvider: existing.status === 'awaiting_provider' };
    }

    const active = await repo.findActivePresenterJob(userId);
    if (active) return { job: active, duplicate: true, awaitingProvider: false };

    const base = {
      userId,
      idempotencyKey: normalized.idempotencyKey,
      providerId: HEYGEN_AVATAR_PROVIDER_ID,
      providerName: HEYGEN_AVATAR_PROVIDER_NAME,
      providerModel: HEYGEN_AVATAR_MODEL_NAME,
      engineModelId: HEYGEN_AVATAR_MODEL,
      resolution: PRESENTER_RESOLUTION,
      characterFileId: normalized.characterFileId,
      script: normalized.script,
      voiceId: normalized.voice.id,
      voiceName: normalized.voice.name,
      language: normalized.language.code,
      speakingStyle: normalized.style.id,
      motionPrompt: normalized.motionPrompt,
      motionExpressiveness: normalized.motionExpressiveness,
      estimatedSeconds: normalized.estimatedSeconds,
      estimatedCostKobo,
      isMock: Boolean(adapter.isMock),
      walletStatus: 'unreserved',
      reservedAmountKobo: 0,
      capturedAmountKobo: 0,
    };

    if (adapter.mode === 'disabled' || (!adapter.isMock && !adapter.live)) {
      const status = providerStatus();
      const job = await repo.createPresenterJob({
        ...base,
        status: 'awaiting_provider',
        providerStatus: 'not_connected',
        providerJobId: null,
        message: status.message,
      });
      return { job, duplicate: false, awaitingProvider: true, provider: status };
    }

    if (adapter.isMock) {
      let job = await repo.createPresenterJob({
        ...base,
        status: 'queued',
        providerStatus: 'queued',
        message: 'Test-only mock job accepted. No wallet funds were reserved.',
      });
      const submitted = await adapter.submit({
        image: { url: imageUrl || `test-fixture://${normalized.characterFileId}` },
        script: normalized.script,
        voice: normalized.voice,
        language: normalized.language,
        style: normalized.style,
        motionPrompt: normalized.motionPrompt,
        motionExpressiveness: normalized.motionExpressiveness,
      });
      job = await repo.updatePresenterJob(job.id, userId, {
        status: 'processing',
        providerStatus: submitted.providerStatus || 'processing',
        providerJobId: submitted.providerJobId || null,
        message: 'Mock provider returned a processing job (test only).',
      });
      return { job, duplicate: false, awaitingProvider: false, mock: true, provider: providerStatus() };
    }

    /* Live transport is reached only when the adapter's explicit safety gate
     * is enabled. Reserve before any paid speech or video provider call. */
    const jobId = randomUUID();
    const reservationReference = `fbp_reserve_${jobId}`;
    const reservation = await repo.reserveWallet({
      userId,
      amountKobo: estimatedCostKobo,
      reference: reservationReference,
      description: `Full-Body Presenter hold (${HEYGEN_AVATAR_MODEL_NAME})`,
    });
    if (!reservation.reserved) {
      throw new PresenterInsufficientFundsError(reservation.balanceKobo ?? 0, estimatedCostKobo);
    }

    let job = await repo.createPresenterJob({
      ...base,
      id: jobId,
      status: 'queued',
      providerStatus: 'queued',
      walletStatus: 'reserved',
      reservationReference,
      reservedAmountKobo: estimatedCostKobo,
      reservedAt: new Date().toISOString(),
      message: 'Generating the voice track. The estimated amount is held until a verified video is delivered.',
    });

    try {
      const spoken = await runSpeech({
        text: normalized.script,
        voiceId: normalized.voice.id,
        language: normalized.language.code,
        style: normalized.style.id,
      });
      const audioBuffer = spoken?.buffer;
      if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length < 44) {
        throw new ProviderError(
          'The voice provider did not return usable audio. No video was requested and the wallet hold was released.',
          { provider: 'text-to-speech', code: 'voice_generation_failed', status: 502 },
        );
      }
      const audioDurationSeconds = measureWavDurationMs(audioBuffer) / 1000;
      if (!Number.isFinite(audioDurationSeconds) || audioDurationSeconds <= 0) {
        throw new ProviderError(
          'The generated voice duration could not be measured. No video was requested and the wallet hold was released.',
          { provider: 'text-to-speech', code: 'voice_duration_invalid', status: 502 },
        );
      }
      if (audioDurationSeconds > PRESENTER_MAX_SECONDS) {
        return await failJob({
          jobId,
          userId,
          failureCode: 'duration_exceeds_limit',
          failure: `The generated voice is about ${Math.ceil(audioDurationSeconds)} seconds, exceeding the ${PRESENTER_MAX_SECONDS}-second limit. No video was requested and no charge was captured.`,
        });
      }
      if (!storage) throw new Error('Storage is required to archive generated presenter voices.');
      const audioKey = buildStorageKey({ userId, kind: 'generated_audio', extension: 'wav', id: `${jobId}-presenter` });
      await storage.putObject({ key: audioKey, body: audioBuffer, contentType: 'audio/wav' });
      const audioFile = await repo.createFile({
        userId,
        kind: 'generated_audio',
        storageProvider: storage.mode || 'private',
        storageKey: audioKey,
        mimeType: 'audio/wav',
        sizeBytes: audioBuffer.length,
        originalName: `full-body-presenter-${jobId}.wav`,
        generationId: null,
      });
      const signedAudio = await storage.signedGetUrl({ key: audioKey, expiresInSeconds: 3600 });
      const audioUrl = typeof signedAudio === 'string' ? signedAudio : signedAudio?.url;
      if (!audioUrl) throw new Error('Unable to create a private time-limited URL for the generated voice.');

      job = await repo.updatePresenterJob(job.id, userId, {
        audioFileId: audioFile.id,
        estimatedSeconds: Math.max(1, Math.ceil(audioDurationSeconds)),
        message: 'Voice generated. Submitting the reference image and generated audio to HeyGen.',
      });

      const submitted = await adapter.submit({
        image: { url: imageUrl },
        audio: { url: audioUrl },
        script: normalized.script,
        voice: normalized.voice,
        language: normalized.language,
        style: normalized.style,
        motionPrompt: normalized.motionPrompt,
        motionExpressiveness: normalized.motionExpressiveness,
      });
      job = await repo.updatePresenterJob(job.id, userId, {
        status: 'processing',
        providerStatus: submitted.providerStatus || 'processing',
        providerJobId: submitted.providerJobId || null,
        message: 'HeyGen is rendering your Full-Body Presenter video. The estimated amount remains held until the video is verified and archived.',
      });
      return { job, duplicate: false, awaitingProvider: false, provider: providerStatus() };
    } catch (error) {
      await failJob({
        jobId: job.id,
        userId,
        failureCode: error.code || 'provider_submit_failed',
        failure: error.message || 'The provider rejected the request.',
        lastProviderError: error.message || null,
      });
      throw error;
    }
  }

  async function completeJob({ jobId, userId, result = {} }) {
    const job = await repo.getPresenterJob(jobId, userId);
    if (!job) throw new PresenterNotFoundError();
    if (job.status === 'completed') return { job, duplicate: true };
    if (['failed', 'released'].includes(job.status)) {
      throw new PresenterValidationError('A failed or released job cannot be completed.', 'job_already_closed');
    }
    if (result.providerStatus !== 'completed') {
      throw new PresenterValidationError('The provider result is not complete yet.', 'provider_not_completed');
    }

    const hasProviderDuration = result.durationSeconds !== undefined && result.durationSeconds !== null;
    if (!hasProviderDuration && !job.isMock) {
      return failJob({
        jobId,
        userId,
        failureCode: 'invalid_duration',
        failure: 'HeyGen reported completion without a valid video duration. No charge was captured and the wallet hold was released.',
      });
    }
    const rawDuration = hasProviderDuration ? Number(result.durationSeconds) : Number(job.estimatedSeconds);
    if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
      return failJob({
        jobId,
        userId,
        failureCode: 'invalid_duration',
        failure: 'The provider did not return a valid video duration. No charge was captured and the wallet hold was released.',
      });
    }
    if (rawDuration > PRESENTER_MAX_SECONDS) {
      return failJob({
        jobId,
        userId,
        failureCode: 'duration_exceeds_limit',
        failure: `The provider returned ${rawDuration} seconds, exceeding the ${PRESENTER_MAX_SECONDS}-second limit. No charge was captured.`,
      });
    }
    const durationSeconds = Math.max(1, Math.round(rawDuration));

    const hasVideoBuffer = Buffer.isBuffer(result.videoBuffer) && result.videoBuffer.length > 0;
    if (!hasVideoBuffer && !job.isMock) {
      return failJob({
        jobId,
        userId,
        failureCode: 'missing_video',
        failure: 'HeyGen reported completion without a downloadable video file. No charge was captured and the wallet hold was released.',
      });
    }

    let videoFileId = null;
    let videoUrl = job.isMock && result.videoUrl ? String(result.videoUrl) : null;
    if (hasVideoBuffer) {
      const mimeType = result.mimeType || sniffMime(result.videoBuffer) || 'video/mp4';
      if (mimeType !== 'video/mp4') {
        throw new PresenterValidationError('The completed video must be an MP4 file.', 'invalid_video_fixture');
      }
      if (!storage) throw new Error('Storage is required to archive completed presenter videos.');
      const storageKey = buildStorageKey({ userId, kind: 'video', extension: 'mp4', id: `${job.id}-presenter` });
      try {
        await storage.putObject({ key: storageKey, body: result.videoBuffer, contentType: mimeType });
      } catch (error) {
        return failJob({
          jobId,
          userId,
          failureCode: 'storage_archive_failed',
          failure: 'The completed video could not be archived privately. No charge was captured and the wallet hold was released.',
          lastProviderError: error?.message || null,
        });
      }
      const file = await repo.createFile({
        userId,
        kind: 'video',
        storageProvider: storage.mode || 'private',
        storageKey,
        mimeType,
        sizeBytes: result.videoBuffer.length,
        originalName: result.originalName || `full-body-presenter-${job.id}.mp4`,
        generationId: null,
      });
      videoFileId = file.id;
    }

    let walletPatch = {};
    if (!job.isMock && job.walletStatus === 'reserved' && job.reservationReference) {
      const captured = await repo.captureWallet({ userId, reference: job.reservationReference });
      if (!captured.captured) {
        return failJob({
          jobId,
          userId,
          failureCode: 'wallet_capture_failed',
          failure: 'The wallet hold could not be captured. The job was released and refunded.',
        });
      }
      walletPatch = {
        walletStatus: 'captured',
        capturedAmountKobo: captured.capturedKobo,
        capturedAt: new Date().toISOString(),
      };
    }

    const updated = await repo.updatePresenterJob(jobId, userId, {
      ...walletPatch,
      status: 'completed',
      providerStatus: 'completed',
      durationSeconds,
      videoFileId,
      videoUrl,
      message: job.isMock
        ? 'Test-only mock completed. No wallet charge was made.'
        : 'Your Full-Body Presenter video is completed and archived privately.',
      failure: null,
      failureCode: null,
      lastProviderError: null,
      completedAt: new Date().toISOString(),
    });
    return { job: updated, duplicate: false };
  }

  async function syncJob({ jobId, userId }) {
    const job = await repo.getPresenterJob(jobId, userId);
    if (!job) throw new PresenterNotFoundError();
    if (job.status === 'completed') return { job, duplicate: true };
    if (job.status === 'failed' || job.status === 'released') return { job, duplicate: true };
    if (job.isMock) {
      throw new PresenterValidationError('Mock jobs cannot be synchronized with a live provider.', 'mock_job_no_provider_sync');
    }
    if (!job.providerJobId || !adapter.live) return { job };

    let remote;
    try {
      remote = await adapter.fetchStatus(job.providerJobId);
    } catch (error) {
      if (error?.retryable) throw error;
      return failJob({
        jobId,
        userId,
        failureCode: error?.code || 'provider_status_failed',
        failure: error?.message || 'HeyGen status check failed. No charge was captured and the wallet hold was released.',
        lastProviderError: error?.message || null,
      });
    }

    if (remote.providerStatus === 'failed' || remote.providerStatus === 'cancelled') {
      return failJob({
        jobId,
        userId,
        failureCode: remote.failureCode || 'generation_failed',
        failure: remote.failure || 'HeyGen could not complete the video. No charge was captured and any wallet hold was released.',
        lastProviderError: remote.failureCode || remote.providerStatus,
      });
    }

    if (remote.providerStatus !== 'completed') {
      const updated = await repo.updatePresenterJob(jobId, userId, {
        status: 'processing',
        providerStatus: remote.providerStatus || 'processing',
        message: 'HeyGen is still rendering your Full-Body Presenter video. The wallet hold remains in place.',
      });
      return { job: updated, duplicate: false };
    }

    if (!Number.isFinite(Number(remote.durationSeconds)) || Number(remote.durationSeconds) <= 0) {
      return failJob({
        jobId,
        userId,
        failureCode: 'invalid_duration',
        failure: 'HeyGen reported completion without a valid video duration. No charge was captured and the wallet hold was released.',
      });
    }
    if (Number(remote.durationSeconds) > PRESENTER_MAX_SECONDS) {
      return failJob({
        jobId,
        userId,
        failureCode: 'duration_exceeds_limit',
        failure: `The provider returned ${Number(remote.durationSeconds)} seconds, exceeding the ${PRESENTER_MAX_SECONDS}-second limit. No charge was captured.`,
      });
    }

    let videoBuffer = remote.videoBuffer;
    let videoMimeType = remote.mimeType || null;
    if (!Buffer.isBuffer(videoBuffer) || videoBuffer.length === 0) {
      if (!remote.videoUrl) {
        return failJob({
          jobId,
          userId,
          failureCode: 'missing_video',
          failure: 'HeyGen reported completion without a downloadable video URL. No charge was captured and the wallet hold was released.',
        });
      }
      try {
        const downloaded = await adapter.downloadVideo(remote.videoUrl);
        if (Buffer.isBuffer(downloaded)) {
          videoBuffer = downloaded;
        } else {
          videoBuffer = downloaded?.buffer;
          videoMimeType = downloaded?.mimeType || videoMimeType;
        }
      } catch (error) {
        if (error?.retryable) throw error;
        return failJob({
          jobId,
          userId,
          failureCode: error?.code || 'video_download_failed',
          failure: error?.message || 'The completed video could not be downloaded from HeyGen. No charge was captured and the wallet hold was released.',
          lastProviderError: error?.message || null,
        });
      }
    }

    return completeJob({
      jobId,
      userId,
      result: {
        ...remote,
        providerStatus: 'completed',
        videoBuffer,
        mimeType: videoMimeType,
        videoUrl: null,
      },
    });
  }

  async function failJob({ jobId, userId, failureCode = 'generation_failed', failure = 'The render did not complete.', lastProviderError = null }) {
    const job = await repo.getPresenterJob(jobId, userId);
    if (!job) throw new PresenterNotFoundError();
    if (job.status === 'completed') return { job, duplicate: true };
    if (job.walletStatus === 'released') {
      return { job, duplicate: true };
    }

    let walletPatch = {};
    if (job.walletStatus === 'reserved' && job.reservationReference) {
      const releaseReference = `fbp_release_${job.id}`;
      const released = await repo.releaseWallet({
        userId,
        reference: job.reservationReference,
        releaseReference,
        description: `Full-Body Presenter refund (${failureCode})`,
      });
      if (released.released) {
        walletPatch = {
          walletStatus: 'released',
          releaseReference,
          releasedAt: new Date().toISOString(),
        };
      }
    }

    const updated = await repo.updatePresenterJob(jobId, userId, {
      ...walletPatch,
      status: walletPatch.walletStatus === 'released' ? 'released' : 'failed',
      providerStatus: 'failed',
      failure,
      failureCode,
      lastProviderError,
      message: walletPatch.walletStatus === 'released' ? 'Generation failed and the wallet hold was released.' : failure,
    });
    return { job: updated, duplicate: false };
  }

  return {
    catalog: () => presenterCatalog(env),
    providerStatus,
    submitJob,
    completeJob,
    syncJob,
    failJob,
    async listJobs(userId, limit = 50) {
      return repo.listPresenterJobs(userId, limit);
    },
    async getJob(jobId, userId) {
      const job = await repo.getPresenterJob(jobId, userId);
      if (!job) throw new PresenterNotFoundError();
      return job;
    },
  };
}

export function defaultFullBodyPresenterService({ repo, storage, env = process.env }) {
  return createFullBodyPresenterService({
    repo,
    storage,
    adapter: createHeyGenAvatarAdapter({ env }),
    env,
  });
}
