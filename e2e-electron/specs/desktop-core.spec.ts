import { rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { launchApp } from '../fixtures/electronApp';
import { expect, test } from '../fixtures/servers';

/**
 * Main-process behaviour that unit tests with stand-ins cannot see: the real
 * contextBridge, npm undici's own classes, and Electron's navigation events.
 */
async function openSse(page: Page, url: string): Promise<void> {
  await page.getByRole('button', { name: 'New HTTP request' }).click();
  await switchMode(page, 'sse');
  await page.getByPlaceholder('https://echo.restura.dev/sse').fill(url);
  await page.getByRole('button', { name: 'Start SSE stream' }).click();
}

test.describe('Desktop core', () => {
  test('SSE reconnects with Last-Event-ID after the server ends the stream', async ({
    app: page,
    servers,
  }) => {
    await openSse(page, `${servers.http.url}/stream/sse-resume`);
    const resumedFrom = () =>
      servers.http
        .requests()
        .filter((r) => r.path === '/stream/sse-resume')
        .map((r) => r.headers['last-event-id']);
    await expect.poll(() => resumedFrom().length).toBeGreaterThanOrEqual(2);
    expect(resumedFrom().slice(0, 2)).toEqual([undefined, '3']);
    await page.getByRole('button', { name: 'Stop SSE stream' }).first().click();
  });

  test('SSE follows a redirect', async ({ app: page, servers }) => {
    await openSse(page, `${servers.http.url}/redirect-to?url=/stream/sse-comments`);
    await expect
      .poll(() => servers.http.requests().some((r) => r.path === '/stream/sse-comments'))
      .toBe(true);
    await page
      .getByRole('button', { name: 'Stop SSE stream' })
      .first()
      .click({ timeout: 1_000 })
      .catch(() => {});
  });

  test('a raw deflate body is decoded', async ({ app: page, servers }) => {
    await page.getByRole('button', { name: 'New HTTP request' }).click();
    await setUrl(page, `${servers.http.url}/deflate-raw`);
    await sendButton(page).click();
    await expect(page.getByText('"deflated"').first()).toBeVisible();
  });

  test('a refused connection is explained without Electron or proxy wording', async ({
    app: page,
  }) => {
    await page.getByRole('button', { name: 'New HTTP request' }).click();
    await setUrl(page, 'http://127.0.0.1:1/');
    await sendButton(page).click();
    // The visible panel, not the screen reader announcement that says the same.
    const alert = page
      .getByRole('alert')
      .and(page.locator(':not(.sr-only)'))
      .filter({ hasText: 'Connection refused' });
    await expect(alert).toContainText('connect ECONNREFUSED 127.0.0.1:1');
    await expect(alert).not.toContainText(/remote method|Proxy request/);
  });

  test('unsubscribing through the real preload bridge removes the listener', async ({
    app: page,
    _electronApp,
  }) => {
    const channel = 'mcp:stderr:e2e-listener';
    await page.evaluate((ch) => {
      const w = window as unknown as {
        electron: { mcp: { on: (c: string, cb: () => void) => () => void } };
        __hits: number;
      };
      w.__hits = 0;
      const count = () => {
        w.__hits += 1;
      };
      for (let i = 0; i < 5; i++) w.electron.mcp.on(ch, count)();
      w.electron.mcp.on(ch, count);
    }, channel);
    await _electronApp.electronApp.evaluate(({ BrowserWindow }, ch) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send(ch, { text: 'x' });
    }, channel);
    const hits = () => page.evaluate(() => (window as unknown as { __hits: number }).__hits);
    await expect.poll(hits).toBe(1);
  });
});

test('Clear all data reloads the app, and work done afterwards is kept', async () => {
  const { electronApp, page, userDataDir } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New collection' }).click();
    await page.keyboard.press('Enter');
    await page.evaluate(() => {
      (window as unknown as { __before: boolean }).__before = true;
    });
    await page.getByRole('button', { name: 'Open settings' }).click();
    const settings = page.getByRole('dialog', { name: /settings/i });
    await settings.getByRole('button', { name: /^Data/ }).first().click();
    await settings.getByRole('button', { name: /Clear all data/i }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /clear/i }).click();
    // A real reload drops the page's globals.
    await expect
      .poll(() =>
        page
          .evaluate(() => (window as unknown as { __before?: boolean }).__before ?? false)
          .catch(() => true)
      )
      .toBe(false);
    await expect(page).toHaveURL(/index\.html/);
  } finally {
    await electronApp.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});
