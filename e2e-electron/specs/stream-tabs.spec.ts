import type { ElectronApplication, Page } from '@playwright/test';
import { switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * WebSocket / Socket.IO tabs keep their settings in connection stores, not in
 * the tab: closing, reopening, duplicating and saving have to carry them along.
 * Fields are typed with the keyboard, as controlled inputs that rewrite their
 * own text only fail that way.
 */
async function fileMenu(electronApp: ElectronApplication, label: string) {
  await electronApp.evaluate(({ BrowserWindow, Menu }, itemLabel) => {
    const file = Menu.getApplicationMenu()?.items.find((item) => item.label === 'File');
    const item = file?.submenu?.items.find((entry) => entry.label === itemLabel);
    if (!item) throw new Error(`File menu has no "${itemLabel}" item`);
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
  }, label);
}

const wsUrl = (page: Page) => page.getByRole('textbox', { name: 'WebSocket URL' });

/** The options pane; it may already be open from the tab before. */
async function openOptions(page: Page, field: string) {
  const pane = page.getByLabel(field, { exact: true });
  if (!(await pane.isVisible())) await page.getByRole('button', { name: /Options/ }).click();
  await expect(pane).toBeVisible();
}

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab');

test.describe('Desktop connection tabs', () => {
  test('a saved WebSocket tab survives close, reopen, save and duplicate', async ({
    app: page,
    servers,
    _electronApp,
  }) => {
    const url = `${servers.ws.url}/echo?room=reopen`;
    await switchMode(page, 'ws');
    await wsUrl(page).fill(url);
    await openOptions(page, 'WebSocket subprotocols');
    const subprotocols = page.getByLabel('WebSocket subprotocols');
    await subprotocols.click();
    await page.keyboard.type('graphql-ws, chat');
    await expect(subprotocols).toHaveValue('graphql-ws, chat');

    // Never saved and never "dirty": the shortcut still opens the save dialog.
    await page.keyboard.press('Control+s');
    const save = page.getByRole('dialog', { name: 'Save to collection' });
    await save.getByLabel('Request name').fill('Reopen me');
    const newCollection = save.getByRole('radio', { name: 'New', exact: true });
    if (await newCollection.isVisible()) await newCollection.click();
    await save.getByLabel('New collection name').fill('Connection tabs');
    await save.getByRole('button', { name: 'Save request' }).click();
    await expect(save).toBeHidden();

    await fileMenu(_electronApp.electronApp, 'Close Tab');
    await expect(wsUrl(page).and(page.locator(`[value="${url}"]`))).toHaveCount(0);
    await fileMenu(_electronApp.electronApp, 'Reopen Closed Tab');
    await expect(wsUrl(page)).toHaveValue(url);
    await expect(subprotocols).toHaveValue('graphql-ws, chat');

    // Saving the reopened tab must not blank the saved item.
    await page.keyboard.press('Control+s');
    await fileMenu(_electronApp.electronApp, 'Close Tab');
    await page.getByRole('treeitem', { name: /Reopen me/ }).click();
    await expect(wsUrl(page)).toHaveValue(url);
    await expect(subprotocols).toHaveValue('graphql-ws, chat');

    const before = await tabs(page).count();
    await tabs(page).filter({ hasText: 'Reopen me' }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
    await expect(tabs(page)).toHaveCount(before + 1);
    await expect(wsUrl(page)).toHaveValue(url);
  });

  test('an open bulk edit stays with its own tab', async ({ app: page }) => {
    await switchMode(page, 'ws');
    await openOptions(page, 'WebSocket subprotocols');
    await page.getByRole('button', { name: 'Bulk edit' }).click();
    await expect(page.getByRole('button', { name: 'Apply changes', exact: true })).toBeVisible();

    await switchMode(page, 'ws');
    await openOptions(page, 'WebSocket subprotocols');
    await expect(page.getByLabel('WebSocket subprotocols')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apply changes', exact: true })).toHaveCount(0);
  });

  test('a handshake the server refuses is reported once, not retried', async ({
    app: page,
    servers,
  }) => {
    // The HTTP mock answers the upgrade request with a plain 404.
    const url = `${servers.http.url.replace('http:', 'ws:')}/no-socket-here`;
    await switchMode(page, 'ws');
    await wsUrl(page).fill(url);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();

    await expect(page.getByText(/Unexpected server response: 404/).first()).toBeVisible();
    await expect(page.getByText(/^Not reconnecting: the server refused/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    await expect(page.getByText(/^Reconnecting in/)).toHaveCount(0);
  });

  test('Socket.IO: a number can be retyped, and a refused connection says why', async ({
    app: page,
  }) => {
    await switchMode(page, 'socketio');
    await openOptions(page, 'Delay (ms)');
    const delay = page.getByLabel('Delay (ms)', { exact: true });
    await delay.click();
    await page.keyboard.press('End');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
    await expect(delay).toHaveValue('');
    await page.keyboard.type('500');
    await expect(delay).toHaveValue('500');

    await page.getByRole('textbox', { name: 'Socket.IO server URL' }).fill('http://127.0.0.1:1');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText(/connect ECONNREFUSED 127\.0\.0\.1:1/).first()).toBeVisible();
    await page
      .getByRole('button', { name: /^(Cancel|Disconnect)/ })
      .first()
      .click();
  });
});
