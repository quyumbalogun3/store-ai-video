/**
 * Private media store for provider hand-offs (server-side only).
 *
 * Two jobs:
 *  1. Google returns the finished clip as base64, so it is written to disk and
 *     served back as /media/<file> instead of being crammed into the JSON store.
 *  2. Luma only accepts a PUBLIC image URL for its keyframe, so the uploaded
 *     frame is hosted here and handed over as ${PUBLIC_BASE_URL}/media/<file>.
 *
 * Files live in DATA_DIR/media, which is wiped on redeploy on plans without a
 * persistent disk — the same lifetime as the JSON store.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';

const EXTENSIONS = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
};

const MIME_BY_EXTENSION = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
};

export class MediaHostingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MediaHostingError';
    this.code = 'media_hosting_unavailable';
  }
}

function dataDir() {
  return (process.env.DATA_DIR || path.join(process.cwd(), 'data')).trim();
}

export function mediaDir() {
  return path.join(dataDir(), 'media');
}

/** Absolute public origin of this deployment, e.g. https://app.example.com */
export function publicBaseUrl() {
  return (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '') || null;
}

export async function saveMediaBuffer(buffer, mimeType = 'video/mp4') {
  const extension = EXTENSIONS[mimeType] || '.bin';
  const dir = mediaDir();
  await fs.mkdir(dir, { recursive: true });
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}${extension}`;
  await fs.writeFile(path.join(dir, name), buffer);
  return `/media/${name}`;
}

export async function saveMediaBase64(base64, mimeType = 'video/mp4') {
  return saveMediaBuffer(Buffer.from(base64, 'base64'), mimeType);
}

/**
 * Hosts the uploaded source frame at a public URL for providers that fetch it
 * themselves. Throws MediaHostingError when PUBLIC_BASE_URL is not configured,
 * because a guessed origin would hand the provider an unreachable address.
 */
export async function hostImageForProvider(generation) {
  const base = publicBaseUrl();
  if (!base) {
    throw new MediaHostingError(
      'Luma fetches the source frame from a public URL. Set PUBLIC_BASE_URL to this app\'s public address (for example https://your-app.example.com) and redeploy so the uploaded frame can be hosted for Luma.',
    );
  }

  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
    String(generation?.imageDataUrl || ''),
  );
  if (!match) {
    throw new MediaHostingError('That source image could not be prepared for the provider.');
  }

  const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const relative = await saveMediaBase64(match[2], mimeType);
  return `${base}${relative}`;
}

/** Serves stored media read-only; unknown or malformed names are a 404. */
export function mediaRouter() {
  const router = express.Router();

  router.get('/:file', async (req, res) => {
    const file = String(req.params.file || '');
    if (!/^[A-Za-z0-9_-]+\.(png|jpg|webp|mp4)$/.test(file)) {
      return res.status(404).end();
    }
    const absolute = path.join(mediaDir(), file);
    try {
      const stat = await fs.stat(absolute);
      if (!stat.isFile()) return res.status(404).end();
      res.setHeader('Content-Type', MIME_BY_EXTENSION[path.extname(file)] || 'application/octet-stream');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Accept-Ranges', 'bytes');
      return res.sendFile(absolute);
    } catch {
      return res.status(404).end();
    }
  });

  return router;
}
