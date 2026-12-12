/**
 * AI video provider adapter — Runway Dev.
 *
 * Boundary: a generation record is created first, then submitted to Runway,
 * then polled and marked completed with a real video URL. The secret lives in
 * the server environment only (RUNWAYML_API_SECRET); nothing in this module is
 * imported by client code, and videoProviderStatus() returns a redacted shape
 * that is safe to serialise to the browser.
 *
 * Model routing is explicit: every studio card keeps its own name and price,
 * and is mapped (or deliberately left unmapped) to a Runway Dev model id. A
 * card that Runway does not serve is reported as unavailable instead of being
 * silently swapped for a different version.
 *
 * To connect: set RUNWAYML_API_SECRET in Settings -> Environment variables.
 * Optionally set RUNWAY_MODEL_MAP="veo-3-fast=veo3.1_fast,kling-2-1=kling3.0_standard"
 * to route a card to a Runway model without editing code.
 */
import {
  RUNWAY_MODEL_IDS,
  RunwayError,
  createImageToVideoTask,
  normalizeTask,
  retrieveTask,
  runwayCredentials,
} from './runway.js';

export const PROVIDER_ID = 'runway';
export const PROVIDER_NAME = 'Runway Dev';

export class ProviderNotConnectedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderNotConnectedError';
    this.code = 'video_provider_not_connected';
    this.status = 503;
  }
}

export class ProviderModelUnavailableError extends Error {
  constructor(message, { code = 'model_not_available_on_provider', available = [] } = {}) {
    super(message);
    this.name = 'ProviderModelUnavailableError';
    this.code = code;
    this.status = 409;
    this.available = available;
  }
}

/** Our aspect ratios -> Runway's `ratio` strings. */
const RATIO_MAP = { '16:9': '1280:720', '9:16': '720:1280', '1:1': '960:960' };

/**
 * Studio card id -> Runway Dev model. `enabled: false` means the card is kept
 * in the UI but cannot be submitted yet, because Runway does not serve that
 * exact version (or serves it under a different name/version).
 */
export const MODEL_ROUTES = {
  'runway-gen4': {
    providerModel: 'gen4_turbo',
    providerLabel: 'Gen-4 Turbo',
    durations: [5, 10],
    enabled: true,
    note: null,
  },
  'veo-3-fast': {
    providerModel: 'veo3.1_fast',
    providerLabel: 'Veo 3.1 Fast',
    durations: [4, 6, 8],
    enabled: false,
    note: 'Runway Dev serves Veo 3.1 Fast (veo3.1_fast) at 4, 6 or 8 seconds. The card is labelled Veo 3 Fast at 5/10 seconds — confirm the version and duration change before enabling.',
    available: ['veo3.1', 'veo3.1_fast'],
  },
  'kling-2-1': {
    providerModel: null,
    providerLabel: null,
    durations: [],
    enabled: false,
    note: 'Kling 2.1 is not served by Runway Dev. Its catalogue has Kling 2.5 Turbo Pro and Kling 3.0 Standard/Pro/4K.',
    available: ['kling2.5_turbo_pro', 'kling3.0_standard', 'kling3.0_pro', 'kling3.0_4k'],
  },
  'luma-ray-2': {
    providerModel: null,
    providerLabel: null,
    durations: [],
    enabled: false,
    note: 'Luma is not in the Runway Dev catalogue, so this card cannot render through Runway.',
    available: [],
  },
  'seedance-1': {
    providerModel: null,
    providerLabel: null,
    durations: [],
    enabled: false,
    note: 'Seedance 1.0 is not served by Runway Dev. Its catalogue has the Seedance 2.0 and 2.5 families.',
    available: ['seedance2', 'seedance2_fast', 'seedance2_mini', 'seedance2_5', 'seedance2_5_flash'],
  },
};

/** Optional env override, validated against the known Runway model ids. */
function envOverrides() {
  const raw = (process.env.RUNWAY_MODEL_MAP || '').trim();
  if (!raw) return { routes: {}, invalid: [] };
  const routes = {};
  const invalid = [];
  for (const pair of raw.split(',')) {
    const [cardId, providerModel] = pair.split('=').map((part) => (part || '').trim());
    if (!cardId || !providerModel) continue;
    if (!RUNWAY_MODEL_IDS.includes(providerModel)) {
      invalid.push(`${cardId}=${providerModel}`);
      continue;
    }
    routes[cardId] = { providerModel, source: 'RUNWAY_MODEL_MAP' };
  }
  return { routes, invalid };
}

/** Resolves one studio card to its Runway route (env override wins). */
export function resolveRoute(modelId) {
  const base = MODEL_ROUTES[modelId];
  if (!base) return null;
  const override = envOverrides().routes[modelId];
  if (!override) return { modelId, ...base };

  const durations = base.enabled ? base.durations : [5, 10];
  return {
    modelId,
    ...base,
    providerModel: override.providerModel,
    providerLabel: override.providerModel,
    enabled: true,
    overridden: true,
    durations,
    note: base.note ? `${base.note} Overridden by RUNWAY_MODEL_MAP to ${override.providerModel}.` : null,
  };
}

export function isModelEnabled(modelId) {
  const route = resolveRoute(modelId);
  return Boolean(route?.enabled && route.providerModel);
}

/**
 * Redacted integration state for the browser. Never includes the secret.
 */
export function videoProviderStatus() {
  const credentials = runwayCredentials();
  const overrides = envOverrides();
  const models = Object.keys(MODEL_ROUTES).map((modelId) => {
    const route = resolveRoute(modelId);
    return {
      modelId,
      enabled: Boolean(route.enabled && route.providerModel),
      providerModel: route.providerModel,
      providerLabel: route.providerLabel,
      durations: route.durations,
      note: route.note,
      available: route.available || [],
    };
  });
  const enabledModels = models.filter((model) => model.enabled).map((model) => model.modelId);

  return {
    provider: PROVIDER_ID,
    name: PROVIDER_NAME,
    /* connected === "a key is present"; it does not prove the key is valid. */
    connected: credentials.configured,
    configured: credentials.configured,
    keySource: credentials.keySource,
    apiVersion: credentials.apiVersion,
    baseUrl: credentials.baseUrl,
    requiredEnv: ['RUNWAYML_API_SECRET'],
    optionalEnv: ['RUNWAY_API_KEY', 'RUNWAY_MODEL_MAP', 'RUNWAY_API_BASE_URL', 'RUNWAY_API_VERSION'],
    enabledModels,
    models,
    invalidOverrides: overrides.invalid,
    note: credentials.configured
      ? 'Runway Dev is configured on the server. A job is only marked completed when Runway returns a video file.'
      : 'Runway Dev is not configured. Add RUNWAYML_API_SECRET to the server environment to enable real rendering; until then jobs are saved as "awaiting provider" and nothing is charged.',
  };
}

/**
 * Submits a generation to Runway. Returns the provider task id plus the
 * normalised first status. Throws honest, typed errors otherwise.
 */
export async function submitVideoJob({ generation, model }) {
  const credentials = runwayCredentials();
  if (!credentials.configured) {
    throw new ProviderNotConnectedError(
      'Video rendering is not connected yet. Add RUNWAYML_API_SECRET on the server, then try again. Your job was saved and no charge was made.',
    );
  }

  const route = resolveRoute(generation.modelId);
  if (!route) {
    throw new ProviderModelUnavailableError(`Unknown model "${generation.modelId}".`, {
      code: 'unknown_model',
    });
  }
  if (!route.enabled || !route.providerModel) {
    throw new ProviderModelUnavailableError(
      `${model?.name || generation.modelId} cannot be rendered yet: ${route.note || 'no Runway Dev model is mapped to this card.'}`,
      { available: route.available || [] },
    );
  }
  if (Array.isArray(route.durations) && route.durations.length && !route.durations.includes(generation.durationSeconds)) {
    throw new ProviderModelUnavailableError(
      `${model?.name || generation.modelId} renders at ${route.durations.join(' or ')} seconds on Runway Dev, not ${generation.durationSeconds}.`,
      { code: 'duration_not_supported_by_provider' },
    );
  }

  const ratio = RATIO_MAP[generation.aspectRatio] || RATIO_MAP['16:9'];
  const { providerTaskId } = await createImageToVideoTask({
    credentials,
    model: route.providerModel,
    promptImage: generation.imageDataUrl,
    promptText: generation.prompt,
    ratio,
    durationSeconds: generation.durationSeconds,
  });

  return {
    providerTaskId,
    providerModel: route.providerModel,
    ratio,
    status: 'queued',
  };
}

/** Refreshes one generation from Runway and returns the normalised status. */
export async function fetchJobStatus(generation) {
  const credentials = runwayCredentials();
  if (!credentials.configured) {
    throw new ProviderNotConnectedError('Runway Dev is not configured on the server.');
  }
  if (!generation.providerTaskId) {
    throw new ProviderModelUnavailableError('This job has no Runway task id yet.', {
      code: 'no_provider_task',
    });
  }
  const { normalized, task } = await retrieveTask({
    credentials,
    taskId: generation.providerTaskId,
  });
  return { ...normalized, providerStatus: normalized.providerStatus, taskId: task?.id || generation.providerTaskId };
}

export { RunwayError, normalizeTask };
