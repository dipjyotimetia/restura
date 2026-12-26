import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { launchApp } from '../fixtures/electronApp';
import { expect, test } from '../fixtures/servers';

/** The response size limit, the viewer with a large body, and "Send and download". */

const MB = 1024 * 1024;
const folder = mkdtempSync(
  path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'restura-downloads-')
);

/** Answer the native save dialog with this file, or by closing it. */
async function answerSaveDialog(electronApp: ElectronApplication, name: string | null) {
  const filePath = name === null ? '' : path.join(folder, name);
  await electronApp.evaluate(({ dialog }, picked) => {
    dialog.showSaveDialog = async () => ({ canceled: picked === '', filePath: picked });
  }, filePath);
}

async function sendAndDownload(page: Page) {
  await page.getByRole('button', { name: 'More ways to send' }).click();
  await page.getByRole('menuitem', { name: /Send and download/ }).click();
}

test.afterAll(() => rmSync(folder, { recursive: true, force: true }));

test.beforeEach(async ({ app: page }) => {
  await switchMode(page, 'http');
});

test('reads past 10 MB, shows the start, and keeps working', async ({ app: page, servers }) => {
  await setUrl(page, `${servers.http.url}/large?mb=12&kind=line&gzip=1`);
  await sendButton(page).click();
  const pane = page.getByTestId('response-pane');
  await expect(pane.getByText('12 MB', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(pane.getByText(/^Showing the first 256 KB of 12 MB/)).toBeVisible();

  await setUrl(page, `${servers.http.url}/large?mb=12&kind=json`);
  await sendButton(page).click();
  await expect(pane.getByText(/^Showing the first 2 MB of/)).toBeVisible({ timeout: 20_000 });
  await pane.getByRole('button', { name: 'Show all' }).click();
  await expect(pane.getByText(/^Not formatted because the body is large/)).toBeVisible();
});

test('a response over the limit offers the limit and a download', async ({
  app: page,
  servers,
  _electronApp,
}) => {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('restura:open-settings', { detail: 'requests' }))
  );
  const limit = page.getByRole('spinbutton', { name: 'Response size limit in megabytes' });
  await expect(limit).toHaveValue('50');
  await limit.fill('2');
  await page.keyboard.press('Escape');

  await setUrl(page, `${servers.http.url}/large?mb=3&kind=binary&name=export.bin`);
  await sendButton(page).click();
  const pane = page.getByTestId('response-pane');
  await expect(
    pane.getByText('Response too large (max 2MB; the server announced 3MB)')
  ).toBeVisible();

  await answerSaveDialog(_electronApp.electronApp, 'export.bin');
  await pane.getByRole('button', { name: 'Send again and download' }).click();
  await expect(pane.getByText('Saved to a file: export.bin (3 MB).')).toBeVisible();
  expect(statSync(path.join(folder, 'export.bin')).size).toBe(3 * MB);

  await pane.getByRole('tab', { name: /Headers/ }).click();
  await expect(pane.getByText('content-disposition')).toBeVisible();
  await pane.getByRole('tab', { name: /^Body/ }).click();

  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('restura:open-settings', { detail: 'requests' }))
  );
  await limit.fill('50');
  await page.keyboard.press('Escape');
});

test('Send and download follows redirects and decompresses into the file', async ({
  app: page,
  servers,
  _electronApp,
}) => {
  await answerSaveDialog(_electronApp.electronApp, 'moved.json');
  await setUrl(page, `${servers.http.url}/moved-download?mb=11&kind=json&gzip=1`);
  await sendAndDownload(page);
  const pane = page.getByTestId('response-pane');
  await expect(pane.getByText(/^Saved to a file: moved\.json/)).toBeVisible({ timeout: 20_000 });
  const rows = JSON.parse(readFileSync(path.join(folder, 'moved.json'), 'utf8')) as unknown[];
  expect(rows.at(-1)).toBe(0);
  expect(rows.length).toBeGreaterThan(100_000);
});

test('an error status is shown, not saved', async ({ app: page, servers, _electronApp }) => {
  await answerSaveDialog(_electronApp.electronApp, 'error.json');
  await setUrl(page, `${servers.http.url}/large?mb=0&kind=json&status=503`);
  await sendAndDownload(page);
  await expect(
    page.getByText(/Not saved to a file: the server answered 503 Service Unavailable/)
  ).toBeVisible();
  expect(readdirSync(folder)).not.toContain('error.json');
});

test('a closed dialog, a broken connection and Cancel leave nothing behind', async ({
  app: page,
  servers,
  _electronApp,
}) => {
  const before = readdirSync(folder);
  const pane = page.getByTestId('response-pane');

  await answerSaveDialog(_electronApp.electronApp, null);
  await setUrl(page, `${servers.http.url}/large?mb=1&kind=text`);
  await sendAndDownload(page);
  await expect(pane.getByText('Not saved: the save dialog was closed.')).toBeVisible();

  await answerSaveDialog(_electronApp.electronApp, 'never.bin');
  await setUrl(page, `${servers.http.url}/broken-download`);
  await sendAndDownload(page);
  await expect(
    pane.getByText(/Download not saved: the response broke off after 1\.0 MB/)
  ).toBeVisible();

  await setUrl(page, `${servers.http.url}/slow-download`);
  await sendAndDownload(page);
  await expect(page.getByRole('progressbar', { name: 'Download progress' })).toBeVisible();
  await expect(page.getByText(/MB of 12\.5 MB/)).toBeVisible({ timeout: 10_000 });
  expect(readdirSync(folder).some((name) => name.endsWith('.part'))).toBe(true);
  await page.getByRole('button', { name: 'Cancel request' }).click();
  await expect(page.getByText('Request cancelled')).toBeVisible();
  await expect.poll(() => readdirSync(folder)).toEqual(before);
});

test('quitting during a download removes the unfinished file', async ({ servers }) => {
  const { electronApp, page, userDataDir } = await launchApp();
  const before = readdirSync(folder);
  await switchMode(page, 'http');
  await answerSaveDialog(electronApp, 'quit.bin');
  await setUrl(page, `${servers.http.url}/slow-download`);
  await sendAndDownload(page);
  const partials = () => readdirSync(folder).filter((name) => name.endsWith('.part'));
  await expect.poll(partials).toHaveLength(1);
  await electronApp.close();
  expect(readdirSync(folder)).toEqual(before);
  rmSync(userDataDir, { recursive: true, force: true });
});
