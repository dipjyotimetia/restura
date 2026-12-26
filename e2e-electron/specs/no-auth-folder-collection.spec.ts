import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { sendButton } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * A Postman "No Auth" request, saved as files and opened again, must not start
 * sending the collection's credential.
 */

const SECRET = 'folder-collection-secret';
const treeItem = (page: Page, name: string) => page.getByRole('treeitem', { name });

const pickFolder = (electronApp: ElectronApplication, directory: string) =>
  electronApp.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, directory);

async function collectionMenu(page: Page, collection: string, entry: string): Promise<void> {
  const row = treeItem(page, collection);
  await row.hover();
  await row.locator('xpath=following::button[@aria-label="Collection options"][1]').click();
  await page.getByRole('menuitem', { name: entry }).click();
}

const postman = (stamp: number, url: string) => {
  const request = (auth?: object) => ({ method: 'GET', url, ...(auth && { auth }) });
  return {
    info: {
      name: `Leak ${stamp}`,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: SECRET }] },
    item: [
      { name: `Login ${stamp}`, request: request({ type: 'noauth' }) },
      { name: `Orders ${stamp}`, request: request() },
      { name: `Signed ${stamp}`, request: request({ type: 'hawk', hawk: [] }) },
      {
        name: `Public ${stamp}`,
        auth: { type: 'noauth' },
        item: [{ name: `Health ${stamp}`, request: request() }],
      },
    ],
  };
};

test.describe('No Auth in a folder collection', () => {
  let directory: string;
  let stamp: number;

  test.beforeEach(() => {
    const created = mkdtempSync('/tmp/restura-no-auth-');
    directory = created;
    stamp = Date.now();
    // Not after the test: the collection stays open in the shared window, which
    // would report the deleted files over the next test.
    process.once('exit', () => rmSync(created, { recursive: true, force: true }));
  });

  test('survives saving as files and opening the folder again', async ({
    app: page,
    servers,
    _electronApp,
  }) => {
    const name = `Leak ${stamp}`;
    await page.getByRole('button', { name: 'Import collection' }).click();
    const importer = page.getByRole('dialog', { name: 'Import collection' });
    await importer.getByRole('button').filter({ hasText: 'Postman' }).first().click();
    await importer
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'leak.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(postman(stamp, `${servers.http.url}/headers`))),
      });
    await importer.getByRole('button', { name: 'Confirm import' }).click();
    await page.keyboard.press('Escape');

    await pickFolder(_electronApp.electronApp, directory);
    await collectionMenu(page, name, 'Save as files');
    const save = page.getByRole('dialog', { name: 'Save collection to folder' });
    await save.getByRole('button', { name: 'Choose folder' }).click();
    await save.getByRole('button', { name: 'Save collection' }).click();
    await expect(save).toHaveCount(0);

    await collectionMenu(page, name, 'Delete');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(treeItem(page, name)).toHaveCount(0);

    // Credentials are never written to files; a team keeps a variable or its own token there.
    const root = path.join(directory, 'opencollection.yml');
    writeFileSync(root, readFileSync(root, 'utf8').replace('token: ""', `token: "${SECRET}"`));
    await page.getByRole('button', { name: 'Open from folder' }).click();
    const open = page.getByRole('dialog');
    await open.getByRole('button', { name: 'Choose folder' }).click();
    await open.getByRole('button', { name: 'Open collection' }).click();
    await expect(open).toHaveCount(0);

    const show = async (item: string) => {
      if ((await treeItem(page, item).count()) === 0)
        await treeItem(page, `Public ${stamp}`).click();
      await treeItem(page, item).click();
      await page.getByRole('tab', { name: /^Auth/ }).click();
    };
    const send = async (item: string) => {
      await show(item);
      const before = servers.http.requests().length;
      await sendButton(page).click();
      await expect.poll(() => servers.http.requests().length).toBe(before + 1);
      return servers.http.requests().at(-1)?.headers.authorization;
    };

    expect(await send(`Orders ${stamp}`)).toBe(`Bearer ${SECRET}`);
    expect(await send(`Login ${stamp}`)).toBeUndefined();
    await expect(
      page.getByText(/^Sent with no auth\. It does not inherit the Bearer/)
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'No Auth' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(await send(`Health ${stamp}`)).toBeUndefined();

    const sent = servers.http.requests().length;
    await show(`Signed ${stamp}`);
    await sendButton(page).click();
    await expect(page.getByText(/^not sent: Postman auth type "hawk"/)).toBeVisible();
    expect(servers.http.requests()).toHaveLength(sent);

    // The user can let it inherit after all, and that is saved too.
    await show(`Login ${stamp}`);
    await page.getByRole('button', { name: 'Inherit (Bearer)' }).click();
    await page.keyboard.press('ControlOrMeta+s');
    expect(await send(`Login ${stamp}`)).toBe(`Bearer ${SECRET}`);
    await collectionMenu(page, name, 'Sync to disk');
    const login = path.join(directory, `login-${stamp}.yaml`);
    await expect.poll(() => readFileSync(login, 'utf8')).not.toContain('auth');
  });
});
