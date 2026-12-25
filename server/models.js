/**
 * Model catalogue.
 *
 * The main AI Video Generator now offers exactly ONE model:
 *
 *   InfiniteTalk Fast — WaveSpeed AI  (wavespeed-ai/infinitetalk-fast)
 *
 * It renders a lip-synced talking video from one photo plus a generated speech
 * track. There is no duration picker any more: the length of the video is the
 * measured length of the generated audio, capped at 10 minutes (600 s).
 *
 * Pricing (shown before generation, never invented):
 *   WaveSpeed bills $0.015 per rendered second, minimum 3 seconds. The Naira
 *   price is that verified USD cost converted at NGN_PER_USD (default 1600,
 *   overridable from Settings → Environment variables).
 *   ElevenLabs Multilingual v2 bills $0.08 per 1,000 characters, converted the
 *   same way.
 */

export const CURRENCY = 'NGN';

export const MAX_DURATION_SECONDS = 600;
export const MIN_BILLED_SECONDS = 3;
export const WAVESPEED_USD_PER_SECOND_DEFAULT = 0.015;
export const TTS_USD_PER_1000_CHARS_DEFAULT = 0.08;
export const NGN_PER_USD_DEFAULT = 1600;

/* Preset buttons in the UI. The real length always comes from the audio. */
export const DURATIONS = [15, 30, 60, 120, 300, 600];

export const ASPECT_RATIOS = ['16:9', '9:16', '1:1'];

const positive = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

export function ngnPerUsd(env = process.env) {
  return positive(env.NGN_PER_USD, NGN_PER_USD_DEFAULT);
}

export function wavespeedUsdPerSecond(env = process.env) {
  return positive(env.WAVESPEED_USD_PER_SECOND, WAVESPEED_USD_PER_SECOND_DEFAULT);
}

export function ttsUsdPer1000Chars(env = process.env) {
  return positive(env.ELEVENLABS_USD_PER_1000_CHARS, TTS_USD_PER_1000_CHARS_DEFAULT);
}

export function nairaPerSecond(env = process.env) {
  return Math.round(wavespeedUsdPerSecond(env) * ngnPerUsd(env) * 100) / 100;
}

/*
 * Legacy cards: no longer selectable in the AI Video Generator (only
 * InfiniteTalk Fast is offered), but kept in the data model with their
 * original names, vendors, Naira per-second prices and approved durations so
 * nothing earlier is lost and Advertising/Drama keep working unchanged.
 */
export const LEGACY_MODELS = [
  {
    id: 'veo-3-fast',
    name: 'Veo 3 Fast',
    vendor: 'Google DeepMind',
    tagline: 'Cinematic motion with rich detail and camera direction.',
    badge: 'Cinematic',
    nairaPerSecond: 420,
    maxDuration: 8,
    durations: [8],
    selectable: false,
  },
  {
    id: 'kling-2-1',
    name: 'Kling 2.1',
    vendor: 'Kuaishou',
    tagline: 'Excellent for portraits, products and subtle movement.',
    badge: 'Popular',
    nairaPerSecond: 260,
    maxDuration: 10,
    durations: [5, 10],
    selectable: false,
  },
  {
    id: 'runway-gen4',
    name: 'Runway Gen-4',
    vendor: 'Runway',
    tagline: 'Filmic grade with consistent subjects across shots.',
    badge: 'Filmic',
    nairaPerSecond: 330,
    maxDuration: 10,
    durations: [5, 10],
    selectable: false,
  },
  {
    id: 'luma-ray-2',
    name: 'Luma Ray 2',
    vendor: 'Luma AI',
    tagline: 'Fast drafts and smooth, natural camera moves.',
    badge: 'Fast',
    nairaPerSecond: 210,
    maxDuration: 9,
    durations: [5, 9],
    selectable: false,
  },
  {
    id: 'seedance-1',
    name: 'Seedance 1.0',
    vendor: 'ByteDance',
    tagline: 'Budget-friendly clips built for social formats.',
    badge: 'Best value',
    nairaPerSecond: 150,
    maxDuration: 10,
    durations: [5, 10],
    selectable: false,
  },
];

export const MODELS = [
  ...LEGACY_MODELS,
  {
    id: 'infinitetalk-fast',
    name: 'InfiniteTalk Fast',
    vendor: 'WaveSpeed AI',
    providerId: 'wavespeed',
    providerName: 'WaveSpeed AI',
    providerModel: 'wavespeed-ai/infinitetalk-fast',
    tagline: 'Talking-avatar video with realistic lip sync from one photo and your generated voice.',
    badge: 'Only model',
    durations: null,
    minDuration: 1,
    maxDuration: MAX_DURATION_SECONDS,
    get nairaPerSecond() {
      return nairaPerSecond();
    },
    get usdPerSecond() {
      return wavespeedUsdPerSecond();
    },
  },
];

export function getModel(id) {
  return MODELS.find((model) => model.id === id || model.providerModel === id) || null;
}

/** Legacy cards keep their approved lists; InfiniteTalk Fast allows any length up to 600 s. */
export function durationsFor(model) {
  if (!model) return [];
  if (Array.isArray(model.durations)) return model.durations.slice();
  return Array.from({ length: MAX_DURATION_SECONDS }, (_, index) => index + 1);
}

export function supportsDuration(model, seconds) {
  const value = Number(seconds);
  if (!model || !Number.isFinite(value)) return false;
  if (Array.isArray(model.durations)) return model.durations.includes(value);
  return value >= 1 && value <= (model.maxDuration || MAX_DURATION_SECONDS);
}

/** "8 seconds" / "5 or 9 seconds" / "5, 8 or 10 seconds" */
export function formatDurations(list) {
  const values = (list || []).map((value) => Number(value));
  if (values.length === 0) return 'no durations';
  if (values.length === 1) return `${values[0]} seconds`;
  if (values.length > 6) return `up to ${Math.max(...values)} seconds`;
  return `${values.slice(0, -1).join(', ')} or ${values[values.length - 1]} seconds`;
}

/** Seconds WaveSpeed bills for: whole seconds, never less than 3, never over 600. */
export function billedSeconds(seconds) {
  const value = Math.ceil(Number(seconds) || 0);
  return Math.max(MIN_BILLED_SECONDS, Math.min(MAX_DURATION_SECONDS, value));
}

export function estimateCostKobo(model, durationSeconds, env = process.env) {
  if (!model) return 0;
  const rate = typeof model.nairaPerSecond === 'number' ? model.nairaPerSecond : nairaPerSecond(env);
  return Math.round(rate * billedSeconds(durationSeconds) * 100);
}

/** Cost of the generated speech: verified per-character provider price. */
export function estimateTtsCostKobo(characters, env = process.env) {
  const count = Math.max(1, Math.ceil(Number(characters) || 0));
  return Math.round((count / 1000) * ttsUsdPer1000Chars(env) * ngnPerUsd(env) * 100);
}

export function pricingConfig(env = process.env) {
  return {
    currency: CURRENCY,
    ngnPerUsd: ngnPerUsd(env),
    wavespeedUsdPerSecond: wavespeedUsdPerSecond(env),
    ttsUsdPer1000Chars: ttsUsdPer1000Chars(env),
    nairaPerSecond: nairaPerSecond(env),
    minBilledSeconds: MIN_BILLED_SECONDS,
    maxDurationSeconds: MAX_DURATION_SECONDS,
  };
}
