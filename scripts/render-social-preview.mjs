// Renders scripts/social-preview.html into the README banner, the Open Graph
// card and the GitHub social preview. Run it after changing the app's look:
// the cards show docs-site/src/assets/screenshots/app-http.webp.

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const root = new URL('../', import.meta.url);
const SCALE = 2; // supersample; the PNG cards are scaled back to 1x

const CARDS = [
  { card: 'banner', width: 1280, height: 360, outputs: ['.github/assets/banner.webp'] },
  {
    card: 'og',
    width: 1200,
    height: 630,
    outputs: ['public/og-image.png', 'docs-site/public/og-image.png'],
  },
  { card: 'social', width: 1280, height: 640, outputs: ['social-preview.png'] },
];

const browser = await chromium.launch();
try {
  for (const { card, width, height, outputs } of CARDS) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: SCALE,
    });
    const url = new URL('scripts/social-preview.html', root);
    url.searchParams.set('card', card);
    await page.goto(url.href, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const shot = sharp(await page.screenshot({ type: 'png' }));
    await page.close();

    // The banner stays at 2x because README images are shown on high-density screens.
    const image =
      card === 'banner'
        ? await shot.webp({ quality: 86 }).toBuffer()
        : await shot.resize(width, height).png({ palette: true, quality: 92 }).toBuffer();
    for (const output of outputs) {
      await writeFile(fileURLToPath(new URL(output, root)), image);
      console.log(`Wrote ${output} (${(image.length / 1024).toFixed(0)} kB)`);
    }
  }
} finally {
  await browser.close();
}
