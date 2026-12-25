import { mkdtempSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { startMockWsServer } from '../../e2e/mocks/wsServer';
import { switchMode } from '../../e2e/utils/selectors';
import { test as base, expect, launchApp } from '../fixtures/electronApp';

/** A connection tab comes back after a restart with its message, so a Save keeps it. */

const test = base.extend<{ profile: string }>({
  profile: async ({}, use) => {
    const directory = mkdtempSync('/tmp/restura-e2e-streams-');
    await use(directory);
    rmSync(directory, { recursive: true, force: true });
  },
});

const message = (page: Page) => page.getByLabel('Message to send');

test('Ctrl+S after a restart keeps the saved WebSocket message', async ({ profile }) => {
  test.setTimeout(90_000);
  const env = { RESTURA_USER_DATA_DIR: profile };
  const server = await startMockWsServer();
  let { electronApp, page } = await launchApp(env);
  await switchMode(page, 'ws');
  await page.getByRole('textbox', { name: 'WebSocket URL' }).fill(`${server.url}/echo`);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await message(page).fill('subscribe {{room}}');
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(message(page)).toBeDisabled();
  await page.keyboard.press('Control+s');
  const save = page.getByRole('dialog', { name: 'Save to collection' });
  await save.getByLabel('Request name').fill('Prices');
  await save.getByPlaceholder('New collection name').fill('Sockets');
  await save.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(save).toBeHidden();
  await electronApp.close();

  ({ electronApp, page } = await launchApp(env));
  const tab = page
    .getByRole('tablist', { name: 'Request tabs' })
    .getByRole('tab', { name: /Prices/ });
  await tab.click();
  await expect(message(page)).toHaveValue('subscribe {{room}}');
  await page.keyboard.press('Control+s');
  await tab.click({ button: 'middle' });
  await expect(tab).toHaveCount(0);
  await page.getByRole('treeitem', { name: /Prices/ }).click();
  await expect(message(page)).toHaveValue('subscribe {{room}}');
  await electronApp.close();
  await server.close();
});
