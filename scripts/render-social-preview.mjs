// Renders scripts/social-preview.html -> social-preview.png at 1280x640.
// Uses Chromium (Playwright) for correct color-emoji rendering.
// Renders at 2x then downsamples to 1280x640 for supersampled crispness.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const htmlPath = resolve(here, 'social-preview.html');
const outPath = resolve(root, 'social-preview.png');

if (!existsSync(htmlPath)) {
  console.error(`Missing ${htmlPath}`);
  process.exit(1);
}

const W = 1280;
const H = 640;
const SCALE = 2; // supersample

async function capturePreview() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: W, height: H },
      deviceScaleFactor: SCALE,
    });
    await page.goto(`file://${htmlPath}`, { waitUntil: 'networkidle' });
    // Ensure emoji fonts are fully loaded + laid out.
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);

    return await page.screenshot({
      type: 'png',
      clip: { x: 0, y: 0, width: W, height: H },
      omitBackground: false,
    });
  } finally {
    await browser.close();
  }
}

// Downsample 2x -> 1x with Lanczos + light sharpen for crisp text.
const screenshot = await capturePreview();
const magick = spawnSync(
  'magick',
  ['png:-', '-filter', 'Lanczos', '-resize', `${W}x${H}`, '-unsharp', '0x0.7+0.25+0', outPath],
  { input: screenshot, stdio: ['pipe', 'inherit', 'inherit'] }
);

if (magick.status !== 0) {
  console.error('ImageMagick downsample failed');
  process.exit(magick.status ?? 1);
}

console.log(`Wrote ${outPath} (${W}x${H})`);
