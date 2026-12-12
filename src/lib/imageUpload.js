/* Image upload helpers.
 *
 * Deliberately free of any media-permission API: selection is done by a native
 * <input type="file" accept="image/*"> activated through its <label>, so the
 * browser opens the gallery / file manager with a real user gesture and never
 * asks for camera or microphone access.
 */

export const ACCEPT_ATTRIBUTE = 'image/*';
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_DIMENSION = 1600;

/* `label` is what the user sees, `encode` is what the canvas re-encodes to —
   PNG and WebP stay in their own format so transparency survives. */
export const UPLOAD_FORMATS = {
  'image/jpeg': { label: 'JPG', encode: 'image/jpeg', quality: 0.86 },
  'image/png': { label: 'PNG', encode: 'image/png' },
  'image/webp': { label: 'WEBP', encode: 'image/webp', quality: 0.9 },
};

/** An upload failure with a message that is safe to show to the user. */
export class UploadError extends Error {
  constructor(message, code = 'upload_failed') {
    super(message);
    this.name = 'UploadError';
    this.code = code;
  }
}

/** Resolve the real image format from the MIME type, then the file extension. */
export function resolveFormat(file) {
  const type = String(file?.type || '').toLowerCase();
  if (type === 'image/jpg') return 'image/jpeg';
  if (UPLOAD_FORMATS[type]) return type;

  const name = String(file?.name || '').toLowerCase();
  if (/\.jpe?g$/.test(name)) return 'image/jpeg';
  if (/\.png$/.test(name)) return 'image/png';
  if (/\.webp$/.test(name)) return 'image/webp';
  return null;
}

/** Read the first bytes of the file to identify it.
 *  Android gallery and file-manager pickers sometimes hand back an empty MIME
 *  type and a name without a usable extension, so this keeps those files usable. */
export async function sniffFormat(file) {
  if (!file || typeof file.slice !== 'function') return null;
  try {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (head.length < 4) return null;
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
    const riff = head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46;
    const webp = head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50;
    if (riff && webp) return 'image/webp';
    return null;
  } catch {
    return null;
  }
}

/* Host apps that render pages in their own WebView. They frequently refuse to
 * open an Android file chooser at all and surface it as a media-permission
 * error, so the UI can offer a working route instead of failing silently. */
export const IN_APP_BROWSERS = [
  { name: 'the Facebook app', test: /FBAN|FBAV|FB_IAB/i },
  { name: 'the Instagram app', test: /Instagram/i },
  { name: 'WhatsApp', test: /WhatsApp/i },
  { name: 'the Messenger app', test: /Messenger/i },
  { name: 'LINE', test: /Line\//i },
  { name: 'WeChat', test: /MicroMessenger/i },
  { name: 'Snapchat', test: /Snapchat/i },
  { name: 'the X app', test: /Twitter/i },
  { name: 'the LinkedIn app', test: /LinkedInApp/i },
  { name: 'the TikTok app', test: /musical_ly|BytedanceWebview|TikTok/i },
];

/** Work out whether the page is running inside a host app's WebView.
 *  Returns { isInApp, name } where `name` reads naturally in a sentence. */
export function detectInAppBrowser(userAgent = '') {
  const ua = String(userAgent || '');
  const match = IN_APP_BROWSERS.find((entry) => entry.test.test(ua));
  if (match) return { isInApp: true, name: match.name, reason: 'app' };
  // Android WebViews append "; wv)" and usually have no file-chooser handler.
  if (/;\s*wv\)/i.test(ua)) return { isInApp: true, name: 'this app', reason: 'webview' };
  return { isInApp: false, name: '', reason: '' };
}

export function formatBytes(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Turn any selection/decoding failure into a sentence a user can act on. */
export function describeUploadError(error) {
  if (!error) return 'Something went wrong while reading that image. Please try again.';
  if (error instanceof UploadError) return error.message;

  const name = String(error.name || '');
  const code = String(error.code || '');

  if (name === 'NotAllowedError' || name === 'SecurityError' || code === 'permission_denied') {
    return 'The picker did not open. Tap the upload area again, or use "Choose from My Files" below — no camera or microphone access is needed.';
  }
  if (name === 'NotFoundError') {
    return 'No image was selected. Tap the upload area to pick a JPG, PNG or WebP from your gallery or files.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return 'That image could not be read. It may still be downloading, or another app is using it. Try choosing it again.';
  }
  if (name === 'QuotaExceededError') {
    return 'That image is too large for this browser to process. Try a smaller JPG, PNG or WebP.';
  }
  if (error.message) return error.message;
  return 'Something went wrong while reading that image. Please try again.';
}

/** Validate a picked file and work out its format. Throws UploadError. */
export async function inspectUploadFile(file) {
  if (!file) {
    throw new UploadError(
      'No image was selected. Tap the upload area and pick a JPG, PNG or WebP from your gallery or files.',
      'no_file',
    );
  }
  if (typeof file.size === 'number' && file.size === 0) {
    throw new UploadError('That file is empty. Choose a different JPG, PNG or WebP.', 'empty_file');
  }
  if (typeof file.size === 'number' && file.size > MAX_UPLOAD_BYTES) {
    throw new UploadError(
      `That image is ${formatBytes(file.size)}. Please choose a file under 12 MB.`,
      'too_large',
    );
  }

  const format = resolveFormat(file) || (await sniffFormat(file));
  if (!format) {
    throw new UploadError(
      'That file is not a JPG, PNG or WebP image. Pick one of those formats from your gallery or file manager.',
      'unsupported_type',
    );
  }
  return { format, label: UPLOAD_FORMATS[format].label };
}

/** Decode, downscale and re-encode the chosen file, keeping its format. */
export function prepareImage(file, format) {
  return new Promise((resolve, reject) => {
    const spec = UPLOAD_FORMATS[format];
    if (!spec) {
      reject(new UploadError('That file is not a JPG, PNG or WebP image.', 'unsupported_type'));
      return;
    }

    let objectUrl = '';
    try {
      objectUrl = URL.createObjectURL(file);
    } catch {
      reject(new UploadError('Your browser could not open that file. Try choosing it again.', 'unreadable'));
      return;
    }

    const image = new Image();

    image.onload = () => {
      try {
        const width = image.naturalWidth || image.width;
        const height = image.naturalHeight || image.height;
        if (!width || !height) throw new UploadError('That image appears to be empty.', 'empty_image');

        const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));

        const context = canvas.getContext('2d');
        if (!context) {
          throw new UploadError('Your browser could not process that image. Try a different browser.', 'no_canvas');
        }

        // JPEG has no alpha channel; paint a dark backdrop so transparency does
        // not turn into white blocks. PNG/WebP keep their alpha.
        if (spec.encode === 'image/jpeg') {
          context.fillStyle = '#0a0a18';
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        let dataUrl;
        try {
          dataUrl = spec.quality
            ? canvas.toDataURL(spec.encode, spec.quality)
            : canvas.toDataURL(spec.encode);
        } catch {
          throw new UploadError(
            'That image could not be prepared. Try a smaller JPG, PNG or WebP.',
            'encode_failed',
          );
        }
        if (!dataUrl || dataUrl.length < 32) {
          throw new UploadError('That image could not be prepared. Try another JPG, PNG or WebP.', 'encode_failed');
        }

        resolve({
          dataUrl,
          name: file.name || `upload.${spec.label.toLowerCase()}`,
          size: file.size,
          width,
          height,
          format: spec.label,
          encodedBytes: Math.round((dataUrl.length * 3) / 4),
        });
      } catch (error) {
        reject(error instanceof UploadError ? error : new UploadError(describeUploadError(error), 'decode_failed'));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };

    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(
        new UploadError(
          'That file could not be opened as an image. It may be damaged — try another JPG, PNG or WebP.',
          'decode_failed',
        ),
      );
    };

    image.src = objectUrl;
  });
}
