import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { api } from './api.js';
import { getRepo } from './db/index.js';
import { DbUnavailableError } from './db/errors.js';
import { mediaRouter } from './media.js';
import { getStorage } from './storage/index.js';
import { StorageValidationError } from './storage/validate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3001;
const distDir = path.join(__dirname, '..', 'dist');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

/* Image uploads travel as base64 data URLs (~4 MB image → ~5.4 MB body). */
app.use(express.json({ limit: '32mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use('/media', mediaRouter());
app.use('/api', api);
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'not_found', message: 'Unknown API route.' });
});

app.use(
  express.static(distDir, {
    index: false,
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }),
);

app.get('/{*splat}', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(distDir, 'index.html'), (error) => {
    if (error) {
      res
        .status(503)
        .type('text/plain')
        .send('Store AI Video is not built yet. Run "npm run build" and restart the server.');
    }
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'payload_too_large',
      message: 'That upload is too large. Please use an image under 4 MB.',
    });
  }
  if (error instanceof StorageValidationError) {
    return res.status(error.status || 400).json({
      error: error.code || 'invalid_file',
      message: error.message,
    });
  }
  if (error instanceof DbUnavailableError) {
    return res.status(503).json({
      error: error.code || 'database_unavailable',
      message: error.message,
      hint: error.hint || null,
    });
  }
  if (error instanceof SyntaxError) {
    return res.status(400).json({ error: 'invalid_json', message: 'Malformed request body.' });
  }
  console.error('[server] unhandled error:', error);
  return res.status(500).json({
    error: 'server_error',
    message: 'Something went wrong on our side. Please try again.',
  });
});

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.warn('[server] dist/index.html not found — run "npm run build" to serve the app.');
}

/*
 * Connect the database (and check the storage adapter) before accepting traffic.
 * A configured database that cannot be reached is reported, not silently
 * downgraded to the temporary JSON file.
 */
const repo = getRepo();
let dbHealth;
try {
  dbHealth = await repo.init();
} catch (error) {
  /*
   * A configured database that cannot be reached must not take the whole site
   * down: the process keeps serving, /api/health reports the failure and
   * data routes answer 503. Nothing is silently written to the JSON file.
   */
  dbHealth = {
    mode: repo.mode ?? 'unknown',
    connected: false,
    persistence: 'permanent',
    error: error?.message ?? 'Database unavailable.',
    hint: error?.hint ?? null,
  };
}

let storageHealth;
try {
  storageHealth = await getStorage().health();
} catch (error) {
  storageHealth = {
    mode: 'unknown',
    connected: false,
    private: true,
    persistence: 'permanent',
    error: error?.message ?? 'Storage unavailable.',
  };
}

console.log(
  `[server] database: ${dbHealth.mode}${dbHealth.connected ? ' (connected)' : ' (NOT connected)'}`,
);
if (!dbHealth.connected) {
  console.warn(`[server] database problem: ${dbHealth.error ?? 'unknown error'}`);
  if (dbHealth.hint) console.warn(`[server] ${dbHealth.hint}`);
}
console.log(
  `[server] storage: ${storageHealth.mode} (${storageHealth.persistence}${
    storageHealth.connected ? '' : ', NOT connected'
  })`,
);
if (storageHealth.persistence === 'ephemeral') {
  console.warn('[server] storage is the local fallback — uploads will not survive a redeploy.');
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] Store AI Video listening on http://0.0.0.0:${PORT}`);
});
