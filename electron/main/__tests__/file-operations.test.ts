// @vitest-environment node
import path from 'node:path';
import { vi } from 'vitest';

vi.mock('electron', () => {
  return {
    app: {
      getPath: vi.fn((name: string) => {
        switch (name) {
          case 'userData':
            return '/tmp/test-userData';
          case 'documents':
            return '/tmp/test-documents';
          case 'home':
            return '/tmp/test-home';
          default:
            return '/tmp/test-other';
        }
      }),
      getVersion: vi.fn().mockReturnValue('1.0.0'),
    },
    ipcMain: {
      handle: vi.fn(),
      on: vi.fn(),
      removeAllListeners: vi.fn(),
    },
    BrowserWindow: class {
      loadURL = vi.fn();
      loadFile = vi.fn();
      on = vi.fn();
      webContents = { send: vi.fn() };
    },
    dialog: {
      showOpenDialog: vi.fn(),
      showSaveDialog: vi.fn(),
    },
    shell: {
      openExternal: vi.fn().mockResolvedValue(undefined),
    },
    safeStorage: {
      isEncryptionAvailable: vi.fn(),
      encryptString: vi.fn(),
      decryptString: vi.fn(),
    },
  };
});

import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { app, ipcMain } from 'electron';
import { IPC } from '../../shared/channels';
import { isPathRealSafe, isPathSafe, registerFileOperationsIPC } from '../storage/file-operations';

describe('file operations IPC surface', () => {
  it('registers exactly the canonical file-operation channels', () => {
    vi.mocked(ipcMain.handle).mockClear();

    registerFileOperationsIPC(() => null);

    const channels = vi.mocked(ipcMain.handle).mock.calls.map(([channel]) => channel);
    expect(channels.sort()).toEqual(
      [
        ...Object.values(IPC.dialog),
        // fs:saveHttpRegression has its own register function (http-regression-case.ts).
        ...Object.values(IPC.fs).filter((channel) => channel !== IPC.fs.saveHttpRegression),
        ...Object.values(IPC.app).filter(
          (channel) => channel === IPC.app.getPath || channel === IPC.app.getVersion
        ),
        ...Object.values(IPC.shell),
      ].sort()
    );
  });
});

describe('isPathSafe', () => {
  it('path inside userData returns true', () => {
    expect(isPathSafe('/tmp/test-userData/collections/myfile.json')).toBe(true);
    expect(isPathSafe('/tmp/test-userData/notes.txt')).toBe(true);
  });

  it('denies main-owned store files and key blobs at the userData root', () => {
    for (const name of [
      'restura-mcp-stdio-consent.json',
      'restura-secret-handles.json',
      'restura-encrypted-store.json',
      'config.json',
      'Anything.JSON',
      '.secret-handles-key',
      '.mcp-stdio-consent-key',
    ]) {
      expect(isPathSafe(`/tmp/test-userData/${name}`)).toBe(false);
    }
    // Traversal back to the root is still the root.
    expect(isPathSafe('/tmp/test-userData/sub/../restura-secret-handles.json')).toBe(false);
  });

  it('path inside documents returns true', () => {
    expect(isPathSafe('/tmp/test-documents/project/data.json')).toBe(true);
  });

  it('path inside home returns true', () => {
    expect(isPathSafe('/tmp/test-home/projects/file.ts')).toBe(true);
  });

  it('exact root path returns true', () => {
    expect(isPathSafe('/tmp/test-userData')).toBe(true);
  });

  it('path outside allowed dirs returns false', () => {
    expect(isPathSafe('/tmp/random-dir/file.json')).toBe(false);
  });

  it('blocked system path /etc/passwd returns false', () => {
    expect(isPathSafe('/etc/passwd')).toBe(false);
  });

  it('blocked path /usr/bin/sh returns false', () => {
    expect(isPathSafe('/usr/bin/sh')).toBe(false);
  });

  it('Windows-style blocked path returns false', () => {
    expect(isPathSafe('C:\\Windows\\system32')).toBe(false);
  });

  it('path traversal attempt resolving to /etc/passwd returns false', () => {
    expect(isPathSafe('/tmp/test-userData/../../../etc/passwd')).toBe(false);
  });

  it('path traversal within allowed dir returns true', () => {
    expect(isPathSafe('/tmp/test-userData/sub/../other/file.json')).toBe(true);
  });

  it('prefix collision path returns false', () => {
    expect(isPathSafe('/tmp/test-userData-evil/file.json')).toBe(false);
  });

  it('empty string returns false', () => {
    expect(isPathSafe('')).toBe(false);
  });
});

describe('isPathRealSafe', () => {
  it('rejects a symlinked child that resolves outside the allowed root', async () => {
    const root = '/tmp/test-documents';
    const outside = '/tmp/restura-outside';
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    await rm(path.join(root, 'escaped'), { force: true, recursive: true });
    await symlink(outside, path.join(root, 'escaped'));

    await expect(isPathRealSafe(path.join(root, 'escaped', 'collection'))).resolves.toBe(false);
  });

  it('rejects a symlink whose real target is inside a .git directory', async () => {
    const root = '/tmp/test-documents';
    const gitDir = path.join(root, 'repo-with-git', '.git');
    await mkdir(gitDir, { recursive: true });
    await rm(path.join(root, 'innocent'), { force: true, recursive: true });
    await symlink(gitDir, path.join(root, 'innocent'));

    expect(isPathSafe(path.join(root, 'innocent', 'config'))).toBe(true);
    await expect(isPathRealSafe(path.join(root, 'innocent', 'config'))).resolves.toBe(false);
  });

  it.each([
    ['a site-packages directory', ['lib', 'python3.12', 'site-packages'], 'evil.py'],
    ['a PowerShell profile folder under Documents', ['WindowsPowerShell'], 'Modules.psm1'],
  ])('rejects a symlink whose real target is %s', async (_label, targetSegments, file) => {
    const root = '/tmp/test-documents';
    const target = path.join(root, ...targetSegments);
    await mkdir(target, { recursive: true });
    const link = path.join(root, `innocent-${targetSegments.join('-')}`);
    await rm(link, { force: true, recursive: true });
    await symlink(target, link);

    expect(isPathSafe(path.join(link, file))).toBe(true);
    await expect(isPathRealSafe(path.join(link, file))).resolves.toBe(false);
  });

  it('rejects a symlinked file whose real target is a *.pth file', async () => {
    const root = '/tmp/test-documents';
    const real = path.join(root, 'pth-target', 'distutils-precedence.pth');
    await mkdir(path.dirname(real), { recursive: true });
    await writeFile(real, '');
    const link = path.join(root, 'harmless.txt');
    await rm(link, { force: true });
    await symlink(real, link);

    expect(isPathSafe(link)).toBe(true);
    await expect(isPathRealSafe(link)).resolves.toBe(false);
  });
});

describe('isPathSafe — tighter allowlist', () => {
  it('rejects ~/.ssh/id_rsa even though it sits under home', () => {
    const home = app.getPath('home');
    expect(isPathSafe(path.join(home, '.ssh', 'id_rsa'))).toBe(false);
  });

  it('rejects ~/.aws/credentials', () => {
    const home = app.getPath('home');
    expect(isPathSafe(path.join(home, '.aws', 'credentials'))).toBe(false);
  });

  it('rejects ~/.gnupg/private-keys-v1.d/abc.key', () => {
    const home = app.getPath('home');
    expect(isPathSafe(path.join(home, '.gnupg', 'private-keys-v1.d', 'abc.key'))).toBe(false);
  });

  it('rejects ~/.config/gh/hosts.yml', () => {
    const home = app.getPath('home');
    expect(isPathSafe(path.join(home, '.config', 'gh', 'hosts.yml'))).toBe(false);
  });

  it('allows files under userData', () => {
    const u = app.getPath('userData');
    expect(isPathSafe(path.join(u, 'collections', 'foo.json'))).toBe(true);
  });

  it('allows files under documents', () => {
    const d = app.getPath('documents');
    expect(isPathSafe(path.join(d, 'restura', 'foo.json'))).toBe(true);
  });

  it('rejects sibling-of-allowed-root prefix attacks', () => {
    const u = app.getPath('userData');
    expect(isPathSafe(`${u}-evil/foo.json`)).toBe(false);
  });

  it('rejects anything inside a repository git dir (filter drivers, hooks live there)', () => {
    const d = app.getPath('documents');
    const home = app.getPath('home');
    expect(isPathSafe(path.join(d, 'repo', '.git', 'config'))).toBe(false);
    expect(isPathSafe(path.join(d, 'repo', '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(isPathSafe(path.join(d, 'repo', '.git'))).toBe(false);
    expect(isPathSafe(path.join(home, 'work', '.GIT', 'config'))).toBe(false);
    expect(isPathSafe(path.join(d, 'repo', 'sub', '.git', 'info', 'attributes'))).toBe(false);
  });

  it('still allows look-alike names and working-tree files', () => {
    const d = app.getPath('documents');
    expect(isPathSafe(path.join(d, 'repo', '.github', 'workflows', 'ci.yml'))).toBe(true);
    expect(isPathSafe(path.join(d, 'repo', '.gitignore'))).toBe(true);
    expect(isPathSafe(path.join(d, 'repo', '.git-notes', 'a.json'))).toBe(true);
    expect(isPathSafe(path.join(d, 'repo', 'requests', 'a.yml'))).toBe(true);
  });

  it('allows ~/Documents/notes.json (non-blocked subdir under home)', () => {
    const home = app.getPath('home');
    // Documents is usually a separate allowed root; this path may exist under
    // home anyway. The point: not every subdir under $HOME is blocked.
    expect(isPathSafe(path.join(home, 'Downloads', 'foo.json'))).toBe(true);
  });
});

describe('isPathSafe — code-execution and credential denylist', () => {
  const home = '/tmp/test-home';
  const docs = '/tmp/test-documents';
  const denied: string[] = [
    // PowerShell profiles
    `${docs}/WindowsPowerShell/Microsoft.PowerShell_profile.ps1`,
    `${docs}/PowerShell/profile.ps1`,
    `${docs}/powershell/x.txt`,
    `${home}/Documents/WindowsPowerShell/profile.ps1`,
    `${home}/OneDrive/Documents/PowerShell/anything.txt`,
    `${home}/projects/CurrentUserAllHosts_profile.ps1`,
    `${home}/.config/powershell/profile.ps1`,
    // Python startup hooks
    `${home}/.venv/lib/python3.12/site-packages/evil.pth`,
    `${home}/.local/lib/python3.12/site-packages/sitecustomize.py`,
    `${home}/x/dist-packages/foo.py`,
    `${home}/projects/anywhere/evil.pth`,
    `${home}/projects/anywhere/EVIL.PTH`,
    // editors
    `${home}/.vimrc`,
    `${home}/.gvimrc`,
    `${home}/.vim/plugin/x.vim`,
    `${home}/.config/nvim/init.lua`,
    `${home}/.emacs`,
    `${home}/.emacs.d/init.el`,
    // PATH dirs
    `${home}/.local/bin/tool`,
    `${home}/bin/tool`,
    // shell rc
    `${home}/.bashrc`,
    `${home}/.zshrc`,
    `${home}/.profile`,
    `${home}/.bash_profile`,
    `${home}/.zprofile`,
    `${home}/.zshenv`,
    `${home}/.config/fish/config.fish`,
    // autostart
    `${home}/.config/autostart/x.desktop`,
    `${home}/Library/LaunchAgents/x.plist`,
    `${home}/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/x.bat`,
    // credentials
    `${home}/.npmrc`,
    `${home}/.pypirc`,
    `${home}/.netrc`,
    `${home}/.docker/config.json`,
    `${home}/.kube/config`,
    `${home}/.git-credentials`,
    `${home}/.gitconfig`,
    // case-insensitive volumes
    `${home}/.VIMRC`,
    `${home}/.Config/NVIM/init.lua`,
  ];

  it.each(denied)('refuses %s', (p) => {
    expect(isPathSafe(p)).toBe(false);
  });

  const allowed: string[] = [
    `${home}/projects/a.json`,
    `${home}/.vimrc-notes/a.txt`,
    `${home}/binaries/a.json`,
    `${home}/projects/profile.json`,
    `${home}/projects/pth.txt`,
    `${home}/projects/site-packages-notes/a.json`,
    `${docs}/PowerShellNotes/a.md`,
    `${docs}/restura/a.json`,
  ];

  it.each(allowed)('still allows %s', (p) => {
    expect(isPathSafe(p)).toBe(true);
  });
});
