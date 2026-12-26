import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { sendButton } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** What a save does to a folder that people and other tools write to as well. */

const row = (page: Page, name: string) => page.getByRole('treeitem', { name });
const url = (page: Page) => page.getByRole('textbox', { name: 'Request URL' });

const pickFolder = (electronApp: ElectronApplication, directory: string) =>
  electronApp.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, directory);

test.describe('saving a folder collection somebody else wrote', () => {
  let directory: string;
  let name: string;
  let stamp: number;
  const file = (relative: string) => path.join(directory, relative);
  const read = (relative: string) => readFileSync(file(relative), 'utf8');

  async function open(electronApp: ElectronApplication, page: Page) {
    await pickFolder(electronApp, directory);
    await page.getByRole('button', { name: 'Open from folder' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Open collection' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  async function syncToDisk(page: Page) {
    await row(page, name).hover();
    await row(page, name)
      .locator('xpath=following::button[@aria-label="Collection options"][1]')
      .click();
    await page.getByRole('menuitem', { name: 'Sync to disk' }).click();
  }
  /** Add to the URL of the open request, and save it in the app. */
  async function edit(page: Page, suffix: string) {
    await url(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type(suffix);
    await page.keyboard.press('ControlOrMeta+s');
  }

  test.beforeEach(({ servers }) => {
    stamp = Date.now();
    name = `Shared ${stamp}`;
    const root = mkdtempSync('/tmp/restura-save-');
    // Not after the test: the collection stays open in the shared window, which
    // would report the deleted files over the next test.
    process.once('exit', () => rmSync(root, { recursive: true, force: true }));
    directory = path.join(root, 'shared');
    mkdirSync(file('hand'), { recursive: true });
    writeFileSync(
      file('opencollection.yml'),
      `# the team's collection\nopencollection: 1.0.0\ninfo: { name: ${name} }\nrequest:\n  auth: { type: bearer, token: '{{token}}' }\n`
    );
    writeFileSync(
      file('hand/01-login.yaml'),
      `# written by hand\ninfo:\n  name: Login ${stamp}\n  type: http\nhttp:\n  method: GET\n  url: ${servers.http.url}/headers\n  auth: { type: apikey, key: X-Key, value: '{{apiKey}}', placement: header }\n`
    );
    writeFileSync(
      file('Get Health.yml'),
      `info:\n  name: Health ${stamp}\n  type: http\n  tags: [smoke]\nhttp:\n  method: GET\n  url: https://health.example/v1\n`
    );
  });

  test('changes only the edited file, and keeps names, comments and {{variables}}', async ({
    app: page,
    _electronApp,
  }) => {
    const untouched = ['opencollection.yml', 'hand/01-login.yaml'];
    const before = untouched.map(read);
    await open(_electronApp.electronApp, page);
    await row(page, `Health ${stamp}`).click();
    await edit(page, '/mine');
    await syncToDisk(page);
    await expect.poll(() => read('Get Health.yml')).toContain('/v1/mine');
    expect(read('Get Health.yml')).toContain('smoke');
    expect(untouched.map(read)).toEqual(before);
    // The list of managed files is written after the request file.
    await expect
      .poll(() => readdirSync(directory).sort())
      .toEqual(['.restura-managed-files.json', 'Get Health.yml', 'hand', 'opencollection.yml']);
    expect(readdirSync(file('hand'))).toEqual(['01-login.yaml']);
    await expect(page.getByText(/Credentials were not written/)).toHaveCount(0);
  });

  test('a closed conflict dialog is no answer: nothing is overwritten until one is given', async ({
    app: page,
    _electronApp,
  }) => {
    await open(_electronApp.electronApp, page);
    await row(page, `Health ${stamp}`).click();
    await edit(page, '/mine');
    writeFileSync(file('Get Health.yml'), read('Get Health.yml').replace('/v1', '/v2'));
    const dialog = page.getByRole('dialog', { name: 'File changed on disk' });
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await syncToDisk(page);
    await expect(dialog).toBeVisible();
    expect(read('Get Health.yml')).toContain('/v2');
    await page.keyboard.press('Escape');

    const notice = page.getByRole('group', { name: 'Files changed on disk' });
    await notice.getByRole('button', { name: 'Resolve…' }).click();
    await dialog.getByRole('button', { name: 'Load external' }).click();
    await expect(notice).toHaveCount(0);
    expect(read('Get Health.yml')).toContain('/v2');
  });

  test('a folder that was moved can be located, with the edits made meanwhile', async ({
    app: page,
    _electronApp,
  }) => {
    await open(_electronApp.electronApp, page);
    await row(page, `Health ${stamp}`).click();
    const moved = `${directory}-moved`;
    renameSync(directory, moved);
    const notice = page.getByRole('group', { name: 'The folder is missing' });
    await expect(notice).toContainText(directory, { timeout: 15_000 });
    await edit(page, '/mine');

    directory = moved;
    await pickFolder(_electronApp.electronApp, moved);
    await notice.getByRole('button', { name: 'Locate…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Unsaved changes' });
    await dialog.getByRole('button', { name: 'Keep local' }).click();
    await expect(notice).toHaveCount(0);
    await expect.poll(() => read('Get Health.yml')).toContain('/v1/mine');
    expect(existsSync(file('health.yaml'))).toBe(false);
  });

  test('a request under folder settings that cannot be read borrows no credential', async ({
    app: page,
    servers,
    _electronApp,
  }) => {
    writeFileSync(
      file('opencollection.yml'),
      `opencollection: 1.0.0\ninfo: { name: ${name} }\nrequest:\n  auth: { type: bearer, token: root-${stamp} }\n`
    );
    writeFileSync(
      file('hand/_folder.yaml'),
      '<<<<<<< HEAD\ninfo: { name: hand }\nrequest: { auth: { type: none } }\n=======\n'
    );
    writeFileSync(
      file('hand/alpha.yaml'),
      `info:\n  name: Alpha ${stamp}\n  type: http\nhttp:\n  method: GET\n  url: ${servers.http.url}/headers\n`
    );
    await open(_electronApp.electronApp, page);
    if ((await row(page, `Alpha ${stamp}`).count()) === 0) await row(page, 'hand').last().click();
    await row(page, `Alpha ${stamp}`).click();
    const sent = servers.http.requests().length;
    await sendButton(page).click();
    await expect(page.getByText(/^not sent: hand\/_folder\.yaml cannot be read/)).toBeVisible();
    expect(servers.http.requests()).toHaveLength(sent);
  });
});
