/**
 * Multi-provider video registry (server-side only).
 *
 * Each studio card keeps its own name, vendor and Naira price, and is routed to
 * the official API of the version printed on the card:
 *
 *   veo-3-fast   -> Google Vertex AI     veo-3.0-fast-generate-001
 *   kling-2-1    -> Kling API            kling-v2-1
 *   runway-gen4  -> Runway Dev API       gen4_turbo
 *   luma-ray-2   -> Luma API             ray-2
 *   seedance-1   -> BytePlus ModelArk    seedance-1-0-pro-250528
 *
 * Two honesty rules live here:
 *  - A card is never re-pointed at a different version to make it work. When a
 *    provider does not serve the card's version, or cannot produce the duration
 *    the customer bought, the job is refused with a reason instead of being
 *    quietly downgraded.
 *  - Nothing is marked queued/completed unless a provider really answered.
 *
 * Every credential is read from the server environment inside the adapters.
 * videoProviderStatus() returns names, booleans and messages only — never a key.
 */
import {
  RUNWAY_DEFAULT_API_VERSION,
  RUNWAY_MODEL_IDS,
  RunwayError,
  createImageToVideoTask,
  normalizeTask,
  retrieveTask,
  runwayCredentials,
} from './runway.js';
import {
  GOOGLE_PROVIDER_NAME,
  GOOGLE_REQUIRED_ENV,
  GOOGLE_OPTIONAL_ENV,
  GOOGLE_VEO_MODEL_ID,
  createVeoJob,
  fetchVeoOperation,
  googleCredentials,
} from './providers/google.js';
import {
  KLING_MODEL_ID,
  KLING_PROVIDER_NAME,
  KLING_REQUIRED_ENV,
  KLING_OPTIONAL_ENV,
  createKlingJob,
  fetchKlingTask,
  klingCredentials,
} from './providers/kling.js';
import {
  LUMA_MODEL_ID,
  LUMA_PROVIDER_NAME,
  LUMA_REQUIRED_ENV,
  LUMA_OPTIONAL_ENV,
  createLumaJob,
  fetchLumaGeneration,
  lumaCredentials,
} from './providers/luma.js';
import {
  SEEDANCE_MODEL_ID,
  SEEDANCE_PROVIDER_NAME,
  SEEDANCE_REQUIRED_ENV,
  SEEDANCE_OPTIONAL_ENV,
  createSeedanceJob,
  fetchSeedanceTask,
  seedanceCredentials,
} from './providers/seedance.js';
import { imageParts } from './providers/base.js';
import { MediaHostingError, hostImageForProvider, saveMediaBase64 } from '../media.js';

/** Kept for backwards compatibility with older imports. */
export const PROVIDER_ID = 'multi-provider';
export const PROVIDER_NAME = 'Official provider APIs';

export class ProviderNotConnectedError extends Error {
  constructor(message, { providerId = null, code = 'provider_not_connected' } = {}) {
    super(message);
    this.name = 'ProviderNotConnectedError';
    this.code = code;
    this.providerId = providerId;
  }
}

export class ProviderModelUnavailableError extends Error {
  constructor(message, { providerId = null, code = 'provider_model_unavailable' } = {}) {
    super(message);
    this.name = 'ProviderModelUnavailableError';
    this.code = code;
    this.providerId = providerId;
  }
}

/* ------------------------------------------------------------------ */
/* adapters                                                           */
/* ------------------------------------------------------------------ */

function runwayRatio(aspectRatio) {
  if (aspectRatio === '9:16') return '720:1280';
  if (aspectRatio === '1:1') return '960:960';
  return '1280:720';
}

function plainRatio(aspectRatio) {
  return aspectRatio === '9:16' || aspectRatio === '1:1' ? aspectRatio : '16:9';
}

export const PROVIDERS = {
  google: {
    id: 'google',
    name: GOOGLE_PROVIDER_NAME,
    model: GOOGLE_VEO_MODEL_ID,
    requiredEnv: GOOGLE_REQUIRED_ENV,
    optionalEnv: GOOGLE_OPTIONAL_ENV,
    imageTransport: 'base64',
    credentials: googleCredentials,
    async submit({ credentials, generation, image }) {
      return createVeoJob({
        credentials,
        promptText: generation.prompt,
        image,
        durationSeconds: generation.durationSeconds,
        aspectRatio: plainRatio(generation.aspectRatio),
      });
    },
    async poll({ credentials, generation }) {
      const { normalized } = await fetchVeoOperation({
        credentials,
        operationName: generation.providerTaskId,
      });
      return normalized;
    },
  },

  kling: {
    id: 'kling',
    name: KLING_PROVIDER_NAME,
    model: KLING_MODEL_ID,
    requiredEnv: KLING_REQUIRED_ENV,
    optionalEnv: KLING_OPTIONAL_ENV,
    imageTransport: 'base64',
    credentials: klingCredentials,
    async submit({ credentials, generation, image }) {
      return createKlingJob({
        credentials,
        promptText: generation.prompt,
        image,
        durationSeconds: generation.durationSeconds,
      });
    },
    async poll({ credentials, generation }) {
      const { normalized } = await fetchKlingTask({
        credentials,
        taskId: generation.providerTaskId,
      });
      return normalized;
    },
  },

  runway: {
    id: 'runway',
    name: 'Runway Dev',
    model: 'gen4_turbo',
    requiredEnv: ['RUNWAYML_API_SECRET'],
    optionalEnv: ['RUNWAY_API_VERSION', 'RUNWAY_API_BASE_URL'],
    imageTransport: 'dataUrl',
    credentials: runwayCredentials,
    async submit({ credentials, route, generation }) {
      return createImageToVideoTask({
        credentials,
        model: route.providerModel,
        /* Runway accepts the data: URI directly. */
        promptImage: generation.imageDataUrl,
        promptText: generation.prompt,
        ratio: runwayRatio(generation.aspectRatio),
        durationSeconds: generation.durationSeconds,
      });
    },
    async poll({ credentials, generation }) {
      const { normalized } = await retrieveTask({
        credentials,
        taskId: generation.providerTaskId,
      });
      return normalized;
    },
  },

  luma: {
    id: 'luma',
    name: LUMA_PROVIDER_NAME,
    model: LUMA_MODEL_ID,
    requiredEnv: LUMA_REQUIRED_ENV,
    optionalEnv: LUMA_OPTIONAL_ENV,
    /* Luma fetches the frame itself, so it must be a public URL. */
    imageTransport: 'publicUrl',
    credentials: lumaCredentials,
    async submit({ credentials, generation, image }) {
      return createLumaJob({
        credentials,
        promptText: generation.prompt,
        imageUrl: image.publicUrl,
        durationSeconds: generation.durationSeconds,
        aspectRatio: plainRatio(generation.aspectRatio),
      });
    },
    async poll({ credentials, generation }) {
      const { normalized } = await fetchLumaGeneration({
        credentials,
        generationId: generation.providerTaskId,
      });
      return normalized;
    },
  },

  byteplus: {
    id: 'byteplus',
    name: SEEDANCE_PROVIDER_NAME,
    model: SEEDANCE_MODEL_ID,
    requiredEnv: SEEDANCE_REQUIRED_ENV,
    optionalEnv: SEEDANCE_OPTIONAL_ENV,
    imageTransport: 'dataUrl',
    credentials: seedanceCredentials,
    async submit({ credentials, generation, image }) {
      return createSeedanceJob({
        credentials,
        promptText: generation.prompt,
        image,
        durationSeconds: generation.durationSeconds,
        aspectRatio: plainRatio(generation.aspectRatio),
      });
    },
    async poll({ credentials, generation }) {
      const { normalized } = await fetchSeedanceTask({
        credentials,
        taskId: generation.providerTaskId,
      });
      return normalized;
    },
  },
};

/* ------------------------------------------------------------------ */
/* card -> provider routing                                           */
/* ------------------------------------------------------------------ */

export const MODEL_ROUTES = {
  'veo-3-fast': {
    providerId: 'google',
    providerModel: GOOGLE_VEO_MODEL_ID,
    providerLabel: 'Veo 3 Fast',
    /*
     * Vertex AI renders Veo 3 Fast at 4, 6 or 8 seconds. The approved studio
     * option for this card is the 8-second length, which is the only one Google
     * also serves at 1080p. 4 and 6 seconds are not offered. Google's newer
     * veo-3.1 ids are a different version and are never swapped in.
     */
    enabled: true,
    durations: [8],
    available: ['veo-3.0-fast-generate-001', 'veo-3.0-generate-001', 'veo-3.1-fast-generate-001'],
    note:
      'Google Vertex AI renders Veo 3 Fast at 4, 6 or 8 seconds; this card offers the approved 8-second option and 1080p output. The newer veo-3.1 models are a different version and are not substituted automatically.',
  },
  'kling-2-1': {
    providerId: 'kling',
    providerModel: KLING_MODEL_ID,
    providerLabel: 'Kling 2.1',
    enabled: true,
    durations: [5, 10],
    available: ['kling-v2-1', 'kling-v2-1-master'],
    note: null,
  },
  'runway-gen4': {
    providerId: 'runway',
    providerModel: 'gen4_turbo',
    providerLabel: 'Runway Gen-4 Turbo',
    enabled: true,
    durations: [5, 10],
    available: RUNWAY_MODEL_IDS,
    note: null,
  },
  'luma-ray-2': {
    providerId: 'luma',
    providerModel: LUMA_MODEL_ID,
    providerLabel: 'Luma Ray 2',
    enabled: true,
    /*
     * Ray 2 renders 5 or 9 seconds, and both approved lengths are offered on
     * this card. Anything else is refused rather than trimmed.
     */
    durations: [5, 9],
    available: ['ray-2', 'ray-flash-2'],
    note:
      'Luma Ray 2 renders 5 or 9 second clips, so this card offers both and refuses any other length instead of trimming it. Luma also needs PUBLIC_BASE_URL so the uploaded frame can be hosted for it.',
  },
  'seedance-1': {
    providerId: 'byteplus',
    providerModel: SEEDANCE_MODEL_ID,
    providerLabel: 'Seedance 1.0 Pro',
    enabled: true,
    durations: [5, 10],
    available: ['seedance-1-0-pro-250528', 'seedance-1-0-lite-i2v-250428'],
    note: null,
  },
};

/* ------------------------------------------------------------------ */
/* public (redacted) status                                           */
/* ------------------------------------------------------------------ */

function missingEnvFor(requiredEnv) {
  return requiredEnv.filter((name) => !String(process.env[name] || '').trim());
}

function providerStatus(providerId) {
  const provider = PROVIDERS[providerId];
  const credentials = provider.credentials();
  const missingEnv = missingEnvFor(provider.requiredEnv);
  return {
    id: provider.id,
    name: provider.name,
    model: provider.model,
    configured: Boolean(credentials.configured),
    keySource: credentials.keySource || null,
    requiredEnv: provider.requiredEnv,
    optionalEnv: provider.optionalEnv,
    missingEnv,
    imageTransport: provider.imageTransport,
    note: credentials.configured
      ? null
      : `${provider.name} is not configured yet. Add ${provider.requiredEnv.join(' + ')} in Settings → Environment variables.`,
  };
}

export function resolveRoute(modelId) {
  const route = MODEL_ROUTES[modelId];
  if (!route) return null;
  const provider = PROVIDERS[route.providerId];
  const credentials = provider.credentials();
  return {
    modelId,
    enabled: route.enabled !== false,
    providerId: provider.id,
    providerName: provider.name,
    providerModel: route.providerModel,
    providerLabel: route.providerLabel || route.providerModel,
    durations: route.durations || null,
    available: route.available || [],
    note: route.note || null,
    configured: Boolean(credentials.configured),
    requiredEnv: provider.requiredEnv,
  };
}

export function isModelEnabled(modelId) {
  return Boolean(resolveRoute(modelId)?.enabled);
}

export function isProviderConfigured(providerId) {
  const provider = PROVIDERS[providerId];
  if (!provider) return false;
  return Boolean(provider.credentials().configured);
}

/** True when the provider that owns this job's card is ready to be polled. */
export function providerConfiguredForGeneration(generation) {
  const providerId =
    generation?.providerId || MODEL_ROUTES[generation?.modelId]?.providerId || null;
  return isProviderConfigured(providerId);
}

export function videoProviderStatus() {
  const providers = {};
  for (const id of Object.keys(PROVIDERS)) providers[id] = providerStatus(id);

  const configuredProviders = Object.values(providers)
    .filter((provider) => provider.configured)
    .map((provider) => provider.id);

  const models = Object.entries(MODEL_ROUTES).map(([modelId, route]) => {
    const provider = providers[route.providerId];
    const ready = route.enabled !== false && provider.configured;
    return {
      modelId,
      providerId: route.providerId,
      providerName: provider.name,
      providerModel: route.providerModel,
      providerLabel: route.providerLabel || route.providerModel,
      durations: route.durations || null,
      enabled: route.enabled !== false,
      configured: provider.configured,
      ready,
      reason: ready
        ? null
        : route.enabled === false
          ? route.note
          : `Add ${provider.requiredEnv.join(' + ')} to enable ${provider.name}.`,
    };
  });

  const waiting = Object.values(providers)
    .filter((provider) => !provider.configured)
    .map((provider) => provider.name);

  const note =
    configuredProviders.length === 0
      ? `No video provider is connected yet. Add ${[...new Set(models.map((model) => providers[model.providerId].requiredEnv).flat())].join(', ')} on the server. Jobs are saved without being sent anywhere until then.`
      : waiting.length === 0
        ? `Connected to ${configuredProviders.length} providers. Cards still marked unavailable have a version or duration their provider cannot serve.`
        : `Connected to ${Object.values(providers)
            .filter((provider) => provider.configured)
            .map((provider) => provider.name)
            .join(', ')}. Waiting on ${waiting.join(', ')}.`;

  return {
    provider: PROVIDER_ID,
    name: PROVIDER_NAME,
    connected: configuredProviders.length > 0,
    configuredProviders,
    providers,
    models,
    readyModels: models.filter((model) => model.ready).map((model) => model.modelId),
    unavailableModels: models
      .filter((model) => !model.ready)
      .map((model) => ({ modelId: model.modelId, reason: model.reason })),
    requiredEnv: [...new Set(Object.values(providers).flatMap((provider) => provider.requiredEnv))],
    optionalEnv: [...new Set(Object.values(providers).flatMap((provider) => provider.optionalEnv))],
    apiVersion: RUNWAY_DEFAULT_API_VERSION,
    note,
  };
}

/* ------------------------------------------------------------------ */
/* job boundary                                                       */
/* ------------------------------------------------------------------ */

function durationRefusal(route, provider, durationSeconds) {
  const served = route.durations || [];
  if (!served.length || served.includes(durationSeconds)) return null;
  return `${route.providerLabel} on ${provider.name} renders ${served
    .map((seconds) => `${seconds}`)
    .join(' or ')} second clips. A ${durationSeconds}-second order is refused rather than trimmed.`;
}

/**
 * Submits one generation to the provider that owns its card. Returns the real
 * provider task id, or throws so the caller records an honest status.
 */
export async function submitVideoJob({ generation, model }) {
  const route = resolveRoute(generation?.modelId || model?.id);
  if (!route) {
    throw new ProviderModelUnavailableError(
      'This card has no provider route configured, so the job was not sent anywhere.',
      { code: 'provider_route_missing' },
    );
  }

  const provider = PROVIDERS[route.providerId];
  const credentials = provider.credentials();

  if (!credentials.configured) {
    throw new ProviderNotConnectedError(
      `${provider.name} is not connected yet. Add ${provider.requiredEnv.join(' + ')} in Settings → Environment variables, then generate again.`,
      { providerId: provider.id, code: `${provider.id}_not_connected` },
    );
  }

  if (!route.enabled) {
    throw new ProviderModelUnavailableError(route.note || `${route.providerModel} is unavailable.`, {
      providerId: provider.id,
    });
  }

  const refusal = durationRefusal(route, provider, generation.durationSeconds);
  if (refusal) {
    throw new ProviderModelUnavailableError(refusal, {
      providerId: provider.id,
      code: 'provider_duration_unsupported',
    });
  }

  const parts = imageParts(generation.imageDataUrl);
  const image = { dataUrl: generation.imageDataUrl, ...(parts || {}) };

  if (provider.imageTransport === 'publicUrl') {
    try {
      image.publicUrl = await hostImageForProvider(generation);
    } catch (error) {
      if (error instanceof MediaHostingError) {
        throw new ProviderNotConnectedError(error.message, {
          providerId: provider.id,
          code: error.code,
        });
      }
      throw error;
    }
  }

  const job = await provider.submit({ credentials, route, generation, image });

  return {
    providerTaskId: job.providerTaskId,
    providerId: provider.id,
    providerName: provider.name,
    providerModel: route.providerModel,
    providerLabel: route.providerLabel,
  };
}

/**
 * Polls the provider that owns the job. Google hands back the finished file as
 * base64, which is written to the media store so the browser gets a real URL.
 */
export async function fetchJobStatus(generation) {
  const providerId =
    generation?.providerId || MODEL_ROUTES[generation?.modelId]?.providerId || null;
  const provider = PROVIDERS[providerId];

  if (!provider) {
    throw new ProviderNotConnectedError('This job has no provider route recorded.', {
      code: 'provider_route_missing',
    });
  }
  if (!provider.credentials().configured) {
    throw new ProviderNotConnectedError(
      `${provider.name} is not connected, so this job cannot be refreshed.`,
      { providerId, code: `${providerId}_not_connected` },
    );
  }

  const normalized = await provider.poll({ credentials: provider.credentials(), generation });

  if (normalized?.status === 'completed' && !normalized.videoUrl && normalized.videoBase64) {
    const relative = await saveMediaBase64(
      normalized.videoBase64,
      normalized.videoMimeType || 'video/mp4',
    );
    return { ...normalized, videoUrl: relative, videoBase64: null };
  }

  return normalized;
}

export { RunwayError };
