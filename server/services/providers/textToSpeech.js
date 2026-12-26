/**
 * Text-to-speech provider adapter — ElevenLabs (server-side only).
 *
 *  • Credential: ELEVENLABS_API_KEY (never sent to the browser).
 *  • Endpoint: POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}
 *    with `xi-api-key` and `output_format=pcm_16000` (16 kHz, 16-bit mono PCM).
 *  • Long scripts are split on sentence/word boundaries into chunks of at most
 *    MAX_CHUNK_CHARS, each chunk is synthesised in order, and the raw PCM is
 *    concatenated into one WAV file. Nothing is truncated or dropped, and the
 *    exact duration is measured from the PCM sample count (no guessing).
 *  • Maximum audio length is 600 seconds; longer audio is rejected by callers.
 */
import { ProviderError } from './base.js';

export const TTS_PROVIDER_ID = 'elevenlabs';
export const TTS_PROVIDER_NAME = 'ElevenLabs';
export const TTS_REQUIRED_ENV = ['ELEVENLABS_API_KEY'];
export const TTS_OPTIONAL_ENV = ['ELEVENLABS_BASE_URL', 'ELEVENLABS_MODEL_ID'];
export const TTS_MISSING_ENV_MESSAGE =
  'Voice generation is not connected yet. Add ELEVENLABS_API_KEY in Settings → Environment variables.';

export const SAMPLE_RATE = 16000;
export const BYTES_PER_SAMPLE = 2;
export const MAX_CHUNK_CHARS = 2400;
export const MAX_AUDIO_SECONDS = 600;
export const SCRIPT_MIN_CHARS = 10;
export const SCRIPT_MAX_CHARS = 60000;

/** ElevenLabs stock voices. Only ids from this list are ever sent upstream. */
export const VOICES = [
  { id: 'bIHbv24MWmeRgasZH58o', name: 'Will', gender: 'male', accent: 'American', description: 'Friendly, natural commercial voice' },
  { id: 'bVMeCyTHy58xNoL34h3p', name: 'Jeremy', gender: 'male', accent: 'Irish', description: 'Warm, conversational storyteller' },
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', gender: 'female', accent: 'American', description: 'Calm, clear narrator' },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', gender: 'female', accent: 'American', description: 'Warm, friendly presenter' },
  { id: 'AZnzlk1XvdvUeBnXmlld', name: 'Domi', gender: 'female', accent: 'American', description: 'Confident and energetic' },
  { id: 'pFZP5JQG7iQjIQuC4Bku', name: 'Lily', gender: 'female', accent: 'British', description: 'Bright British storyteller' },
  { id: 'Xb7hH8MSUJpSbSDYk0k', name: 'Alice', gender: 'female', accent: 'British', description: 'Crisp, professional newsreader' },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', gender: 'male', accent: 'American', description: 'Deep, confident commercial voice' },
  { id: 'TxGEqnHWrfWFTfGW9XjX', name: 'Josh', gender: 'male', accent: 'American', description: 'Young, natural conversational' },
  { id: 'VR6AewLTigWG7efsGoV', name: 'Arnold', gender: 'male', accent: 'American', description: 'Bold, dramatic delivery' },
  { id: 'ErXwobaYiN019PkySvjV', name: 'Antoni', gender: 'male', accent: 'American', description: 'Smooth, well-rounded' },
  { id: 'onwK4e9ZLuTAKqWW03F9', name: 'Daniel', gender: 'male', accent: 'British', description: 'Authoritative British presenter' },
  { id: 'N2lVS1w4EtoT3dr4eOWO', name: 'Callum', gender: 'male', accent: 'British', description: 'Gritty, intense character' },
  { id: 'yoZ06aMxZJJ28mfd3POQ', name: 'Sam', gender: 'male', accent: 'American', description: 'Raspy, casual storyteller' },
];

/** Languages accepted by ElevenLabs Multilingual v2 (ISO 639-1). */
export const LANGUAGES = [
  { code: 'auto', label: 'Auto (match the script)' },
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'French' },
  { code: 'es', label: 'Spanish' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'ru', label: 'Russian' },
  { code: 'tr', label: 'Turkish' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hi', label: 'Hindi' },
  { code: 'id', label: 'Indonesian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'vi', label: 'Vietnamese' },
];

/** Speaking styles mapped to ElevenLabs voice_settings. */
export const STYLES = [
  {
    id: 'natural',
    label: 'Natural',
    description: 'Balanced everyday delivery',
    settings: { stability: 0.5, similarity_boost: 0.75, style: 0.15, speed: 1.0, use_speaker_boost: true },
  },
  {
    id: 'narrator',
    label: 'Narrator',
    description: 'Steady, documentary tone',
    settings: { stability: 0.75, similarity_boost: 0.8, style: 0.0, speed: 0.95, use_speaker_boost: true },
  },
  {
    id: 'energetic',
    label: 'Energetic',
    description: 'Upbeat, high-energy promo',
    settings: { stability: 0.35, similarity_boost: 0.75, style: 0.55, speed: 1.1, use_speaker_boost: true },
  },
  {
    id: 'calm',
    label: 'Calm',
    description: 'Soft, relaxed pacing',
    settings: { stability: 0.8, similarity_boost: 0.7, style: 0.1, speed: 0.9, use_speaker_boost: true },
  },
  {
    id: 'commercial',
    label: 'Commercial',
    description: 'Bright advertising read',
    settings: { stability: 0.4, similarity_boost: 0.85, style: 0.4, speed: 1.05, use_speaker_boost: true },
  },
];

export class TtsNotConnectedError extends ProviderError {
  constructor(message = TTS_MISSING_ENV_MESSAGE, { missingEnv = ['ELEVENLABS_API_KEY'] } = {}) {
    super(message, { provider: TTS_PROVIDER_ID, code: 'provider_not_connected', status: 503 });
    this.name = 'TtsNotConnectedError';
    this.missingEnv = missingEnv;
  }
}

export function ttsCredentials(env = process.env) {
  const apiKey = String(env.ELEVENLABS_API_KEY || '').trim();
  return {
    apiKey,
    configured: Boolean(apiKey),
    baseUrl: String(env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/+$/, ''),
    modelId: String(env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2').trim(),
  };
}

export function ttsStatus(env = process.env) {
  const credentials = ttsCredentials(env);
  return {
    providerId: TTS_PROVIDER_ID,
    providerName: TTS_PROVIDER_NAME,
    modelId: credentials.modelId,
    connected: credentials.configured,
    missingEnv: credentials.configured ? [] : ['ELEVENLABS_API_KEY'],
    message: credentials.configured
      ? `${TTS_PROVIDER_NAME} is connected for speech generation.`
      : TTS_MISSING_ENV_MESSAGE,
    voices: VOICES,
    languages: LANGUAGES,
    styles: STYLES,
    minCharacters: SCRIPT_MIN_CHARS,
    maxCharacters: SCRIPT_MAX_CHARS,
    maxDurationSeconds: MAX_AUDIO_SECONDS,
    audioFormat: 'wav',
  };
}

/* ── script chunking ───────────────────────────────────────────────────── */

/**
 * Splits a script into ordered chunks no longer than maxChars without dropping
 * any text. Sentence ends are preferred, then word boundaries, then a hard cut
 * for an unbroken token. Re-joining chunks with a single space reproduces the
 * normalized script.
 */
export function splitScript(text, maxChars = MAX_CHUNK_CHARS) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const sentences = normalized.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+\s*$/g) || [normalized];
  const chunks = [];
  let current = '';

  const push = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push(trimmed);
    current = '';
  };

  const addPiece = (piece) => {
    const p = piece.trim();
    if (!p) return;
    if (!current) {
      current = p;
      return;
    }
    if (current.length + 1 + p.length <= maxChars) {
      current = `${current} ${p}`;
      return;
    }
    push();
    current = p;
  };

  for (const sentence of sentences) {
    const clean = sentence.trim();
    if (!clean) continue;
    if (clean.length <= maxChars) {
      addPiece(clean);
      continue;
    }
    /* sentence longer than a chunk: split at word boundaries */
    for (const word of clean.split(' ')) {
      if (word.length > maxChars) {
        push();
        for (let index = 0; index < word.length; index += maxChars) {
          chunks.push(word.slice(index, index + maxChars));
        }
        continue;
      }
      addPiece(word);
    }
  }
  push();
  return chunks;
}

/* ── audio assembly / measurement ──────────────────────────────────────── */

/** Wraps concatenated 16-bit mono PCM in a WAV container. */
export function pcmToWav(pcmBuffers, sampleRate = SAMPLE_RATE, channels = 1, bitsPerSample = 16) {
  const buffers = (Array.isArray(pcmBuffers) ? pcmBuffers : [pcmBuffers]).map((chunk) =>
    Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
  );
  const data = Buffer.concat(buffers);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Reads duration from a PCM WAV buffer; null when the buffer is not a WAV. */
export function measureWavDurationMs(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let byteRate = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 24 <= buffer.length) {
      byteRate = buffer.readUInt32LE(offset + 16);
    } else if (id === 'data') {
      if (!byteRate) return null;
      const available = Math.min(size, buffer.length - offset - 8);
      return Math.round((available / byteRate) * 1000);
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

/** Rough spoken length used for the pre-generation estimate shown to users. */
export function estimateSpeechSeconds(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.max(1, Math.round((words / 165) * 60));
}

/* ── synthesis ─────────────────────────────────────────────────────────── */

function pickVoice(voiceId) {
  return VOICES.find((voice) => voice.id === voiceId) || null;
}

function pickStyle(styleId) {
  return STYLES.find((style) => style.id === styleId) || STYLES[0];
}

function pickLanguage(code) {
  return LANGUAGES.find((language) => language.code === code) || LANGUAGES[0];
}

/**
 * Generates speech for the whole script and returns one assembled WAV buffer
 * with its measured duration. Never fabricates audio: any provider failure
 * throws a ProviderError and the caller must not charge the customer.
 */
export async function synthesizeSpeech(
  { text, voiceId, language = 'auto', style = 'natural', env = process.env, fetchImpl = fetch },
) {
  const credentials = ttsCredentials(env);
  if (!credentials.configured) throw new TtsNotConnectedError();

  const voice = pickVoice(voiceId);
  if (!voice) {
    throw new ProviderError('Choose one of the available voices.', {
      provider: TTS_PROVIDER_ID,
      code: 'invalid_voice',
      status: 400,
    });
  }
  const script = String(text || '').replace(/\s+/g, ' ').trim();
  if (script.length < SCRIPT_MIN_CHARS) {
    throw new ProviderError(`The script must be at least ${SCRIPT_MIN_CHARS} characters.`, {
      provider: TTS_PROVIDER_ID,
      code: 'script_too_short',
      status: 400,
    });
  }
  if (script.length > SCRIPT_MAX_CHARS) {
    throw new ProviderError(`The script must be under ${SCRIPT_MAX_CHARS} characters.`, {
      provider: TTS_PROVIDER_ID,
      code: 'script_too_long',
      status: 400,
    });
  }

  const languageOption = pickLanguage(language);
  const styleOption = pickStyle(style);
  const chunks = splitScript(script);
  const pcmChunks = [];

  for (const [index, chunk] of chunks.entries()) {
    const url = `${credentials.baseUrl}/v1/text-to-speech/${encodeURIComponent(voice.id)}?output_format=pcm_16000`;
    const body = {
      text: chunk,
      model_id: credentials.modelId,
      voice_settings: styleOption.settings,
    };
    if (languageOption.code !== 'auto') body.language_code = languageOption.code;

    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'xi-api-key': credentials.apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/pcm',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120000),
      });
    } catch (error) {
      console.warn('[tts] request failed', {
        provider: TTS_PROVIDER_ID,
        chunk: `${index + 1}/${chunks.length}`,
        errorName: error?.name || 'Error',
        errorMessage: error?.message || 'unknown',
      });
      throw new ProviderError(
        error?.name === 'TimeoutError' || error?.name === 'AbortError'
          ? `${TTS_PROVIDER_NAME} did not respond in time while generating part ${index + 1} of ${chunks.length}. No audio was saved.`
          : `Could not reach ${TTS_PROVIDER_NAME}. Check the server network and try again.`,
        { provider: TTS_PROVIDER_ID, code: 'tts_unreachable', retryable: true, cause: error },
      );
    }

    if (!response.ok) {
      let detail = '';
      let raw = '';
      try {
        raw = await response.text();
        const payload = JSON.parse(raw);
        detail = payload?.detail?.message || payload?.detail?.status || payload?.message || '';
      } catch {
        detail = raw.trim().slice(0, 240);
      }
      console.warn('[tts] provider rejected request', {
        provider: TTS_PROVIDER_ID,
        chunk: `${index + 1}/${chunks.length}`,
        status: response.status,
        detail: String(detail).replace(/\s+/g, ' ').slice(0, 240),
      });
      if (response.status === 401 || response.status === 403) {
        throw new ProviderError(
          `${TTS_PROVIDER_NAME} rejected the API key. Check ELEVENLABS_API_KEY in Settings.`,
          { provider: TTS_PROVIDER_ID, code: 'tts_unauthorized', status: 502 },
        );
      }
      if (response.status === 429) {
        throw new ProviderError(
          `${TTS_PROVIDER_NAME} rate-limited or ran out of credits. Try again shortly.`,
          { provider: TTS_PROVIDER_ID, code: 'tts_rate_limited', status: 502, retryable: true },
        );
      }
      throw new ProviderError(
        `${TTS_PROVIDER_NAME} could not generate part ${index + 1} of ${chunks.length}${detail ? `: ${detail}` : '.'}`,
        { provider: TTS_PROVIDER_ID, code: 'tts_failed', status: 502 },
      );
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (
      !buffer.length ||
      buffer.length % BYTES_PER_SAMPLE !== 0 ||
      buffer[0] === 0x7b /* '{' — an error JSON sent with 200 */
    ) {
      throw new ProviderError(
        `${TTS_PROVIDER_NAME} returned no usable audio for part ${index + 1}. No audio was saved.`,
        { provider: TTS_PROVIDER_ID, code: 'tts_empty_audio', status: 502 },
      );
    }
    pcmChunks.push(buffer);
  }

  const pcm = Buffer.concat(pcmChunks);
  const wav = pcmToWav(pcm);
  const durationMs = Math.round((pcm.length / (SAMPLE_RATE * BYTES_PER_SAMPLE)) * 1000);

  return {
    buffer: wav,
    mimeType: 'audio/wav',
    durationMs,
    durationSeconds: Math.round((durationMs / 1000) * 100) / 100,
    sampleRate: SAMPLE_RATE,
    channels: 1,
    chunks: chunks.length,
    characters: script.length,
    voice: { id: voice.id, name: voice.name, accent: voice.accent },
    language: { code: languageOption.code, label: languageOption.label },
    style: { id: styleOption.id, label: styleOption.label },
    modelId: credentials.modelId,
    providerId: TTS_PROVIDER_ID,
    providerName: TTS_PROVIDER_NAME,
  };
}
