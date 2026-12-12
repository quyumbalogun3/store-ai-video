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
