/**
 * Server-side upload validation.
 *
 * The declared MIME type and the file name are untrusted: the real type is
 * sniffed from the file's magic bytes, and the stored extension comes from the
 * sniffed type. Sizes are enforced here (never only in the browser).
 */

export class StorageValidationError extends Error {
  constructor(message, { code = 'invalid_file', status = 400 } = {}) {
    super(message);
    this.name = 'StorageValidationError';
    this.code = code;
    this.status = status;
  }
}

export const IMAGE_LIMIT_BYTES = 4 * 1024 * 1024; // 4 MB
export const VIDEO_LIMIT_BYTES = 200 * 1024 * 1024; // 200 MB

export const IMAGE_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export const VIDEO_MIME = {
  'video/mp4': 'mp4',
};

export const AUDIO_MIME = {
  'audio/wav': 'wav',
};

export const ALLOWED_BY_KIND = {
  source_image: IMAGE_MIME,
  avatar_image: IMAGE_MIME,
  product_image: IMAGE_MIME,
  video: VIDEO_MIME,
  generated_audio: AUDIO_MIME,
};

export const LIMIT_BY_KIND = {
  source_image: IMAGE_LIMIT_BYTES,
  avatar_image: IMAGE_LIMIT_BYTES,
  product_image: IMAGE_LIMIT_BYTES,
  video: VIDEO_LIMIT_BYTES,
  /* 600 s of 16 kHz 16-bit mono PCM is ~18.3 MB; leave room for the WAV header. */
  generated_audio: 64 * 1024 * 1024,
};

const startsWith = (buffer, bytes) => bytes.every((byte, index) => buffer[index] === byte);

/** Detect the real content type from magic bytes; null when unsupported. */
export function sniffMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WAVE') return 'audio/wav';
  const boxType = buffer.toString('latin1', 4, 8);
  if (boxType === 'ftyp' || boxType === 'styp' || boxType === 'moov') return 'video/mp4';
  return null;
}

const DATA_URL_RE = /^data:([\w.+-]+\/[\w.+-]+)?;base64,([A-Za-z0-9+/\s=]+)$/;

/**
 * Decode and validate a data URL for the given kind.
 * @returns {{buffer: Buffer, mimeType: string, extension: string, sizeBytes: number}}
 */
export function parseUpload(dataUrl, { kind = 'source_image' } = {}) {
  const allowed = ALLOWED_BY_KIND[kind];
  if (!allowed) throw new StorageValidationError('Unknown upload kind.', { code: 'invalid_kind' });

  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    throw new StorageValidationError('No file data was received.', { code: 'missing_file' });
  }

  const match = DATA_URL_RE.exec(dataUrl.trim());
  if (!match) {
    throw new StorageValidationError('The file could not be read. Upload a JPG, PNG or WebP image.', {
      code: 'invalid_encoding',
    });
  }

  const declared = (match[1] || '').toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) throw new StorageValidationError('The file is empty.', { code: 'empty_file' });

  const limit = LIMIT_BY_KIND[kind];
  if (buffer.length > limit) {
    throw new StorageValidationError(
      `That file is too large. The limit is ${Math.round(limit / (1024 * 1024))} MB.`,
      { code: 'file_too_large', status: 413 },
    );
  }

  const sniffed = sniffMime(buffer);
  if (!sniffed || !allowed[sniffed]) {
    const expected =
      kind === 'video' ? 'MP4 video' : kind === 'generated_audio' ? 'WAV audio file' : 'JPG, PNG or WebP image';
    throw new StorageValidationError(`That file type is not supported. Use a ${expected}.`, {
      code: 'unsupported_type',
      status: 415,
    });
  }

  if (declared && declared !== sniffed && !(sniffed === 'image/jpeg' && declared === 'image/jpg')) {
    throw new StorageValidationError('The file content does not match its declared type.', {
      code: 'type_mismatch',
    });
  }

  return { buffer, mimeType: sniffed, extension: allowed[sniffed], sizeBytes: buffer.length };
}

/** Object keys are generated server-side from the owner id; never from a filename. */
export function buildStorageKey({ userId, kind, extension, id }) {
  const safeUser = String(userId).replace(/[^A-Za-z0-9-]/g, '');
  const safeKind =
    kind === 'video' || kind === 'ad_video'
      ? 'videos'
      : kind === 'generated_audio'
        ? 'audio'
        : 'images';
  const safeId = String(id).replace(/[^A-Za-z0-9-]/g, '');
  return `users/${safeUser}/${safeKind}/${safeId}.${extension}`;
}
