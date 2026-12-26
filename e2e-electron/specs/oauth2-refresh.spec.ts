import type { Page } from '@playwright/test';
import {
  type RotatingTokenServer,
  startRotatingTokenServer,
} from '../../e2e/mocks/rotatingTokenServer';
import { sendButton, switchMode } from '../../e2e/utils/selectors';
import { test as base, expect } from '../fixtures/electronApp';

/**
 * One OAuth 2.0 login kept on a collection, at a server that ends it when a
 * spent refresh token comes back. Everything that uses the login takes part.
 */

const test = base.extend<{ idp: RotatingTokenServer }>({
  idp: async ({}, use) => {
    const idp = await startRotatingTokenServer();
    await use(idp);
    await idp.close();
  },
});

const treeItem = (page: Page, name: string) => page.getByRole('treeitem', { name });
const cancelButton = (page: Page) => page.getByRole('button', { name: /^Cancel/ }).first();

const collection = (name: string, url: string) => {
  const oauth2 = {
    grant_type: 'password_credentials',
    clientId: 'desk',
    clientSecret: 's3cret',
    accessTokenUrl: `${url}/token`,
    username: 'ada',
    password: 'pw',
    client_authentication: 'header',
  };
  return {
    info: {
      name,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: {
      type: 'oauth2',
      oauth2: Object.entries(oauth2).map(([key, value]) => ({ key, value, type: 'string' })),
    },
    item: ['first', 'second'].map((path) => ({
      name: `${name} ${path}`,
      request: { method: 'GET', url: `${url}/${path}` },
    })),
  };
};

async function collectionMenu(page: Page, name: string, entry: string | RegExp): Promise<void> {
  const row = treeItem(page, name).first();
  await row.hover();
  await row.locator('xpath=following::button[@aria-label="Collection options"][1]').click();
  await page.getByRole('menuitem', { name: entry }).click();
}

test('a login with a rotating refresh token outlives parallel sends, a cancel, a run and a stream', async ({
  app: page,
  idp,
}) => {
  const name = `Login ${Date.now()}`;
  await page.getByRole('button', { name: 'Import collection' }).click();
  const importer = page.getByRole('dialog', { name: 'Import collection' });
  await importer.getByRole('button').filter({ hasText: 'Postman' }).first().click();
  await importer
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'login.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(collection(name, idp.url))),
    });
  await importer.getByRole('button', { name: 'Confirm import' }).click();
  await page.keyboard.press('Escape');

  // The server takes the client from the Basic header only, as the import says.
  await collectionMenu(page, name, 'Collection settings');
  const settings = page.getByRole('dialog');
  await settings.getByRole('tab', { name: /^Auth/ }).click();
  await settings.getByRole('button', { name: 'Get access token' }).click();
  await expect(settings.getByPlaceholder('Token will appear here after authorization')).toHaveValue(
    'at-1'
  );
  await settings.getByRole('button', { name: 'Save settings' }).click();
  await expect(settings).toHaveCount(0);

  const paths = () => idp.calls().map(({ path }) => path);
  const idle = () => expect(sendButton(page)).toBeVisible();

  // Two tabs that need the same refresh at once share it.
  await treeItem(page, `${name} first`).click();
  await sendButton(page).click();
  await treeItem(page, `${name} second`).click();
  await sendButton(page).click();
  await expect.poll(() => paths().sort()).toEqual(['/first', '/second']);
  await idle();
  expect(idp.spent()).toEqual(['rt-1']);

  // Cancelled while the server is replacing the token: the new one is still kept.
  await sendButton(page).click();
  await expect.poll(() => idp.spent()).toEqual(['rt-1', 'rt-2']);
  await cancelButton(page).click();
  await idle();
  await page.waitForTimeout(600);
  expect(paths()).toHaveLength(2);
  await sendButton(page).click();
  await expect.poll(() => paths().length).toBe(3);
  await idle();

  await collectionMenu(page, name, /^Run/);
  const runner = page.getByRole('dialog');
  await runner.getByRole('button', { name: /^Run \d+ request/ }).click();
  await expect(runner.getByText(/^\d+ passed$/)).toBeVisible();
  await page.keyboard.press('Escape');

  await sendButton(page).click();
  await expect.poll(() => paths().length).toBe(6);
  await idle();

  // A stream refreshes the login as well.
  await switchMode(page, 'sse');
  await page.getByRole('textbox', { name: 'SSE endpoint URL' }).fill(`${idp.url}/events`);
  await page.keyboard.press('Control+s');
  const save = page.getByRole('dialog', { name: 'Save to collection' });
  await save.getByLabel('Request name').fill(`${name} events`);
  await save.getByRole('combobox').first().click();
  await page.getByRole('option', { name, exact: true }).click();
  await save.getByRole('button', { name: 'Save request' }).click();
  await expect(save).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect.poll(() => paths().at(-1)).toBe('/events');
  await expect(page.getByText(/hello Bearer at-/).first()).toBeVisible();
  await page.getByRole('button', { name: /^(Cancel|Disconnect)$/ }).click();

  expect(idp.revoked()).toBe(false);
  expect(new Set(idp.spent()).size).toBe(idp.spent().length);
});
