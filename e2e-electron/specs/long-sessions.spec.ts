import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, launchApp } from '../fixtures/electronApp';
import { test as base } from '../fixtures/servers';

/** Long histories, large collections and many sends must not slow the app down. */

const test = base.extend<{ profile: string }>({
  profile: async ({}, use) => {
    const directory = mkdtempSync('/tmp/restura-e2e-long-');
    await use(directory);
    rmSync(directory, { recursive: true, force: true });
  },
});

const STORE_ROW = 'history-storage';

/** Clear history says how many requests it would delete. */
async function expectHistoryCount(page: Page, count: number, answer = 'Cancel') {
  await page.getByRole('button', { name: 'Clear history' }).click();
  const prompt = page.getByRole('alertdialog', { name: 'Clear history?' });
  await expect(prompt).toContainText(`${count} requests are deleted`);
  await prompt.getByRole('button', { name: answer }).click();
}

/** Ids of the stored history rows. */
const historyRows = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('restura-db');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const keys = await new Promise<string[]>((resolve) => {
      const all = db.transaction('history').objectStore('history').getAllKeys();
      all.onsuccess = () => resolve(all.result as string[]);
    });
    db.close();
    return keys;
  });

/** The history as v1.30.0 stored it: every entry in one row. */
const storeOldHistory = (page: Page, count: number) =>
  page.evaluate(
    async ([name, entries]) => {
      const history = Array.from({ length: entries }, (_, i) => ({
        id: `history-old-${i}`,
        timestamp: Date.now() - (i + 1) * 60_000,
        request: {
          id: `old-${i}`,
          name: `Old ${i}`,
          type: 'http',
          method: 'GET',
          url: `http://127.0.0.1:9/old/${i}`,
          headers: [],
          params: [],
          body: { type: 'none' },
          auth: { type: 'none' },
        },
      }));
      const state = { history, favorites: ['history-old-1'], pageSize: 20 };
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('restura-db');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const change = db.transaction('history', 'readwrite');
      change.objectStore('history').put({
        id: name,
        name,
        updatedAt: 1,
        timestamp: 1,
        method: '',
        url: '',
        encryptedData: JSON.stringify({ state, version: 5 }),
      });
      await new Promise((resolve) => {
        change.oncomplete = resolve;
      });
      db.close();
    },
    [STORE_ROW, count] as const
  );

test('the history of an older version is split into rows and survives sends and restarts', async ({
  profile,
  servers,
}) => {
  test.setTimeout(90_000);
  const env = { RESTURA_USER_DATA_DIR: profile };
  let { electronApp, page } = await launchApp(env);
  await storeOldHistory(page, 60);
  await electronApp.close();

  ({ electronApp, page } = await launchApp(env, false));
  const historyTab = () => page.getByRole('tab', { name: 'History', exact: true });
  await historyTab().click();
  await expectHistoryCount(page, 60);
  await expect.poll(async () => (await historyRows(page)).length).toBe(61);
  const before = await historyRows(page);

  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url}/json`);
  await sendButton(page).click();
  await expect.poll(async () => (await historyRows(page)).length).toBe(62);
  await expectHistoryCount(page, 61);
  // The entries already stored keep their rows.
  expect(await historyRows(page)).toEqual(expect.arrayContaining(before));
  await electronApp.close();

  ({ electronApp, page } = await launchApp(env, false));
  await historyTab().click();
  await expectHistoryCount(page, 61, 'Clear history');
  await expect.poll(() => historyRows(page)).toEqual([STORE_ROW]);
  await electronApp.close();
});

test('a large collection starts closed, stays as left, and the palette draws a few rows', async ({
  profile,
}) => {
  test.setTimeout(90_000);
  const file = path.join(profile, 'large.json');
  const item = (name: string) => ({ name, request: { method: 'GET', url: 'http://127.0.0.1:9/' } });
  const folder = (_: unknown, f: number) => ({
    name: `Area ${f}`,
    item: Array.from({ length: 60 }, (_, i) => item(`Call ${f}-${i}`)),
  });
  writeFileSync(
    file,
    JSON.stringify({
      info: {
        name: 'Large',
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: Array.from({ length: 10 }, folder),
    })
  );
  const env = { RESTURA_USER_DATA_DIR: profile };
  let { electronApp, page } = await launchApp(env);
  await page.getByRole('button', { name: 'Import collection' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#file-upload-postman').setInputFiles(file);
  await dialog.getByRole('button', { name: 'Confirm import' }).click();
  const rows = () => page.locator('[data-tree-row]');
  await expect(rows()).toHaveCount(11);
  await expect(dialog).toBeHidden();
  await page.getByText('Area 3', { exact: true }).click();
  await expect(rows()).toHaveCount(71);

  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByText(/more\. Type to find them\./).first()).toBeVisible();
  expect(await page.getByRole('option').count()).toBeLessThan(300);
  await page.keyboard.type('Call 9-59');
  await expect(page.getByRole('option', { name: /Call 9-59/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await electronApp.close();

  ({ electronApp, page } = await launchApp(env, false));
  await expect(rows()).toHaveCount(71);
  await electronApp.close();
});

test('responses shown before are freed', async ({ app: page, servers }) => {
  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url}/json`);
  const before = servers.http.requestCount();
  for (let sent = 1; sent <= 8; sent++) {
    await sendButton(page).click();
    await expect.poll(() => servers.http.requestCount()).toBe(before + sent);
    await expect(page.getByTestId('response-pane')).toBeVisible();
  }
  const cdp = await page.context().newCDPSession(page);
  /** Response panes in memory: shown and left over. */
  const responsePanes = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'HTMLElement.prototype' });
    const { objects } = await cdp.send('Runtime.queryObjects', {
      prototypeObjectId: result.objectId as string,
    });
    const { result: count } = await cdp.send('Runtime.callFunctionOn', {
      objectId: objects.objectId as string,
      returnByValue: true,
      functionDeclaration: `function () {
        const panes = this.filter((el) => {
          // Prototypes are in the list too; their getters throw.
          try { return el.getAttribute('data-testid') === 'response-pane'; }
          catch { return false; }
        });
        const shown = panes.filter((el) => el.isConnected).length;
        return { shown, fewLeft: panes.length - shown < 3 };
      }`,
    });
    await cdp.send('Runtime.releaseObject', { objectId: objects.objectId as string });
    return count.value as unknown;
  };
  await expect.poll(responsePanes).toEqual({ shown: 1, fewLeft: true });
});
