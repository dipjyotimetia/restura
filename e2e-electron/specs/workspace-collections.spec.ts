import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { sendButton, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * Collection auth, variables and the {{ picker on the desktop Send path, set up
 * the way a user does it: through the settings dialog and by typing. The proof
 * is what the mock server received.
 */
const NAME = 'Workspace spec';

const postman = (baseUrl: string, name = NAME) =>
  Buffer.from(
    JSON.stringify({
      info: {
        name,
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      variable: [{ key: 'base', value: baseUrl }],
      auth: {
        type: 'apikey',
        apikey: [
          { key: 'key', value: 'X-Imported' },
          { key: 'value', value: 'imported' },
          { key: 'in', value: 'header' },
        ],
      },
      item: [
        {
          name: 'Users',
          item: [
            { name: 'List users', request: { method: 'GET', url: '{{base}}/echo?from=saved' } },
          ],
        },
      ],
    })
  );

async function importCollection(page: Page, baseUrl: string, name = NAME) {
  // The sidebar keeps the panel the previous spec chose.
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
  await page.getByRole('button', { name: 'Import collection' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import collection' });
  // The dialog keeps the format the previous spec chose.
  await dialog.getByRole('button').filter({ hasText: 'Postman' }).first().click();
  await dialog.locator('#file-upload-postman').setInputFiles({
    name: 'workspace.postman_collection.json',
    mimeType: 'application/json',
    buffer: postman(baseUrl, name),
  });
  await dialog.getByRole('button', { name: 'Confirm import' }).click();
  await expect(dialog).toBeHidden();
}

async function openCollectionMenu(page: Page, name: string) {
  // Collections accumulate in the shared desktop window: target this one's row.
  const row = page
    .getByRole('tree', { name: 'Collections' })
    .getByText(name, { exact: true })
    .first()
    .locator('xpath=ancestor::*[.//button[@aria-label="Collection options"]][1]');
  await row.hover();
  await row.getByRole('button', { name: 'Collection options' }).click();
}

test('collection auth and variables reach the wire, also from History and a duplicated tab', async ({
  app: page,
  servers,
}) => {
  await importCollection(page, servers.http.url);
  const tree = page.getByRole('tree', { name: 'Collections' });

  // Choose another auth type for the collection. The request inherits, so it must
  // send the new one, not a copy of the auth the import came with.
  await openCollectionMenu(page, NAME);
  await page.getByRole('menuitem', { name: 'Collection settings' }).click();
  const settings = page.getByRole('dialog', { name: /Collection settings/ });
  await settings.getByRole('button', { name: 'Bearer', exact: true }).click();
  await settings.getByLabel('Token', { exact: true }).pressSequentially('from-collection');
  await settings.getByRole('button', { name: 'Save settings' }).click();
  await expect(settings).toBeHidden();

  if (!(await tree.getByText('List users', { exact: true }).isVisible())) {
    await page.getByRole('button', { name: 'Expand all' }).click();
  }
  await tree.getByText('List users', { exact: true }).click();

  const authorized = () =>
    servers.http
      .requests()
      .filter((r) => r.path === '/echo?from=saved')
      .map((r) => [r.headers.authorization, r.headers['x-imported']]);
  const tabs = page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab');

  await sendButton(page).click();
  await expect.poll(authorized).toEqual([['Bearer from-collection', undefined]]);

  await tabs.filter({ hasText: 'List users' }).last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Duplicate/ }).click();
  await expect(tabs.filter({ hasText: 'List users (copy)' })).toHaveCount(1);
  await sendButton(page).click();
  await expect.poll(() => authorized().length).toBe(2);

  await page.getByRole('tab', { name: 'History', exact: true }).click();
  await page
    .getByRole('button', { name: /^Open .*\/echo/ })
    .first()
    .click();
  await sendButton(page).click();
  await expect.poll(() => authorized().length).toBe(3);
  expect(authorized()).toEqual(Array(3).fill(['Bearer from-collection', undefined]));
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
});

test('a variable is chosen from the {{ list with the keyboard', async ({ app: page, servers }) => {
  await switchMode(page, 'http');
  const url = page.getByRole('textbox', { name: 'Request URL' });
  await url.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(`${servers.http.url}/echo?id={{randomUU`);
  await expect(page.getByRole('option', { name: /randomUUID/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(url).toHaveValue(/\{\{\$?randomUUID\}\}$/);
  expect(servers.http.requests().filter((r) => r.path.startsWith('/echo?id='))).toHaveLength(0);

  await page.keyboard.press('Enter');
  await expect
    .poll(() => servers.http.requests().map((r) => r.path))
    .toContainEqual(expect.stringMatching(/^\/echo\?id=[0-9a-f-]{36}$/));

  // Arrow keys move, Tab inserts, and the rest of the edited token is replaced.
  await url.press('End');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(url).toHaveValue(/\/echo\?id=\{\{[^{}]+\}\}$/);
  await expect(url).toBeFocused();
});

test('Stop marks the cancelled request as stopped, not failed', async ({ app: page }) => {
  const sockets = new Set<import('node:net').Socket>();
  const hanging = createServer(() => {}).on('connection', (socket) => sockets.add(socket));
  await new Promise<void>((resolve) => hanging.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = hanging.address() as AddressInfo;
    await importCollection(page, `http://127.0.0.1:${port}`, 'Hanging spec');
    await openCollectionMenu(page, 'Hanging spec');
    await page.getByRole('menuitem', { name: 'Run collection' }).click();
    const dialog = page.getByRole('dialog', { name: /Run collection/ });

    // The number fields take what is typed: this used to give 15 and 0250.
    await dialog.getByLabel('Iterations').press('End');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('2');
    await expect(dialog.getByLabel('Iterations')).toHaveValue('2');

    await dialog.getByRole('button', { name: /^Run 1 request/ }).click();
    await expect(dialog.getByText('Running List users…')).toBeVisible();
    await expect.poll(() => sockets.size).toBe(1);
    await dialog.getByRole('button', { name: 'Stop', exact: true }).click();

    await expect(dialog.getByText('Stopped', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Stopped before it finished')).toBeVisible();
    await expect(dialog.getByText(/^\d+ failed$/)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Runs', exact: true }).click();
    await expect(page.getByRole('button', { name: /Hanging spec.*Stopped/s })).toBeVisible();
    await page.getByRole('tab', { name: 'Collections', exact: true }).click();
  } finally {
    for (const socket of sockets) socket.destroy();
    hanging.close();
  }
});

test('Bruno export gets its own folder and asks before replacing it', async ({
  app: page,
  _electronApp,
}) => {
  const picked = join(_electronApp.userDataDir, 'bruno-exports');
  mkdirSync(picked, { recursive: true });
  await _electronApp.electronApp.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as never;
  }, picked);
  await importCollection(page, 'http://127.0.0.1:1', 'Bruno spec');

  const exportBruno = async () => {
    await openCollectionMenu(page, 'Bruno spec');
    await page.getByRole('menuitem', { name: 'Export' }).hover();
    await page.getByRole('menuitem', { name: /^Bruno/ }).hover();
    await page.getByRole('menuitem', { name: /^Bruno/ }).click();
    await page.getByRole('button', { name: 'Export without secrets' }).click();
  };
  await exportBruno();
  const file = join(picked, 'Bruno spec', 'bruno.json');
  await expect.poll(() => existsSync(file)).toBe(true);
  expect(existsSync(join(picked, 'bruno.json'))).toBe(false);
  const first = readFileSync(file, 'utf8');

  await exportBruno();
  const prompt = page.getByRole('alertdialog', { name: 'Replace existing export?' });
  await expect(prompt).toContainText('Bruno files');
  await prompt.getByRole('button', { name: 'Cancel' }).click();
  await expect(prompt).toBeHidden();
  expect(readFileSync(file, 'utf8')).toBe(first);
});

test('renaming a tab from its menu can be typed straight away', async ({ app: page }) => {
  await switchMode(page, 'http');
  const tabs = page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab');
  await tabs.last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await expect(page.getByRole('textbox', { name: 'Rename request' })).toBeFocused();
  await page.keyboard.type('Typed name');
  await page.keyboard.press('Enter');
  await expect(tabs.filter({ hasText: 'Typed name' })).toHaveCount(1);
});
