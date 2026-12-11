/**
 * Model catalogue.
 *
 * Prices are Naira per rendered second and are shown to users as an estimate.
 * When a real provider is connected, keep this catalogue in sync with the
 * provider's own model ids (see server/services/videoProviders.js).
 */

export const CURRENCY = 'NGN';

/* The studio offers two clear durations; every model below supports both. */
export const DURATIONS = [5, 10];

export const ASPECT_RATIOS = ['16:9', '9:16', '1:1'];

export const MODELS = [
  {
    id: 'veo-3-fast',
    name: 'Veo 3 Fast',
    vendor: 'Google DeepMind',
    tagline: 'Cinematic motion with rich detail and camera direction.',
    badge: 'Cinematic',
    nairaPerSecond: 420,
    maxDuration: 10,
  },
  {
    id: 'kling-2-1',
    name: 'Kling 2.1',
    vendor: 'Kuaishou',
    tagline: 'Excellent for portraits, products and subtle movement.',
    badge: 'Most popular',
    nairaPerSecond: 260,
    maxDuration: 10,
  },
  {
    id: 'runway-gen4',
    name: 'Runway Gen-4',
    vendor: 'Runway',
    tagline: 'Filmic grade with consistent subjects across shots.',
    badge: 'Filmic',
    nairaPerSecond: 330,
    maxDuration: 10,
  },
  {
    id: 'luma-ray-2',
    name: 'Luma Ray 2',
    vendor: 'Luma AI',
    tagline: 'Fast drafts and smooth, natural camera moves.',
    badge: 'Fast',
    nairaPerSecond: 210,
    maxDuration: 10,
  },
  {
    id: 'seedance-1',
    name: 'Seedance 1.0',
    vendor: 'ByteDance',
    tagline: 'Budget-friendly clips built for social formats.',
    badge: 'Best value',
    nairaPerSecond: 150,
    maxDuration: 12,
  },
];

export function getModel(id) {
  return MODELS.find((model) => model.id === id) || null;
}

export function estimateCostKobo(model, durationSeconds) {
  return Math.round(model.nairaPerSecond * durationSeconds * 100);
}
