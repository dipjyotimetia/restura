import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/gitRemote';

/**
 * Ctrl+S on a request in a folder collection updates the collection in the app,
 * not its folder. Git Sync used to look only at the folder and answer "already
 * up to date" while the edit was never committed.
 */
const url = (page: Page) => page.getByRole('textbox', { name: 'Request URL' });

async function editAndSave(page: Page, text: string): Promise<void> {
  await url(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
  await page.keyboard.press('ControlOrMeta+s');
  await expect(
    page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab', { selected: true })
  ).not.toHaveAccessibleName(/unsaved changes/);
}

async function openGitDialog(page: Page) {
  const collection = page.getByRole('treeitem', { name: 'Git E2E' });
  await collection.locator('xpath=following::button[@aria-label="Collection options"][1]').click();
  await page.getByRole('menuitem', { name: 'Git…' }).click();
  const dialog = page.getByRole('dialog', { name: /Git E2E/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('Git Sync commits and pushes an edit saved only in the app', async ({
  app: page,
  _electronApp,
  gitRemote,
}) => {
  const directory = gitRemote.workspaceDirectory;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: 'pipe' });
  const onDisk = () =>
    readdirSync(directory, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.ya?ml$/.test(file) && !file.startsWith('.git'))
      .map((file) => readFileSync(path.join(directory, file), 'utf8'))
      .join('\n');

  await _electronApp.electronApp.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, directory);
  await page.getByRole('button', { name: 'Open from folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Open collection' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('treeitem', { name: 'GET Get users', exact: true }).click();
  await expect(url(page)).toHaveValue('https://local.example/users');

  await editAndSave(page, '/mine');
  expect(onDisk()).not.toContain('/users/mine');

  const dialog = await openGitDialog(page);
  await expect(dialog.getByText(/not saved to its folder yet/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Sync', exact: true }).click();
  await expect(page.getByText(/^Synced main: committed/)).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByText(/not saved to its folder yet/)).toHaveCount(0);
  expect(onDisk()).toContain('https://local.example/users/mine');
  expect(git('grep', '-h', 'users/mine', 'origin/main')).toContain('local.example/users/mine');
  await page.keyboard.press('Escape');

  // Save to disk on its own: the change then shows up for staging.
  await editAndSave(page, '/2');
  const again = await openGitDialog(page);
  await expect(again.getByText('Working tree clean')).toBeVisible();
  await again.getByRole('button', { name: 'Save to disk' }).click();
  await expect(again.getByText('Unstaged', { exact: true })).toBeVisible();
  await expect(again.getByRole('button', { name: 'Stage', exact: true })).toHaveCount(1);
  expect(onDisk()).toContain('https://local.example/users/mine/2');
});
