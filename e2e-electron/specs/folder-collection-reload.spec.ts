import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../fixtures/electronApp';

/** Folder collections: what happens to open tabs when the files change on disk. */

const requestYaml = (name: string, url: string) =>
  `info:\n  name: ${name}\n  type: http\nhttp:\n  method: GET\n  url: ${url}\n`;

async function openFolder(electronApp: ElectronApplication, page: Page, directory: string) {
  await electronApp.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, directory);
  await page.getByRole('button', { name: 'Open from folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Open collection' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

const tabStrip = (page: Page) => page.getByRole('tablist', { name: 'Request tabs' });
const url = (page: Page) => page.getByRole('textbox', { name: 'Request URL' });

test.describe('folder collection changed on disk', () => {
  let directory: string;
  /** Unique per test: the window (and its sidebar) is shared by the worker. */
  let users: string;
  let billing: string;
  /** Saving may rename a file to the app's own naming scheme: read them all. */
  const savedFiles = () =>
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(path.join(directory, entry.name), 'utf8'))
      .join('\n');
  const file = (name: string) => path.join(directory, `${name}.yml`);

  test.beforeEach(async ({ app: page, _electronApp }) => {
    const root = mkdtempSync('/tmp/restura-reload-');
    // Not after the test: the collection stays open in the shared window, which
    // would report the deleted files over the next test.
    process.once('exit', () => rmSync(root, { recursive: true, force: true }));
    const stamp = Date.now();
    directory = path.join(root, `Reload ${stamp}`);
    users = `Users ${stamp}`;
    billing = `Billing ${stamp}`;
    mkdirSync(directory);
    writeFileSync(
      path.join(directory, 'opencollection.yml'),
      `opencollection: 1.0.0\ninfo:\n  name: ${path.basename(directory)}\n`
    );
    writeFileSync(file(users), requestYaml(users, 'http://127.0.0.1:9/v1'));
    await openFolder(_electronApp.electronApp, page, directory);
    await page.getByRole('treeitem', { name: users }).click();
    await expect(url(page)).toHaveValue('http://127.0.0.1:9/v1');
  });

  test('an unedited open tab follows the file', async ({ app: page }) => {
    writeFileSync(file(users), requestYaml(users, 'http://127.0.0.1:9/v2'));
    await expect(url(page)).toHaveValue('http://127.0.0.1:9/v2', { timeout: 10_000 });
    await expect(tabStrip(page).getByRole('tab', { name: users, exact: true })).toBeVisible();
  });

  test('saving an edited tab asks before it replaces the newer file', async ({ app: page }) => {
    await url(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type('/mine');
    writeFileSync(file(users), requestYaml(users, 'http://127.0.0.1:9/v3'));
    await expect(page.getByText(`"${users}" was changed outside this tab`)).toBeVisible({
      timeout: 10_000,
    });
    await expect(url(page)).toHaveValue('http://127.0.0.1:9/v1/mine');

    await page.keyboard.press('ControlOrMeta+s');
    const ask = page.getByRole('alertdialog', { name: 'Replace the newer version?' });
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(tabStrip(page).getByRole('tab', { selected: true })).toHaveAccessibleName(
      /unsaved changes/
    );
    await page.keyboard.press('ControlOrMeta+s');
    await ask.getByRole('button', { name: 'Replace newer version' }).click();
    await expect(tabStrip(page).getByRole('tab', { selected: true })).toHaveAccessibleName(users);
    const group = page.getByRole('treeitem', { name: path.basename(directory) });
    await group.hover();
    await group.locator('xpath=following::button[@aria-label="Collection options"][1]').click();
    await page.getByRole('menuitem', { name: 'Sync to disk' }).click();
    await expect.poll(savedFiles).toContain('/v1/mine');
  });

  test('a deleted request does not hand its tab to a new one', async ({ app: page }) => {
    rmSync(file(users));
    writeFileSync(file(billing), requestYaml(billing, 'http://127.0.0.1:9/charge'));
    await expect(page.getByRole('treeitem', { name: billing })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('treeitem', { name: users })).toHaveCount(0);
    await expect(tabStrip(page).getByRole('tab', { selected: true })).toHaveAccessibleName(
      `${users}, unsaved changes`
    );
    // Unlinked: Save asks where to put it instead of replacing the new file.
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.getByRole('dialog', { name: 'Save to collection' })).toBeVisible();
    await page.keyboard.press('Escape');
    expect(readFileSync(file(billing), 'utf8')).toContain('/charge');
  });
});
