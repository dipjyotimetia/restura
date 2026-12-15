import assert from 'node:assert/strict';
import { chromium, devices } from '@playwright/test';

// Run against the built local preview, not production. Sitemap checks are
// intentionally exhaustive and should not compete with live reader traffic.
const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4321');
assert(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'Use a local docs preview.');

async function read(path) {
  const response = await fetch(new URL(path, base));
  assert.equal(response.status, 200, path);
  return response.text();
}

const sitemapLocations = (xml) =>
  Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), (match) => match[1]);
const sitemapPaths = sitemapLocations(await read('/sitemap-index.xml')).map(
  (url) => new URL(url).pathname
);
assert.ok(sitemapPaths.length > 0, 'Sitemap index is empty');
const routes = new Set(
  (await Promise.all(sitemapPaths.map(read)))
    .flatMap(sitemapLocations)
    .map((url) => new URL(url).pathname)
);
assert.ok(routes.has('/') && routes.has('/architecture/learning/'), 'Expected docs routes missing');

const iphone = devices['iPhone 13'];
/** @type {{ name: string, options: import('@playwright/test').BrowserContextOptions }[]} */
const viewports = [
  {
    name: '320 px',
    options: { ...iphone, viewport: { width: 320, height: 700 }, deviceScaleFactor: 1 },
  },
  { name: 'iPhone 13', options: { ...iphone, deviceScaleFactor: 1 } },
  { name: '768 px', options: { viewport: { width: 768, height: 1024 }, hasTouch: true } },
  { name: 'desktop', options: { viewport: { width: 1440, height: 1000 } } },
];
const browser = await chromium.launch({ executablePath: process.env.DOCS_BROWSER_EXECUTABLE });

async function checkPage(page, path, profile) {
  const response = await page.goto(new URL(path, base).href, { waitUntil: 'load' });
  assert.equal(response?.status(), 200, `${profile} ${path}`);
  const heading = page.locator('main h1');
  assert.equal(await heading.count(), 1, `${profile} ${path} expected one main heading`);
  assert.ok(await heading.isVisible(), `${profile} ${path} heading is hidden`);
  const diagrams = page.locator('main pre.mermaid');
  const diagramCount = await diagrams.count();
  if (diagramCount > 0) {
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('main pre.mermaid')].every((diagram) =>
          diagram.hasAttribute('data-processed')
        ),
      undefined,
      { timeout: 12_000 }
    );
    assert.equal(
      await diagrams.locator('> svg').count(),
      diagramCount,
      `${profile} ${path} contains an unrendered Mermaid diagram`
    );
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const width = await page.evaluate(() => {
    const root = document.documentElement;
    return { viewport: root.clientWidth, content: root.scrollWidth };
  });
  assert.ok(
    width.content <= width.viewport + 1,
    `${profile} ${path} overflows the viewport (${width.content} > ${width.viewport})`
  );
}

try {
  const results = await Promise.allSettled(
    viewports.map(async ({ name, options }) => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        for (const path of routes) await checkPage(page, path, name);
        if (options.isMobile) {
          await page.goto(new URL('/', base).href);
          assert.equal(
            await page.locator('#dd-primary').getAttribute('href'),
            '/overview/install/'
          );
          await page.goto(new URL('/reference/capability-matrix/#full-matrix', base).href);
          const table = page
            .locator('.doc-table-scroll')
            .filter({ has: page.locator('th', { hasText: 'Capability' }) })
            .first();
          await table.waitFor({ state: 'visible' });
          await table.focus();
          const initial = await table.evaluate((region) => region.scrollLeft);
          await page.keyboard.press('ArrowRight');
          await page.waitForFunction(
            (initialScroll) =>
              document.activeElement?.classList.contains('doc-table-scroll') &&
              document.activeElement.scrollLeft > initialScroll,
            initial
          );
          assert.ok(
            await table.getByRole('table').isVisible(),
            'Matrix table must keep native semantics'
          );
        }
        console.log(`${name}: ${routes.size} routes rendered`);
      } finally {
        await context.close();
      }
    })
  );
  const failures = results
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason);
  if (failures.length) throw new AggregateError(failures, 'Docs rendering failed');

  const index = await read('/llms.txt');
  const bundle = '/_llms-txt/automation-and-agent-reference.txt';
  assert.ok(index.includes(bundle), 'Focused bundle is not discoverable from llms.txt');
  const body = await read(bundle);
  assert.match(body, /\n#{1,3} .*Capability matrix/);
  assert.match(body, /\n\|\s*Capability\s*\|\s*Web\s*\|\s*Desktop\s*\|/);
  const noScript = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await noScript.newPage();
    await checkPage(page, '/', 'no JavaScript');
    assert.equal(await page.locator('.docs-start a:visible').count(), 4);
    await checkPage(page, '/reference/agents/', 'no JavaScript');
    const link = page.locator(`main a[href="${bundle}"]`);
    assert.ok(await link.isVisible(), 'Agent bundle must be discoverable without JavaScript');
  } finally {
    await noScript.close();
  }
} finally {
  await browser.close();
}
