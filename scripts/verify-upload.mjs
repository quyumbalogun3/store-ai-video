/* Regression tests for the image upload path.
 *
 * These cover the rules that broke image selection on Android: accepted
 * formats, magic-byte detection when the picker reports no MIME type, the size
 * guard, actionable error messages, and the guarantee that no camera or
 * microphone permission API is used anywhere in the upload UI.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { File } from 'node:buffer';
import {
  ACCEPT_ATTRIBUTE,
  MAX_UPLOAD_BYTES,
  UploadError,
  describeUploadError,
  detectInAppBrowser,
  formatBytes,
  inspectUploadFile,
  resolveFormat,
  sniffFormat,
} from '../src/lib/imageUpload.js';

let passed = 0;
async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
    throw error;
  }
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
]);

console.log('image upload');

await check('accept attribute is the standard image wildcard', () => {
  assert.equal(ACCEPT_ATTRIBUTE, 'image/*');
});

await check('detects JPG, PNG and WEBP from the MIME type', () => {
  assert.equal(resolveFormat({ type: 'image/jpeg', name: 'a.bin' }), 'image/jpeg');
  assert.equal(resolveFormat({ type: 'image/jpg', name: 'a.bin' }), 'image/jpeg');
  assert.equal(resolveFormat({ type: 'image/png', name: 'a.bin' }), 'image/png');
  assert.equal(resolveFormat({ type: 'image/webp', name: 'a.bin' }), 'image/webp');
});

await check('falls back to the file extension when the MIME type is empty', () => {
  assert.equal(resolveFormat({ type: '', name: 'holiday.JPG' }), 'image/jpeg');
  assert.equal(resolveFormat({ type: '', name: 'holiday.jpeg' }), 'image/jpeg');
  assert.equal(resolveFormat({ type: '', name: 'holiday.png' }), 'image/png');
  assert.equal(resolveFormat({ type: '', name: 'holiday.webp' }), 'image/webp');
  assert.equal(resolveFormat({ type: '', name: 'notes.pdf' }), null);
});

await check('sniffs the format from file bytes when nothing else identifies it', async () => {
  const noMime = (bytes) => new File([bytes], 'IMG_0001', { type: '' });
  assert.equal(await sniffFormat(noMime(PNG_BYTES)), 'image/png');
  assert.equal(await sniffFormat(noMime(JPEG_BYTES)), 'image/jpeg');
  assert.equal(await sniffFormat(noMime(WEBP_BYTES)), 'image/webp');
  assert.equal(await sniffFormat(new File([new Uint8Array([1, 2, 3, 4])], 'x')), null);
});

await check('accepts a gallery file that arrives without a MIME type', async () => {
  const file = new File([PNG_BYTES], 'IMG_0001', { type: '' });
  const result = await inspectUploadFile(file);
  assert.equal(result.format, 'image/png');
  assert.equal(result.label, 'PNG');
});

await check('rejects a missing selection with guidance instead of a permission error', async () => {
  await assert.rejects(inspectUploadFile(null), (error) => {
    assert.equal(error.code, 'no_file');
    assert.match(error.message, /gallery or files/i);
    return true;
  });
});

await check('rejects empty, oversize and non-image files with useful messages', async () => {
  await assert.rejects(inspectUploadFile(new File([], 'empty.png', { type: 'image/png' })), (error) => {
    assert.equal(error.code, 'empty_file');
    return true;
  });

  const big = new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], 'big.png', { type: 'image/png' });
  await assert.rejects(inspectUploadFile(big), (error) => {
    assert.equal(error.code, 'too_large');
    assert.match(error.message, /12 MB/);
    return true;
  });

  const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'doc.pdf', { type: 'application/pdf' });
  await assert.rejects(inspectUploadFile(pdf), (error) => {
    assert.equal(error.code, 'unsupported_type');
    assert.match(error.message, /JPG, PNG or WebP/);
    return true;
  });
});

await check('explains a browser-blocked picker without blaming the user', () => {
  const blocked = describeUploadError(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
  assert.match(blocked, /picker did not open/i);
  assert.match(blocked, /My Files/);
  assert.match(blocked, /no camera or microphone access is needed/i);

  const cancelled = describeUploadError(Object.assign(new Error('none'), { name: 'NotFoundError' }));
  assert.match(cancelled, /gallery or files/i);

  assert.equal(describeUploadError(new UploadError('Custom message', 'custom')), 'Custom message');
  assert.match(describeUploadError(null), /try again/i);
});

await check('formats byte sizes for the preview meta line', () => {
  assert.equal(formatBytes(0), '0 KB');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
});

await check('upload UI never asks for camera or microphone permission', () => {
  const generator = readFileSync(new URL('../src/components/Generator.jsx', import.meta.url), 'utf8');
  const upload = readFileSync(new URL('../src/lib/imageUpload.js', import.meta.url), 'utf8');
  for (const [name, source] of [
    ['Generator.jsx', generator],
    ['imageUpload.js', upload],
  ]) {
    for (const forbidden of ['getUserMedia', 'mediaDevices', 'enumerateDevices', 'permissions.query']) {
      assert.ok(!source.includes(forbidden), `${name} must not call ${forbidden}`);
    }
  }
  assert.match(generator, /accept=\{ACCEPT_ATTRIBUTE\}/);
  assert.match(generator, /type="file"/);
  assert.ok(!/capture=/.test(generator), 'the input must not use the capture attribute (that opens the camera)');
});

await check('detects an in-app browser that blocks Android file pickers', () => {
  const chromeAndroid =
    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
  assert.equal(detectInAppBrowser(chromeAndroid).isInApp, false);
  assert.equal(detectInAppBrowser('').isInApp, false);

  const whatsapp =
    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.23.1';
  const whatsappResult = detectInAppBrowser(whatsapp);
  assert.equal(whatsappResult.isInApp, true);
  assert.match(whatsappResult.name, /WhatsApp/);

  const facebook =
    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 [FBAN/EMA;FBAV/400.0.0.1;]';
  assert.match(detectInAppBrowser(facebook).name, /Facebook/);

  const webview =
    'Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36';
  assert.equal(detectInAppBrowser(webview).isInApp, true);
});

await check('upload UI offers a second picker without an accept filter (My Files)', () => {
  const generator = readFileSync(new URL('../src/components/Generator.jsx', import.meta.url), 'utf8');
  assert.match(generator, /id="source-image-files"/);
  assert.match(generator, /htmlFor="source-image-files"/);
  // The My Files input must not carry `accept`: that filter is what routes
  // Android to the system photo picker instead of the document picker.
  const afterId = generator.slice(generator.indexOf('id="source-image-files"'));
  const inputTag = afterId.slice(0, afterId.indexOf('/>'));
  assert.ok(!/accept=/.test(inputTag), 'the My Files input must not set accept');
  assert.match(inputTag, /type="file"/);

  // My Files is the primary control (it is the path that works on the user's
  // Android phone); the gallery picker stays available as the alternative.
  assert.match(generator, /Upload Image/);
  assert.match(generator, /Choose from Gallery/);
  assert.match(generator, /htmlFor="source-image"/);
  assert.match(generator, /className="upload-filename"/);
});

console.log(`\nimage upload: ${passed} checks passed`);
