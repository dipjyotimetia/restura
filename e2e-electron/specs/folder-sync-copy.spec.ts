import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/electronApp';

/** A cloud drive that kept two versions of one request, in a folder open in the app. */

async function setFolderSync(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('navigation').getByRole('button', { name: 'General' }).click();
  await settings.getByRole('switch', { name: 'Collection sync and sharing' }).click();
  await settings.getByRole('button', { name: 'Close settings' }).click();
}

test('resolving a conflict copy asks once and keeps the version that was picked', async ({
  app: page,
  _electronApp,
}) => {
  const directory = mkdtempSync('/tmp/restura-drive-');
  const stamp = Date.now();
  const original = path.join(directory, 'health.yaml');
  const copy = path.join(directory, 'health (conflicted copy 2026-12-24 101010).yaml');
  const health = (version: string) =>
    `info:\n  name: "Health ${stamp}"\n  type: "http"\nhttp:\n  method: "GET"\n  url: "https://api.example/${version}"\n`;
  writeFileSync(
    path.join(directory, 'opencollection.yml'),
    `opencollection: 1.0.0\ninfo:\n  name: Drive ${stamp}\n`
  );
  writeFileSync(original, health('v1'));

  await setFolderSync(page);
  try {
    await _electronApp.electronApp.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
    }, directory);
    await page.getByRole('button', { name: 'Open from folder' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Open collection' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('treeitem', { name: `Health ${stamp}` }).click();
    const url = page.getByRole('textbox', { name: 'Request URL' });
    await expect(url).toHaveValue('https://api.example/v1');

    // The other machine's edit replaces the file; the drive keeps the loser next to it.
    writeFileSync(copy, health('v3'));
    writeFileSync(original, health('v2'));
    const dialog = page.getByRole('dialog', { name: 'Synced folder conflict' });
    await dialog.getByRole('button', { name: 'Resolve health.yaml' }).click({ timeout: 15_000 });
    await dialog.getByRole('button', { name: /^Use incoming (for|file)/ }).click();
    const resolve = dialog.getByRole('button', { name: 'Resolve file' });
    if (await resolve.isVisible()) await resolve.click();

    await expect(url).toHaveValue('https://api.example/v3');
    // Longer than the watcher takes to report the drive's own write.
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(readFileSync(original, 'utf8')).toContain('/v3');
    expect(existsSync(copy)).toBe(false);
  } finally {
    await setFolderSync(page);
    rmSync(directory, { recursive: true, force: true });
  }
});
