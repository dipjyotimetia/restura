/// <reference types="chrome" />
/**
 * End-to-end coverage for the Restura capture extension, exercising the REAL
 * built MV3 bundle in a real Chromium persistent context:
 *
 *   chrome.storage.session (a captured session) → background worker `capture:get`
 *   → side-panel React UI renders the request list → "Export OpenCollection"
 *   → shared `sessionToOpenCollection` → downloaded file is schema-shaped and
 *   carries NO plaintext secret.
 *
 * The first tests inject the session via `chrome.storage.session`. The last one
 * records a real page: Chrome allows `chrome.debugger` next to Playwright's own
 * CDP connection, so the attach, the events and the storage limit are covered too.
 *
 * This spec manages its own browser context, so it is isolated from the shared
 * dev-server project — it neither needs nor uses `baseURL`.
 */
import { execSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, chromium, expect, test } from '@playwright/test';

const EXT_DIR = join(__dirname, '..', 'extension', 'chrome');
const DIST_DIR = join(EXT_DIR, 'dist');

const SYNTHETIC_SESSION = {
  id: 'cap_e2e',
  createdAt: 0,
  exchanges: [
    {
      id: '1',
      protocol: 'rest',
      method: 'POST',
      url: 'https://api.example.com/users',
      startedAt: 0,
      request: {
        headers: [
          { name: 'content-type', value: 'application/json' },
          { name: 'Authorization', value: '{{authorization}}' },
        ],
        body: { text: '{"name":"ada"}' },
      },
      response: { status: 201, headers: [] },
    },
    {
      id: '2',
      protocol: 'websocket',
      method: 'GET',
      url: 'wss://api.example.com/socket',
      startedAt: 0,
      request: { headers: [] },
      frames: [{ direction: 'received', payload: { text: '{"type":"pong"}' }, at: 0 }],
    },
  ],
};

let context: BrowserContext;
let extensionId: string;

test.beforeAll(async () => {
  // Always build: a leftover dist would test old code.
  execSync('npm run build', { cwd: EXT_DIR, stdio: 'inherit' });
  const userDataDir = await mkdtemp(join(tmpdir(), 'restura-ext-'));
  context = await chromium.launchPersistentContext(userDataDir, {
    // `channel: 'chromium'` selects the new headless shell, which (unlike the
    // legacy headless mode) loads MV3 extensions and runs their service workers.
    channel: 'chromium',
    args: [`--disable-extensions-except=${DIST_DIR}`, `--load-extension=${DIST_DIR}`],
  });
  // The MV3 service worker registers on load; its URL carries the extension id.
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  extensionId = new URL(sw.url()).host;
});

test.afterAll(async () => {
  await context?.close();
});

test('side panel renders an injected capture and exports a secret-free OpenCollection', async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);

  // Seed a captured session into the shared extension storage the worker reads.
  await page.evaluate((session) => {
    return chrome.storage.session.set({ 'restura:capture:session': session });
  }, SYNTHETIC_SESSION);

  // The panel follows the storage; both rows should appear.
  await expect(page.getByText('/users')).toBeVisible({ timeout: 5000 });
  await expect(page.getByText('/socket')).toBeVisible();

  // Protocol filter narrows the list — proves classification survived the round-trip.
  await page.locator('select').selectOption('websocket');
  await expect(page.getByText('/users')).toBeHidden();
  await expect(page.getByText('/socket')).toBeVisible();
  await page.locator('select').selectOption('all');

  // Export downloads an OpenCollection with the request and no plaintext secret.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export OpenCollection' }).click(),
  ]);
  const path = await download.path();
  const doc = JSON.parse(await readFile(path, 'utf8'));
  expect(doc.opencollection).toBe('1.0.0');
  expect(doc.items).toHaveLength(2);
  expect(JSON.stringify(doc)).not.toContain('Bearer ');
});

test('options page persists a desktop pairing code', async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.getByPlaceholder('3000:abcdef…').fill('7321:abcdefghijklmnopqrstuvwxyz0123');
  await page.getByRole('button', { name: 'Save pairing' }).click();
  await expect(page.getByText('Paired with 127.0.0.1:7321')).toBeVisible();
});

test('records a live page, its worker and more data than the storage holds', async () => {
  const server: Server = createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html');
      res.setHeader('set-cookie', 'sid=plaintext-cookie; Path=/');
      // Over the schema's URL limit: it must not reach the session.
      res.end(`<img src="data:image/png;base64,${'A'.repeat(70_000)}">`);
    } else if (req.url === '/big') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ a: 'x'.repeat(900_000) }));
    } else {
      if (req.url === '/odd-status') res.statusCode = 999;
      res.end('ok');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    const page = await context.newPage();
    await page.goto(origin);
    // The page under test is the window's active tab, as it is beside a real side panel.
    await page.bringToFront();
    await panel.getByRole('button', { name: 'Start capture on this tab' }).click();
    await expect(panel.getByRole('button', { name: 'Stop capture' })).toBeVisible();

    await page.reload();
    await page.evaluate(async () => {
      await fetch('/login', { method: 'POST', body: JSON.stringify({ password: 'p@ss!w0rd' }) });
      await fetch('/odd-status');
      const source = `fetch('${location.origin}/from-worker').finally(() => postMessage(1))`;
      const worker = new Worker(URL.createObjectURL(new Blob([source])));
      await new Promise((resolve) => {
        worker.onmessage = resolve;
      });
      for (let i = 0; i < 12; i++) await (await fetch('/big')).text();
    });

    await expect(panel.getByText('/login')).toBeVisible();
    await expect(panel.getByText('/odd-status')).toBeVisible();
    await expect(panel.getByText('/from-worker')).toBeVisible();
    await expect(panel.getByText('/big')).toHaveCount(12);
    await expect(panel.getByText('reached its size limit')).toBeVisible();

    const stored = await panel.evaluate(async () =>
      JSON.stringify(await chrome.storage.session.get(null))
    );
    expect(stored).toContain('{{password}}');
    expect(stored).toContain('{{cookie}}');
    expect(stored).not.toContain('p@ss!w0rd');
    expect(stored).not.toContain('plaintext-cookie');

    // Stopping lets go of the tab, so it can be captured again.
    await panel.getByRole('button', { name: 'Stop capture' }).click();
    await panel.getByRole('button', { name: 'Start capture on this tab' }).click();
    await expect(panel.getByRole('button', { name: 'Stop capture' })).toBeVisible();
    await expect(panel.getByText('No requests captured yet')).toBeVisible();
    await panel.getByRole('button', { name: 'Stop capture' }).click();
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
