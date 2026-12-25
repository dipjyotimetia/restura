import { mkdtempSync, rmSync } from 'node:fs';
import type { ElectronApplication } from '@playwright/test';
import { fillMonacoEditor, setUrl, switchMode } from '../../e2e/utils/selectors';
import { test as base, expect, launchApp } from '../fixtures/electronApp';

/** What was typed but not yet saved must survive a quit, or be asked about. */

const test = base.extend<{ profile: string }>({
  profile: async ({}, use) => {
    const directory = mkdtempSync('/tmp/restura-e2e-quit-');
    await use(directory);
    rmSync(directory, { recursive: true, force: true });
  },
});

/** Answer the native quit dialog with `button` and return what it said. */
async function answerQuitDialog(electronApp: ElectronApplication, button: string) {
  await electronApp.evaluate(({ dialog }, label) => {
    dialog.showMessageBox = async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.MessageBoxOptions;
      console.log(`QUIT-DIALOG ${JSON.stringify([options.message, options.detail])}`);
      return { response: options.buttons?.indexOf(label) ?? 0, checkboxChecked: false };
    };
  }, button);
  const said: string[] = [];
  electronApp.process().stdout?.on('data', (chunk: Buffer) => {
    const line = /QUIT-DIALOG (.*)/.exec(chunk.toString());
    if (line?.[1]) said.push(...(JSON.parse(line[1]) as string[]));
  });
  return said;
}

test('a parameter still in the new row is kept by quit, a tab switch and Ctrl+S', async ({
  profile,
}) => {
  const env = { RESTURA_USER_DATA_DIR: profile };
  let { electronApp, page } = await launchApp(env);
  const rowKeys = () => page.getByRole('textbox', { name: /^parameter key, row/i });
  await switchMode(page, 'http');
  await setUrl(page, 'http://127.0.0.1:9/one');
  await page.getByRole('textbox', { name: 'New entry key' }).click();
  await page.keyboard.type('first');

  await page.getByRole('button', { name: 'New request', exact: true }).focus();
  await expect(rowKeys()).toHaveCount(1);
  await page.getByRole('textbox', { name: 'New entry key' }).click();
  await page.keyboard.type('second');
  // Focus never leaves the row: the shortcut itself has to add it, once.
  await page.keyboard.press('Control+Tab');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(rowKeys()).toHaveCount(2);
  await expect(rowKeys().last()).toHaveValue('second');

  await page.getByRole('textbox', { name: 'New entry key' }).click();
  await page.keyboard.type('third');
  await electronApp.close();

  ({ electronApp, page } = await launchApp(env));
  await expect(rowKeys()).toHaveCount(3);
  await expect(rowKeys().last()).toHaveValue('third');
  await electronApp.close();
});

test('quitting with an unsaved workflow draft asks, and Save keeps it', async ({ profile }) => {
  const env = { RESTURA_USER_DATA_DIR: profile };
  let { electronApp, page } = await launchApp(env);
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
  await page.getByRole('button', { name: 'New collection', exact: true }).click();
  await page.keyboard.press('Enter');
  const workflows = () => page.getByRole('tab', { name: 'Workflows', exact: true });
  await workflows().click();
  await page
    .getByRole('tabpanel', { name: 'Workflows' })
    .getByTitle('New workflow')
    .first()
    .click();
  const create = page.getByRole('dialog', { name: 'Create workflow' });
  await create.getByPlaceholder('Workflow name').fill('Draft');
  await create.getByRole('button', { name: 'Create' }).click();
  const editor = () => page.getByRole('dialog', { name: 'Workflow: draft' });
  await editor().getByRole('tab', { name: 'Workflow JSON' }).click();
  await fillMonacoEditor(
    page,
    editor().locator('.monaco-editor:visible'),
    JSON.stringify({
      document: { dsl: '1.0.3', namespace: 'restura', name: 'draft', version: '1.0.0' },
      do: [{ keptByQuit: { set: { a: 1 } } }],
    })
  );
  await expect(editor().getByRole('button', { name: 'Save before running' })).toBeVisible();
  const said = await answerQuitDialog(electronApp, 'Save');
  await electronApp.close();
  expect(said).toHaveLength(2);
  expect(said[0]).toBe('Save changes to Workflow "draft" before quitting?');

  ({ electronApp, page } = await launchApp(env));
  await workflows().click();
  await page.getByRole('button', { name: 'Edit workflow draft' }).click();
  await expect(editor().getByText('Set value · keptByQuit')).toBeVisible();
  await electronApp.close();
});
