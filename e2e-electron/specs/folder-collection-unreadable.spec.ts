import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../fixtures/electronApp';

/** Folder collections with files that Restura cannot read (a merge half done, a slip by hand). */

const requestYaml = (name: string, url: string, seq = 1) =>
  `info:\n  name: ${name}\n  type: http\n  seq: ${seq}\nhttp:\n  method: GET\n  url: ${url}\n`;
const conflict = (yaml: string) =>
  yaml.replace('  url:', '<<<<<<< HEAD\n  url: http://127.0.0.1:9/ours\n=======\n  url:');

const tabStrip = (page: Page) => page.getByRole('tablist', { name: 'Request tabs' });
const url = (page: Page) => page.getByRole('textbox', { name: 'Request URL' });

async function openFolder(electronApp: ElectronApplication, page: Page, directory: string) {
  await electronApp.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, directory);
  await page.getByRole('button', { name: 'Open from folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Open collection' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/**
 * Close the window as far as its "Save changes?" question, and answer Cancel. The app asks only
 * once its database writes have landed; leaving the page without this can drop the last edit.
 */
async function closeUntilAsked(electronApp: ElectronApplication) {
  await electronApp.evaluate(async ({ BrowserWindow, dialog }) => {
    const { showMessageBox } = dialog;
    try {
      await new Promise<void>((resolve) => {
        dialog.showMessageBox = async (...args: unknown[]) => {
          const { buttons = [] } = args.at(-1) as Electron.MessageBoxOptions;
          resolve();
          return { response: buttons.indexOf('Cancel'), checkboxChecked: false };
        };
        BrowserWindow.getAllWindows()[0]?.close();
      });
    } finally {
      dialog.showMessageBox = showMessageBox;
    }
  });
}

test.describe('folder collection with unreadable files', () => {
  let directory: string;
  /** Unique per test: the window (and its sidebar) is shared by the worker. */
  let name: Record<'collection' | 'orders' | 'users' | 'team', string>;
  const file = (relative: string) => path.join(directory, relative);
  const notice = (page: Page) => page.getByRole('group', { name: /could not be read/ });
  const row = (page: Page, item: string) => page.getByRole('treeitem', { name: item });

  async function collectionMenu(page: Page, item: string) {
    const collection = row(page, name.collection);
    await collection.hover();
    await collection
      .locator('xpath=following::button[@aria-label="Collection options"][1]')
      .click();
    await page.getByRole('menuitem', { name: item }).click();
  }
  async function rename(page: Page, item: string, to: string) {
    await row(page, item).focus();
    await page.keyboard.press('F2');
    const input = page.getByRole('textbox', { name: /^Rename/ });
    await input.fill(to);
    await input.press('Enter');
    await expect(row(page, to)).toBeVisible();
  }

  test.beforeEach(() => {
    const stamp = Date.now();
    name = {
      collection: `Unread ${stamp}`,
      orders: `Orders ${stamp}`,
      users: `Users ${stamp}`,
      team: `Team ${stamp}`,
    };
    const root = mkdtempSync('/tmp/restura-unread-');
    // Not in afterEach: a "folder is missing" notice for the last test's collection would come up
    // in the shared window during the next test, and move a menu that is open below the edge.
    process.once('exit', () => rmSync(root, { recursive: true, force: true }));
    directory = path.join(root, name.collection);
    mkdirSync(file('team'), { recursive: true });
    writeFileSync(
      file('opencollection.yml'),
      `opencollection: 1.0.0\ninfo:\n  name: ${name.collection}\n`
    );
    writeFileSync(file('orders.yml'), requestYaml(name.orders, 'http://127.0.0.1:9/orders'));
    writeFileSync(file('team/_folder.yaml'), `info:\n  name: ${name.team}\n  seq: 2\n`);
    writeFileSync(file('team/users.yml'), requestYaml(name.users, 'http://127.0.0.1:9/users'));
  });

  test('opens with the rest, says what is wrong, and loads the file once it is fixed', async ({
    app: page,
    _electronApp,
  }) => {
    const good = readFileSync(file('team/users.yml'), 'utf8');
    writeFileSync(file('team/users.yml'), conflict(good));
    writeFileSync(file('broken.yaml'), 'info: { name: Broken, type: http }\n');
    await openFolder(_electronApp.electronApp, page, directory);

    await expect(row(page, name.orders)).toBeVisible();
    await expect(notice(page)).toContainText('2 files could not be read');
    await expect(notice(page)).toContainText(/team\/users\.yml\s*Line 7: .*Git conflict markers/);
    await expect(notice(page)).toContainText(/broken\.yaml\s*http: /);

    const shown = _electronApp.electronApp.evaluate(
      ({ shell }) =>
        new Promise<string>((resolve) => {
          shell.showItemInFolder = resolve;
        })
    );
    await notice(page).getByRole('button', { name: 'Show team/users.yml in its folder' }).click();
    expect(await shown).toBe(file('team/users.yml'));

    writeFileSync(file('team/users.yml'), good);
    await expect(row(page, name.users)).toBeVisible({ timeout: 10_000 });
    await expect(notice(page)).toContainText('1 file could not be read');
    rmSync(file('broken.yaml'));
    await expect(notice(page)).toHaveCount(0, { timeout: 10_000 });
  });

  test('a save never writes or deletes the file, and its open tab keeps working', async ({
    app: page,
    _electronApp,
  }) => {
    await openFolder(_electronApp.electronApp, page, directory);
    // From now on in Restura's list of managed files, under the name it has.
    await collectionMenu(page, 'Sync to disk');
    const users = 'team/users.yml';
    await expect.poll(() => existsSync(file('.restura-managed-files.json'))).toBe(true);
    await row(page, name.users).click();
    await expect(url(page)).toHaveValue('http://127.0.0.1:9/users');

    const good = readFileSync(file(users), 'utf8');
    const broken = conflict(good);
    writeFileSync(file(users), broken);
    await expect(notice(page)).toContainText(users, { timeout: 10_000 });
    const tab = tabStrip(page).getByRole('tab', { selected: true });
    await expect(tab).toHaveAccessibleName(name.users);
    await expect(row(page, name.users)).toBeVisible();

    // An edit to it stays in the app; the others are saved.
    await url(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type('/mine');
    await page.keyboard.press('ControlOrMeta+s');
    await rename(page, name.orders, `Renamed ${name.orders}`);
    await rename(page, name.team, `Renamed ${name.team}`);
    await collectionMenu(page, 'Sync to disk');
    await expect(page.getByText(`Not saved: "${name.users}"`)).toBeVisible();
    await expect
      .poll(() => existsSync(file(`renamed-${name.orders.toLowerCase().replace(' ', '-')}.yml`)))
      .toBe(true);
    expect(readFileSync(file(users), 'utf8')).toBe(broken);

    // Deleting its folder in the app does not delete it either.
    await row(page, `Renamed ${name.team}`).focus();
    await page.keyboard.press('Delete');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await collectionMenu(page, 'Sync to disk');
    await expect
      .poll(() =>
        existsSync(file(`renamed-${name.team.toLowerCase().replace(' ', '-')}/_folder.yaml`))
      )
      .toBe(false);
    expect(readFileSync(file(users), 'utf8')).toBe(broken);

    // Once fixed it is back.
    writeFileSync(file(users), good);
    await expect(row(page, name.users)).toBeVisible({ timeout: 10_000 });
    await expect(notice(page)).toHaveCount(0);
  });

  test('a file fixed by hand is replaced only by the edited request, after Keep local', async ({
    app: page,
    _electronApp,
  }) => {
    await openFolder(_electronApp.electronApp, page, directory);
    await collectionMenu(page, 'Sync to disk');
    const users = 'team/users.yml';
    await expect.poll(() => existsSync(file('.restura-managed-files.json'))).toBe(true);
    const good = readFileSync(file(users), 'utf8');
    const merged = good.replace('/users', '/merged');
    const breakIt = async () => {
      writeFileSync(file(users), conflict(good));
      await expect(notice(page)).toContainText(users, { timeout: 10_000 });
    };
    const keepLocal = async (question: string) => {
      const dialog = page.getByRole('dialog', { name: question });
      await dialog.getByRole('button', { name: 'Keep local' }).click({ timeout: 10_000 });
      await expect(dialog).toHaveCount(0);
    };

    // Only another request was edited, and the file is fixed while the app is closed.
    await breakIt();
    await rename(page, name.orders, `Renamed ${name.orders}`);
    await closeUntilAsked(_electronApp.electronApp);
    const address = page.url();
    await page.goto('about:blank');
    writeFileSync(file(users), merged);
    await page.goto(address);
    await keepLocal('Unsaved changes');
    await expect
      .poll(() => existsSync(file(`renamed-${name.orders.toLowerCase().replace(' ', '-')}.yml`)))
      .toBe(true);
    await expect(notice(page)).toHaveCount(0);
    expect(readFileSync(file(users), 'utf8')).toBe(merged);
    await row(page, name.users).click();
    await expect(url(page)).toHaveValue('http://127.0.0.1:9/merged');

    // Edited itself, and saved once while the file was broken.
    await breakIt();
    await url(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type('/mine');
    await page.keyboard.press('ControlOrMeta+s');
    await collectionMenu(page, 'Sync to disk');
    await expect(page.getByText(`Not saved: "${name.users}"`)).toBeVisible();
    writeFileSync(file(users), good);
    await keepLocal('File changed on disk');
    await expect.poll(() => readFileSync(file(users), 'utf8')).toContain('/merged/mine');
    await expect(notice(page)).toHaveCount(0);
  });

  test('git does not commit the file', async ({ app: page, _electronApp }) => {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: 'pipe' });
    git('init', '-b', 'main');
    git('config', 'user.name', 'Restura E2E');
    git('config', 'user.email', 'e2e@restura.dev');
    git('config', 'commit.gpgsign', 'false');
    git('add', '-A');
    git('commit', '-m', 'baseline');
    git('remote', 'add', 'origin', 'https://git.example.com/acme/shop.git');
    writeFileSync(file('orders.yml'), conflict(readFileSync(file('orders.yml'), 'utf8')));
    await openFolder(_electronApp.electronApp, page, directory);
    await collectionMenu(page, 'Git…');
    const dialog = page.getByRole('dialog', { name: new RegExp(name.collection) });
    await dialog.getByRole('button', { name: 'Sync', exact: true }).click();
    await expect(page.getByText(/orders\.yml is not valid YAML \(line 7\)/).first()).toBeVisible();
    expect(git('status', '--porcelain').trim()).toBe('M orders.yml');
    await page.keyboard.press('Escape');
  });
});
