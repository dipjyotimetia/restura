import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  _electron,
  test as base,
  type ElectronApplication,
  expect,
  type Page,
} from '@playwright/test';
import { setUrl } from '../../e2e/utils/selectors';

/** Damaged, unreadable or unwritable saved data is never met with silence (ADR 0014). */

const ROOT = path.resolve(__dirname, '../..');
const MAIN_JS = path.join(ROOT, 'dist/electron/electron/main/main.js');

const test = base.extend<{ profile: string }>({
  profile: async ({}, use) => {
    const directory = mkdtempSync('/tmp/restura-e2e-saved-data-');
    await use(directory);
    rmSync(directory, { recursive: true, force: true });
  },
});

// Several starts of the app per test.
test.setTimeout(120_000);

/** A start that may be met by a notice over the workspace, which launchApp waits for. */
async function start(profile: string): Promise<{ electronApp: ElectronApplication; page: Page }> {
  const electronApp = await _electron.launch({
    args: [MAIN_JS],
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      RESTURA_DISABLE_AUTO_UPDATE: 'true',
      RESTURA_USER_DATA_DIR: profile,
    },
  });
  // A choice in the notice restarts the app: here the test does that itself.
  await electronApp.evaluate(({ app }) => {
    app.relaunch = () => undefined;
  });
  return { electronApp, page: await electronApp.firstWindow() };
}

async function firstStart(profile: string) {
  const started = await start(profile);
  await started.page.getByRole('button', { name: 'Skip to workspace' }).click();
  return started;
}

const row = (page: Page, name: string) => page.getByRole('treeitem', { name });

async function addCollection(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'New collection', exact: true }).click();
  const rename = page.getByRole('textbox', { name: 'Rename collection' });
  await rename.fill(name);
  await rename.press('Enter');
  await expect(row(page, name)).toBeVisible();
}

/** Two starts, so that the second one copied a database that held data. */
async function profileWithData(profile: string): Promise<string> {
  const { electronApp, page } = await firstStart(profile);
  await addCollection(page, 'Kept');
  await electronApp.close();
  const second = await start(profile);
  await expect(row(second.page, 'Kept')).toBeVisible();
  await expect.poll(() => existsSync(path.join(profile, 'saved-data-copies/good'))).toBe(true);
  await second.electronApp.close();
  return path.join(profile, 'IndexedDB/file__0.indexeddb.leveldb');
}

const files = (directory: string, pattern: RegExp) =>
  readdirSync(directory)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(directory, name));
const setAside = (profile: string) => files(profile, /^saved-data-damaged-/);

test('a damaged database is kept, announced, and the last copy can be restored', async ({
  profile,
}) => {
  const database = await profileWithData(profile);
  const tables = files(database, /\.ldb$/);
  expect(tables.length).toBeGreaterThan(0);
  for (const table of tables) truncateSync(table, 100);

  const { electronApp, page } = await start(profile);
  const notice = page.getByRole('alertdialog', { name: 'Your saved data was damaged' });
  await expect(notice).toBeVisible();
  const [folder] = setAside(profile);
  await expect(notice).toContainText(folder as string);
  const closed = electronApp.waitForEvent('close');
  await notice.getByRole('button', { name: 'Restore the copy' }).click();
  await closed;

  const restored = await start(profile);
  await expect(row(restored.page, 'Kept')).toBeVisible();
  await restored.electronApp.close();
});

test('a database that cannot be opened is announced and set aside only when asked', async ({
  profile,
}) => {
  const database = await profileWithData(profile);
  for (const manifest of files(database, /^MANIFEST-/)) rmSync(manifest);

  const { electronApp, page } = await start(profile);
  const notice = page.getByRole('alertdialog', { name: 'Your saved data cannot be opened' });
  await expect(notice).toContainText(path.dirname(database));
  expect(setAside(profile)).toEqual([]);
  const closed = electronApp.waitForEvent('close');
  await notice.getByRole('button', { name: 'Set aside and start empty' }).click();
  await closed;

  const empty = await start(profile);
  await expect(empty.page.getByText('No collections yet')).toBeVisible();
  await empty.electronApp.close();
  const [folder] = setAside(profile);
  const kept = path.join(folder as string, 'IndexedDB', path.basename(database));
  expect(files(kept, /\.ldb$/).length).toBeGreaterThan(0);
});

test('changes made while nothing can be written are announced, then saved', async ({ profile }) => {
  const { electronApp, page } = await firstStart(profile);
  // What a full disk does to IndexedDB, as the page sees it.
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('Internal error committing transaction.', 'UnknownError');
    };
    Object.assign(window, {
      freeSpace: () => {
        IDBObjectStore.prototype.put = put;
      },
    });
  });
  await addCollection(page, 'Made on a full disk');
  await expect(page.getByText('Your changes are not being saved')).toBeVisible();

  // Quitting now would drop them, so it asks.
  await electronApp.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = async (...args: unknown[]) => {
      const { message, buttons } = args.at(-1) as Electron.MessageBoxOptions;
      Object.assign(globalThis, { quitQuestion: message });
      return { response: buttons?.indexOf('Cancel') ?? 0, checkboxChecked: false };
    };
    app.quit();
  });
  await expect
    .poll(() => electronApp.evaluate(() => Reflect.get(globalThis, 'quitQuestion')))
    .toBe("Save changes to Restura's database before quitting?");

  await page.evaluate(() => Reflect.get(window, 'freeSpace')());
  await expect(page.getByText('Saving works again')).toBeVisible({ timeout: 40_000 });
  await electronApp.close();
  const again = await start(profile);
  await expect(row(again.page, 'Made on a full disk')).toBeVisible();
  await again.electronApp.close();
});

test('a damaged keychain-secrets file is named, with where it was kept', async ({ profile }) => {
  writeFileSync(path.join(profile, 'restura-secret-handles.json'), 'cut off');
  const { electronApp, page } = await firstStart(profile);
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Keychain secrets' }).click();
  await expect(page.getByText('A damaged file was replaced by an empty one')).toBeVisible();
  const [kept] = files(profile, /^restura-secret-handles\.corrupt-/);
  await expect(page.getByText(path.basename(kept as string))).toBeVisible();
  expect(statSync(kept as string).size).toBe('cut off'.length);
  await electronApp.close();
});

test('SIGTERM quits like Quit does: the last edit is saved', async ({ profile }) => {
  test.skip(process.platform === 'win32', 'Windows has no SIGTERM');
  const { electronApp, page } = await firstStart(profile);
  await setUrl(page, 'http://127.0.0.1:9/typed-just-before-shutdown');
  const closed = electronApp.waitForEvent('close');
  electronApp.process().kill('SIGTERM');
  await closed;
  expect(existsSync(path.join(profile, 'window-state.json'))).toBe(true);
  const again = await start(profile);
  await expect(again.page.getByText('typed-just-before-shutdown').first()).toBeVisible();
  await again.electronApp.close();
});
