/**
 * Row <-> object mapping for the Supabase (PostgreSQL) schema.
 *
 * Everything that reaches the routes and the browser uses the camelCase shape
 * defined here, so swapping the JSON fallback for Postgres does not change any
 * response the frontend already depends on.
 */

export const iso = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
};

export const numberOrZero = (value) => Number(value ?? 0);

/** Strip undefined keys so INSERT/UPDATE only touch supplied columns. */
export function defined(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// ── profiles ────────────────────────────────────────────────────────────────
export function toUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.full_name,
    email: row.email,
    passwordHash: row.password_hash,
    walletBalanceKobo: numberOrZero(row.wallet_balance_kobo),
    createdAt: iso(row.created_at),
  };
}

export function userInsert({ name, email, passwordHash }) {
  return { email, full_name: name, password_hash: passwordHash };
}

// ── generations ─────────────────────────────────────────────────────────────
const GENERATION_FIELDS = {
  id: 'id',
  userId: 'user_id',
  prompt: 'prompt',
  modelId: 'model_id',
  modelName: 'model_name',
  durationSeconds: 'duration_seconds',
  aspectRatio: 'aspect_ratio',
  status: 'status',
  estimatedCostKobo: 'estimated_cost_kobo',
  imageName: 'image_name',
  sourceFileId: 'source_file_id',
  videoFileId: 'video_file_id',
  videoUrl: 'video_url',
  providerTaskId: 'provider_task_id',
  providerId: 'provider_id',
  providerName: 'provider_name',
  providerModel: 'provider_model',
  providerStatus: 'provider_status',
  progress: 'progress',
  failure: 'failure',
  failureCode: 'failure_code',
  message: 'message',
  submittedAt: 'submitted_at',
  completedAt: 'completed_at',
  /* InfiniteTalk Fast + automatic voice (migration 0004) */
  script: 'script',
  voiceFileId: 'voice_file_id',
  voiceId: 'voice_id',
  voiceName: 'voice_name',
  languageCode: 'language_code',
  speakingStyle: 'speaking_style',
  audioDurationMs: 'audio_duration_ms',
  audioCharacters: 'audio_characters',
  audioCostKobo: 'audio_cost_kobo',
  chargedKobo: 'charged_kobo',
  refundedKobo: 'refunded_kobo',
  idempotencyKey: 'idempotency_key',
};

export function toGeneration(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    prompt: row.prompt,
    modelId: row.model_id,
    modelName: row.model_name,
    durationSeconds: row.duration_seconds,
    aspectRatio: row.aspect_ratio,
    status: row.status,
    estimatedCostKobo: numberOrZero(row.estimated_cost_kobo),
    imageName: row.image_name,
    sourceFileId: row.source_file_id,
    videoFileId: row.video_file_id,
    videoUrl: row.video_url,
    providerTaskId: row.provider_task_id,
    providerId: row.provider_id,
    providerName: row.provider_name,
    providerModel: row.provider_model,
    providerStatus: row.provider_status,
    progress: row.progress,
    failure: row.failure,
    failureCode: row.failure_code,
    message: row.message,
    submittedAt: iso(row.submitted_at),
    completedAt: iso(row.completed_at),
    script: row.script ?? null,
    voiceFileId: row.voice_file_id ?? null,
    voiceId: row.voice_id ?? null,
    voiceName: row.voice_name ?? null,
    languageCode: row.language_code ?? null,
    speakingStyle: row.speaking_style ?? null,
    audioDurationMs: row.audio_duration_ms == null ? null : Number(row.audio_duration_ms),
    audioCharacters: row.audio_characters == null ? null : Number(row.audio_characters),
    audioCostKobo: numberOrZero(row.audio_cost_kobo),
    chargedKobo: numberOrZero(row.charged_kobo),
    refundedKobo: numberOrZero(row.refunded_kobo),
    idempotencyKey: row.idempotency_key ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function generationColumns(obj) {
  const out = {};
  for (const [key, column] of Object.entries(GENERATION_FIELDS)) {
    if (obj[key] !== undefined) out[column] = obj[key];
  }
  return out;
}

// ── advertising jobs ────────────────────────────────────────────────────────
const ADVERTISING_FIELDS = {
  userId: 'user_id',
  title: 'title',
  adPrompt: 'ad_prompt',
  script: 'script',
  durationSeconds: 'duration_seconds',
  voiceId: 'voice_id',
  avatarFileId: 'avatar_file_id',
  avatarName: 'avatar_name',
  productFileId: 'product_file_id',
  productName: 'product_name',
  adMode: 'ad_mode',
  presenterMode: 'presenter_mode',
  status: 'status',
  providerId: 'provider_id',
  providerName: 'provider_name',
  providerModel: 'provider_model',
  providerTaskId: 'provider_task_id',
  providerStatus: 'provider_status',
  progress: 'progress',
  videoFileId: 'video_file_id',
  videoUrl: 'video_url',
  thumbnailUrl: 'thumbnail_url',
  priceKobo: 'price_kobo',
  failure: 'failure',
  failureCode: 'failure_code',
  message: 'message',
  submittedAt: 'submitted_at',
  completedAt: 'completed_at',
};

export function toAdvertisingJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    adPrompt: row.ad_prompt,
    script: row.script,
    durationSeconds: row.duration_seconds,
    voiceId: row.voice_id,
    avatarFileId: row.avatar_file_id,
    avatarName: row.avatar_name,
    productFileId: row.product_file_id,
    productName: row.product_name,
    adMode: row.ad_mode || 'product_advertisement',
    presenterMode: row.presenter_mode || null,
    status: row.status,
    providerId: row.provider_id,
    providerName: row.provider_name,
    providerModel: row.provider_model,
    providerTaskId: row.provider_task_id,
    providerStatus: row.provider_status,
    progress: row.progress,
    videoFileId: row.video_file_id,
    videoUrl: row.video_url,
    thumbnailUrl: row.thumbnail_url,
    priceKobo: row.price_kobo === null || row.price_kobo === undefined ? null : Number(row.price_kobo),
    failure: row.failure,
    failureCode: row.failure_code,
    message: row.message,
    submittedAt: iso(row.submitted_at),
    completedAt: iso(row.completed_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function advertisingColumns(obj) {
  const out = {};
  for (const [key, column] of Object.entries(ADVERTISING_FIELDS)) {
    if (obj[key] !== undefined) out[column] = obj[key];
  }
  return out;
}

// ── media files ─────────────────────────────────────────────────────────────
export function toFile(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    storageProvider: row.storage_provider,
    storageKey: row.storage_key,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes ?? 0),
    originalName: row.original_name,
    generationId: row.generation_id,
    createdAt: iso(row.created_at),
  };
}

export function fileColumns(obj) {
  return defined({
    user_id: obj.userId,
    kind: obj.kind,
    storage_provider: obj.storageProvider,
    storage_key: obj.storageKey,
    mime_type: obj.mimeType,
    size_bytes: obj.sizeBytes,
    original_name: obj.originalName,
    generation_id: obj.generationId,
  });
}

// ── wallet ledger ───────────────────────────────────────────────────────────
export function toTransaction(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    amountKobo: Number(row.amount_kobo ?? 0),
    status: row.status,
    reference: row.reference,
    description: row.description,
    createdAt: iso(row.created_at),
  };
}

export function transactionColumns(obj) {
  return defined({
    user_id: obj.userId,
    kind: obj.kind,
    amount_kobo: obj.amountKobo,
    status: obj.status,
    reference: obj.reference,
    description: obj.description,
  });
}

// ── full-body presenter jobs ────────────────────────────────────────────────
const PRESENTER_FIELDS = {
  id: 'id',
  userId: 'user_id',
  idempotencyKey: 'idempotency_key',
  providerId: 'provider_id',
  providerName: 'provider_name',
  providerModel: 'provider_model',
  engineModelId: 'engine_model_id',
  resolution: 'resolution',
  status: 'status',
  characterFileId: 'character_file_id',
  script: 'script',
  voiceId: 'voice_id',
  voiceName: 'voice_name',
  language: 'language',
  speakingStyle: 'speaking_style',
  motionPrompt: 'motion_prompt',
  motionExpressiveness: 'motion_expressiveness',
  estimatedSeconds: 'estimated_seconds',
  durationSeconds: 'duration_seconds',
  estimatedCostKobo: 'estimated_cost_kobo',
  isMock: 'is_mock',
  providerJobId: 'provider_job_id',
  providerStatus: 'provider_status',
  audioFileId: 'audio_file_id',
  videoFileId: 'video_file_id',
  videoUrl: 'video_url',
  thumbnailUrl: 'thumbnail_url',
  message: 'message',
  failure: 'failure',
  failureCode: 'failure_code',
  lastProviderError: 'last_provider_error',
  walletStatus: 'wallet_status',
  reservationReference: 'reservation_reference',
  reservedAmountKobo: 'reserved_amount_kobo',
  capturedAmountKobo: 'captured_amount_kobo',
  releaseReference: 'release_reference',
  reservedAt: 'reserved_at',
  capturedAt: 'captured_at',
  releasedAt: 'released_at',
  completedAt: 'completed_at',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

export function toPresenterJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    idempotencyKey: row.idempotency_key || null,
    providerId: row.provider_id,
    providerName: row.provider_name,
    providerModel: row.provider_model,
    engineModelId: row.engine_model_id,
    resolution: row.resolution,
    status: row.status,
    characterFileId: row.character_file_id || null,
    script: row.script,
    voiceId: row.voice_id,
    voiceName: row.voice_name || null,
    language: row.language || 'en',
    speakingStyle: row.speaking_style || null,
    motionPrompt: row.motion_prompt,
    motionExpressiveness: row.motion_expressiveness,
    estimatedSeconds: Number(row.estimated_seconds ?? 0),
    durationSeconds: row.duration_seconds === null || row.duration_seconds === undefined ? null : Number(row.duration_seconds),
    estimatedCostKobo: Number(row.estimated_cost_kobo ?? 0),
    isMock: Boolean(row.is_mock),
    providerJobId: row.provider_job_id || null,
    providerStatus: row.provider_status || null,
    audioFileId: row.audio_file_id || null,
    videoFileId: row.video_file_id || null,
    videoUrl: row.video_url || null,
    thumbnailUrl: row.thumbnail_url || null,
    message: row.message || null,
    failure: row.failure || null,
    failureCode: row.failure_code || null,
    lastProviderError: row.last_provider_error || null,
    walletStatus: row.wallet_status || 'unreserved',
    reservationReference: row.reservation_reference || null,
    reservedAmountKobo: Number(row.reserved_amount_kobo ?? 0),
    capturedAmountKobo: Number(row.captured_amount_kobo ?? 0),
    releaseReference: row.release_reference || null,
    reservedAt: iso(row.reserved_at),
    capturedAt: iso(row.captured_at),
    releasedAt: iso(row.released_at),
    completedAt: iso(row.completed_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function presenterJobColumns(obj) {
  const out = {};
  for (const [key, column] of Object.entries(PRESENTER_FIELDS)) {
    if (obj[key] !== undefined) out[column] = obj[key];
  }
  return out;
}
