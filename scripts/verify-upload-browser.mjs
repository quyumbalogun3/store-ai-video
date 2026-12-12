/* Browser verification of the image upload flow.
 *
 * Proves the fix end to end: the dropzone label natively opens the file chooser,
 * JPG/PNG/WEBP files produce a preview, a gallery-style file with no MIME type
 * is still accepted, a non-image file shows a useful error, and no camera or
 * microphone permission API is ever touched.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import playwright from '/opt/appjet/browser/node_modules/playwright/index.js';

const { chromium } = playwright;

const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;
const shots = mkdtempSync(join(tmpdir(), 'sav-upload-'));
const dataDir = mkdtempSync(join(tmpdir(), 'sav-data-'));

let passed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1x1 PNG, 2x2 JPEG and 1x1 WebP generated once so the test has real images.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAACAAIBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+v//Z',
  'base64',
);
const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

const server = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (chunk) => {
  serverLog += chunk;
});
server.stderr.on('data', (chunk) => {
  serverLog += chunk;
});

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`server did not start:\n${serverLog}`);
}

const browser = await chromium.launch({
  executablePath: '/opt/appjet/browser-binaries/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  await waitForServer();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  // Spy on media permission APIs before the app boots.
  await page.addInitScript(() => {
    window.__mediaCalls = [];
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = (...args) => {
        window.__mediaCalls.push('getUserMedia');
        return Promise.reject(new Error('blocked in test'));
      };
      navigator.mediaDevices.enumerateDevices = (...args) => {
        window.__mediaCalls.push('enumerateDevices');
        return Promise.resolve([]);
      };
    }
  });

  await page.goto(`${BASE}/studio`, { waitUntil: 'domcontentloaded' });
  await page.locator('.dropzone').waitFor({ state: 'visible' });

  console.log('image upload browser flow');

  // --- input contract -------------------------------------------------------
  const input = page.locator('input#source-image');
  check('gallery file input exists', (await input.count()) === 1);
  check('gallery input type is file', (await input.getAttribute('type')) === 'file');
  check('gallery input accept is image/*', (await input.getAttribute('accept')) === 'image/*');
  check('gallery input has no capture attribute (never opens the camera)', (await input.getAttribute('capture')) === null);
  check(
    'gallery input is not display:none (Android can open it)',
    await input.evaluate((element) => getComputedStyle(element).display !== 'none'),
  );

  const filesInput = page.locator('input#source-image-files');
  check('My Files input exists', (await filesInput.count()) === 1);
  check('My Files input is type=file', (await filesInput.getAttribute('type')) === 'file');
  check('My Files input has no accept filter', (await filesInput.getAttribute('accept')) === null);
  check(
    'primary dropzone is labeled "Upload Image" and bound to the My Files input',
    (await page.locator('label.dropzone').count()) === 1 &&
      (await page.locator('label.dropzone').getAttribute('for')) === 'source-image-files' &&
      /Upload Image/.test(await page.locator('label.dropzone').innerText()),
  );
  check(
    'gallery stays available as an alternative control',
    (await page.locator('label.btn[for="source-image"]').count()) === 1 &&
      /Choose from Gallery/.test(await page.locator('label.btn[for="source-image"]').innerText()),
  );

  // --- the actual reported failure: tapping the dropzone --------------------
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    page.locator('.dropzone').click(),
  ]);
  check('tapping the dropzone opens the native file chooser', Boolean(chooser));

  await chooser.setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.locator('.upload-preview').waitFor({ state: 'visible', timeout: 10000 });
  check('JPG selection shows a preview', await page.locator('.upload-preview img').isVisible());
  check('JPG preview reports the format badge', (await page.locator('.upload-format').innerText()).trim() === 'JPG');
  check('JPG preview reports dimensions', /2\s*×\s*2/.test(await page.locator('.upload-preview-meta').innerText()));
  check('preview shows the file name', /photo\.jpg/.test(await page.locator('.upload-filename').innerText()));
  check('success toast confirms the image is ready', /JPG image ready/.test(await page.locator('body').innerText()));

  // --- replace with PNG through the label, not a scripted click -------------
  const [replaceChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    page.locator('label.btn', { hasText: 'Replace' }).click(),
  ]);
  await replaceChooser.setFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
  await page.waitForFunction(
    () => document.querySelector('.upload-format')?.textContent.trim() === 'PNG',
    null,
    { timeout: 10000 },
  );
  check('Replace swaps the image to PNG', true);

  // --- remove ---------------------------------------------------------------
  await page.getByRole('button', { name: 'Remove' }).click();
  await page.locator('.dropzone').waitFor({ state: 'visible' });
  check('Remove clears the preview and restores the dropzone', (await page.locator('.upload-preview').count()) === 0);

  // --- WEBP -----------------------------------------------------------------
  const [webpChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    page.locator('.dropzone').click(),
  ]);
  await webpChooser.setFiles({ name: 'render.webp', mimeType: 'image/webp', buffer: webp });
  await page.waitForFunction(
    () => document.querySelector('.upload-format')?.textContent.trim() === 'WEBP',
    null,
    { timeout: 10000 },
  );
  check('WEBP selection shows a preview', true);

  await page.getByRole('button', { name: 'Remove' }).click();
  await page.locator('.dropzone').waitFor({ state: 'visible' });

  // --- Android gallery case: no MIME type, no usable extension --------------
  const [androidChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    page.locator('.dropzone').click(),
  ]);
  await androidChooser.setFiles({ name: 'IMG_20260101_120000', mimeType: '', buffer: png });
  await page.waitForFunction(
    () => document.querySelector('.upload-format')?.textContent.trim() === 'PNG',
    null,
    { timeout: 10000 },
  );
  check('gallery file with no MIME type is detected from its bytes', true);

  await page.getByRole('button', { name: 'Remove' }).click();

  // --- gallery alternative: still a working native picker ------------------
  const [galleryChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    page.locator('label.btn[for="source-image"]').click(),
  ]);
  check('tapping "Choose from Gallery" opens the native file chooser', Boolean(galleryChooser));

  await galleryChooser.setFiles({ name: 'IMG_0007', mimeType: '', buffer: jpeg });
  await page.waitForFunction(
    () => document.querySelector('.upload-format')?.textContent.trim() === 'JPG',
    null,
    { timeout: 10000 },
  );
  check(
    'a Gallery selection previews even when the picker reports no MIME type',
    await page.locator('.upload-preview img').isVisible(),
  );

  await page.getByRole('button', { name: 'Remove' }).click();

  // --- in-app browsers are told what to do instead of failing silently ------
  const inApp = await browser.newPage({
    viewport: { width: 390, height: 844 },
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.23.1',
  });
  await inApp.goto(`${BASE}/studio`, { waitUntil: 'domcontentloaded' });
  await inApp.locator('.dropzone').waitFor({ state: 'visible' });
  check('in-app browser shows guidance with a copy-link action', await inApp.locator('.upload-notice').isVisible());
  check(
    'in-app guidance names the host app',
    /WhatsApp/.test(await inApp.locator('.upload-notice').innerText()),
  );
  await inApp.close();

  // --- unsupported file shows a useful error -------------------------------
  const [pdfChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    page.locator('.dropzone').click(),
  ]);
  await pdfChooser.setFiles({
    name: 'invoice.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 not an image'),
  });
  await page.locator('.field-error').waitFor({ state: 'visible', timeout: 10000 });
  const errorText = await page.locator('.field-error').innerText();
  check('unsupported file explains the accepted formats', /JPG, PNG or WebP/.test(errorText), errorText.trim());
  check('unsupported file never mentions permissions', !/permission/i.test(errorText));

  // --- no media permission API was touched --------------------------------
  const mediaCalls = await page.evaluate(() => window.__mediaCalls || []);
  check('no camera or microphone API was called', mediaCalls.length === 0, mediaCalls.join(','));

  const permissionQuery = await page.evaluate(() =>
    navigator.permissions
      ? navigator.permissions.query({ name: 'camera' }).then(() => 'queried').catch(() => 'unsupported')
      : 'unsupported',
  );
  console.log(`  ..  navigator.permissions camera query result: ${permissionQuery} (informational)`);

  check('no console or page errors', consoleErrors.length === 0, consoleErrors.join(' | '));

  await page.screenshot({ path: join(shots, 'studio-upload.png'), fullPage: false });

  // --- mobile viewport sanity ----------------------------------------------
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await mobile.goto(`${BASE}/studio`, { waitUntil: 'domcontentloaded' });
  await mobile.locator('.dropzone').waitFor({ state: 'visible' });
  const [mobileChooser] = await Promise.all([
    mobile.waitForEvent('filechooser', { timeout: 5000 }),
    mobile.locator('.dropzone').click(),
  ]);
  await mobileChooser.setFiles({ name: 'mobile.png', mimeType: 'image/png', buffer: png });
  await mobile.locator('.upload-preview').waitFor({ state: 'visible', timeout: 10000 });
  check('mobile 390px: tap opens the picker and previews the image', true);
  const overflow = await mobile.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  check('mobile 390px: no horizontal overflow', overflow <= 0, `${overflow}px wider`);
  await mobile.screenshot({ path: join(shots, 'studio-upload-mobile.png'), fullPage: false });

  console.log(`\nimage upload browser flow: ${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`\nharness error: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
