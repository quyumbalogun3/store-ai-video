import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { api } from './api.js';
import { mediaRouter } from './media.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3001;
const distDir = path.join(__dirname, '..', 'dist');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(express.json({ limit: '8mb' }));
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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] Store AI Video listening on http://0.0.0.0:${PORT}`);
});
