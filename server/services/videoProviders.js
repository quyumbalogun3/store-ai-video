/**
 * AI video provider adapter.
 *
 * The frontend and API are already shaped around this boundary: a generation
 * record is created first, then submitted to a provider, then polled and marked
 * completed with a downloadable video URL.
 *
 * To connect a real provider:
 *   1. Set AI_VIDEO_PROVIDER (replicate | runway | fal | luma) and
 *      AI_VIDEO_API_KEY in Settings -> Environment variables.
 *   2. Implement submitVideoJob() and fetchJob() using the provider's REST API.
 *   3. Add a polling/webhook route that updates generation.status and videoUrl.
 *
 * Until then the app reports the integration as disconnected and never invents
 * a rendered video.
 */

export class ProviderNotConnectedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderNotConnectedError';
    this.code = 'video_provider_not_connected';
  }
}

export function videoProviderStatus() {
  const apiKey = (process.env.AI_VIDEO_API_KEY || '').trim();
  const provider = (process.env.AI_VIDEO_PROVIDER || '').trim();
  return {
    name: provider || 'Not selected',
    connected: Boolean(apiKey && provider),
    requiredEnv: ['AI_VIDEO_PROVIDER', 'AI_VIDEO_API_KEY'],
    note: 'Video rendering is not connected to a provider yet. Jobs are saved as "awaiting provider".',
  };
}

export async function submitVideoJob() {
  throw new ProviderNotConnectedError(
    'Video rendering is not connected yet. Your job is saved as "awaiting provider" and no charge was made.',
  );
}
