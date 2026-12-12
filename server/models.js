/**
 * Model catalogue.
 *
 * Prices are Naira per rendered second and are shown to users as an estimate.
 * When a real provider is connected, keep this catalogue in sync with the
 * provider's own model ids (see server/services/videoProviders.js).
 */

export const CURRENCY = 'NGN';

/*
 * Duration options are per card and mirror exactly what that card's official
 * provider renders, so the studio can never order a length the provider does
 * not serve and never trims an order behind the customer's back:
 *
 *   Veo 3 Fast                  8 s        (Vertex AI serves 4, 6 or 8)
 *   Luma Ray 2                  5 s, 9 s   (Ray 2 serves 5 or 9)
 *   Kling 2.1, Runway Gen-4,
 *   Seedance 1.0                5 s, 10 s
 *
 * DURATIONS is the union used only where a list of every possible length is
 * needed (for example a fallback before the catalogue has loaded).
 */
export const DURATIONS = [5, 8, 9, 10];

export const ASPECT_RATIOS = ['16:9', '9:16', '1:1'];

export const MODELS = [
  {
    id: 'veo-3-fast',
    name: 'Veo 3 Fast',
    vendor: 'Google DeepMind',
    tagline: 'Cinematic motion with rich detail and camera direction.',
    badge: 'Cinematic',
    nairaPerSecond: 420,
    durations: [8],
    maxDuration: 8,
  },
  {
    id: 'kling-2-1',
    name: 'Kling 2.1',
    vendor: 'Kuaishou',
    tagline: 'Excellent for portraits, products and subtle movement.',
    badge: 'Most popular',
    nairaPerSecond: 260,
    durations: [5, 10],
    maxDuration: 10,
  },
  {
    id: 'runway-gen4',
    name: 'Runway Gen-4',
    vendor: 'Runway',
    tagline: 'Filmic grade with consistent subjects across shots.',
    badge: 'Filmic',
    nairaPerSecond: 330,
    durations: [5, 10],
    maxDuration: 10,
  },
  {
    id: 'luma-ray-2',
    name: 'Luma Ray 2',
    vendor: 'Luma AI',
    tagline: 'Fast drafts and smooth, natural camera moves.',
    badge: 'Fast',
    nairaPerSecond: 210,
    durations: [5, 9],
    maxDuration: 9,
  },
  {
    id: 'seedance-1',
    name: 'Seedance 1.0',
    vendor: 'ByteDance',
    tagline: 'Budget-friendly clips built for social formats.',
    badge: 'Best value',
    nairaPerSecond: 150,
    durations: [5, 10],
    maxDuration: 10,
  },
];

export function getModel(id) {
  return MODELS.find((model) => model.id === id) || null;
}

/** Durations the chosen card may order. Falls back to the union when unknown. */
export function durationsFor(model) {
  return Array.isArray(model?.durations) && model.durations.length > 0
    ? model.durations
    : DURATIONS;
}

export function supportsDuration(model, seconds) {
  return durationsFor(model).includes(Number(seconds));
}

/** "8 seconds" / "5 or 9 seconds" / "5, 8 or 10 seconds" */
export function formatDurations(list) {
  const values = (list || []).map((value) => Number(value));
  if (values.length === 0) return 'no durations';
  if (values.length === 1) return `${values[0]} seconds`;
  return `${values.slice(0, -1).join(', ')} or ${values[values.length - 1]} seconds`;
}

export function estimateCostKobo(model, durationSeconds) {
  return Math.round(model.nairaPerSecond * durationSeconds * 100);
}
