import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../fixtures/gitRemote';

/** Two people on one Git collection: Alice in the app, Bob pushing from his own clone. */

const MANIFEST = '.restura-managed-files.json';
const ROOT = 'opencollection.yml';
const GET = 'users/get-users.yaml';

const request = (name: string, url: string) =>
  `info:\n  type: "http"\n  name: "${name}"\nhttp:\n  method: "GET"\n  url: "${url}"\n`;
const root = (name: string, version: string) =>
  `opencollection: "1.0.0"\ninfo:\n  name: "${name}"\nconfig:\n  environments:\n    - name: "Default"\n      variables:\n        - name: "ver"\n          value: "${version}"\nbundled: false\n`;
const manifest = (...files: string[]) => `${JSON.stringify({ version: 1, files }, null, 2)}\n`;

const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
const write = (directory: string, files: Record<string, string>) => {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), content);
  }
};

/** Start both clones from the same pushed commit on `branch`. */
function startTeam(alice: string, name: string, branch: string) {
  const bare = path.join(path.dirname(alice), 'projects', 'workspace.git');
  run(alice, 'checkout', '-q', '-B', branch);
  write(alice, {
    [ROOT]: root(name, 'v1'),
    [GET]: request('Get users', 'https://base.example/users'),
    [MANIFEST]: manifest(ROOT, GET),
  });
  run(alice, 'add', '-A');
  run(alice, 'commit', '-q', '-m', 'start');
  run(alice, 'push', '-q', bare, `HEAD:refs/heads/${branch}`);
  run(alice, 'fetch', '-q', bare, `+refs/heads/*:refs/remotes/origin/*`);
  run(alice, 'branch', '-q', '--set-upstream-to', `origin/${branch}`);
  const bob = path.join(path.dirname(alice), 'bob');
  cpSync(alice, bob, { recursive: true });
  return {
    bobPushes(files: Record<string, string>, removed: string[] = []) {
      write(bob, files);
      if (removed.length > 0) run(bob, 'rm', '-q', ...removed);
      run(bob, 'add', '-A');
      run(bob, 'commit', '-q', '-m', 'from Bob');
      run(bob, 'push', '-q', bare, `HEAD:refs/heads/${branch}`);
    },
    pushed: (file: string) => run(bare, 'show', `refs/heads/${branch}:${file}`),
    pushedFiles: () =>
      run(bare, 'ls-tree', '-r', '--name-only', `refs/heads/${branch}`).split('\n'),
  };
}

async function openFolder(electronApp: ElectronApplication, page: Page, directory: string) {
  await electronApp.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, directory);
  await page.getByRole('button', { name: 'Open from folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Open collection' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function openGit(page: Page, name: string) {
  await page
    .getByRole('treeitem', { name })
    .locator('xpath=following::button[@aria-label="Collection options"][1]')
    .click();
  await page.getByRole('menuitem', { name: 'Git…' }).click();
  return page.getByRole('dialog', { name: new RegExp(name) });
}

const syncButton = (page: Page) => page.getByRole('button', { name: 'Sync', exact: true });

test.describe('a Git collection two people work on', () => {
  let name: string;
  test.beforeEach(() => {
    name = `Team ${Date.now()}`;
  });

  test('merges a request each of them added, with a workflow, on a branch called fix/#123', async ({
    app: page,
    _electronApp,
    gitRemote: { workspaceDirectory: alice },
  }) => {
    const team = startTeam(alice, name, 'fix/#123');
    team.bobPushes({
      'users/bob.yaml': request('Bob only', 'https://bob.example'),
      [MANIFEST]: manifest(ROOT, 'users/bob.yaml', GET),
    });
    await openFolder(_electronApp.electronApp, page, alice);
    const at = (file: string) => `workflows/billing/${file}`;
    write(alice, {
      'users/alice.yaml': request('Alice only', 'https://alice.example'),
      [MANIFEST]: manifest(ROOT, 'users/alice.yaml', GET),
      [at('workflow.ows.json')]: JSON.stringify({
        document: { dsl: '1.0.3', namespace: 'restura', name: 'billing', version: '1.0.0' },
        do: [{ seed: { set: { source: 'workspace' } } }],
      }),
      [at('bindings.restura.json')]: '{"version":1,"tasks":{}}',
      [at('layout.restura.json')]: '{"version":1,"nodes":{"/do/0/seed":{"x":1,"y":2}}}',
    });
    await expect(page.getByRole('treeitem', { name: 'GET Alice only' })).toBeVisible();

    const dialog = await openGit(page, name);
    await expect(dialog.getByText('fix/#123', { exact: true }).first()).toBeVisible();
    await syncButton(page).click();
    await expect(page.getByText(/^Synced fix\/#123: .*merged remote changes/)).toBeVisible({
      timeout: 100_000,
    });
    expect(team.pushedFiles()).toEqual(
      expect.arrayContaining(['users/alice.yaml', 'users/bob.yaml', at('workflow.ows.json')])
    );
    expect(JSON.parse(team.pushed(MANIFEST)).files.sort()).toEqual(
      [ROOT, 'users/alice.yaml', 'users/bob.yaml', GET].sort()
    );
    await page.keyboard.press('Escape');
    await expect(page.getByRole('treeitem', { name: 'GET Bob only' })).toBeVisible();
  });

  test('a conflict in the root file is still there after a restart, and can be finished', async ({
    app: page,
    _electronApp,
    gitRemote: { workspaceDirectory: alice },
  }) => {
    const team = startTeam(alice, name, 'main');
    team.bobPushes({ [ROOT]: root(name, 'v3') }, [GET]);
    await openFolder(_electronApp.electronApp, page, alice);
    write(alice, {
      [ROOT]: root(name, 'v2'),
      [GET]: request('Get users', 'https://alice.example/users'),
    });
    await openGit(page, name);
    await syncButton(page).click();
    await expect(page.getByText('Merge interrupted')).toBeVisible({ timeout: 100_000 });

    // As after a restart: nothing but the profile and the folder is left.
    await page.reload();
    const unreadRoot = page
      .getByRole('group', { name: /could not be read/ })
      .filter({ hasText: ROOT });
    await unreadRoot.getByRole('button', { name: 'Resolve in Git…' }).click();
    const dialog = page.getByRole('dialog', { name: new RegExp(name) });
    await expect(dialog.getByText('Merge interrupted')).toBeVisible();
    await expect(dialog.getByText('Detached HEAD')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Discard' })).toHaveCount(0);

    await dialog.getByRole('button', { name: `Resolve ${ROOT}` }).click();
    await dialog.getByRole('button', { name: 'Use incoming for /variables/ver/value' }).click();
    await dialog.getByRole('button', { name: 'Resolve file' }).click();
    // Bob deleted it, Alice changed it: deleting is one of the answers.
    await dialog.getByRole('button', { name: `Resolve ${GET}` }).click();
    await dialog.getByRole('button', { name: 'Delete file' }).click();
    await dialog.getByRole('button', { name: 'Continue sync', exact: true }).click();
    await expect(page.getByText(/^Synced main: .*merged remote changes/)).toBeVisible({
      timeout: 100_000,
    });
    expect(team.pushed(ROOT)).toContain('v3');
    expect(team.pushedFiles()).not.toContain(GET);
    expect(run(alice, 'log', '-1', '--format=%B')).not.toContain('Conflicts');
    await page.keyboard.press('Escape');
    await expect(unreadRoot).toHaveCount(0);
  });

  test('says that a Sync waits for a silent remote when reopened, and can cancel it', async ({
    app: page,
    _electronApp,
    gitRemote: { workspaceDirectory: alice },
  }) => {
    startTeam(alice, name, 'main');
    const sockets: Socket[] = [];
    const silent = createServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    try {
      run(alice, 'remote', 'set-url', 'origin', `https://127.0.0.1:${port}/a.git`);
      await openFolder(_electronApp.electronApp, page, alice);
      await openGit(page, name);
      const connected = new Promise<void>((resolve) => silent.once('connection', () => resolve()));
      await syncButton(page).click();
      await connected;
      await page.keyboard.press('Escape');

      const dialog = await openGit(page, name);
      await expect(dialog.getByText(/Sync is still running/)).toBeVisible();
      await expect(dialog.getByText('Working tree clean')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Cancel Sync' }).click();
      await expect(page.getByText(/^Sync cancelled/)).toBeVisible();
      await expect(dialog.getByText('Working tree clean')).toBeVisible();
      expect(readFileSync(path.join(alice, GET), 'utf8')).toContain('base.example');
      await page.keyboard.press('Escape');
    } finally {
      silent.close();
      // Git's own transport helper outlives a stopped git until the connection drops.
      for (const socket of sockets) socket.destroy();
    }
  });
});
