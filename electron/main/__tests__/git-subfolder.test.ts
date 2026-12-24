import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  gitAddFiles,
  gitCommit,
  gitDiff,
  gitDiscardFiles,
  gitPullFastForward,
  gitStatus,
  gitUnstageFiles,
  setGitDirectoryAllowlist,
} from '../handlers/git-handler';
import {
  gitAbortMerge,
  gitCompleteMerge,
  gitMergeState,
  gitStartMerge,
} from '../handlers/git-merge-handler';
import { withGitLock } from '../handlers/git-runtime';

let gitAvailable = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  gitAvailable = false;
}

const requestYaml = (url: string) =>
  [
    'info:',
    '  type: "http"',
    '  name: "Get users"',
    'http:',
    '  method: "GET"',
    `  url: "${url}"`,
    '',
  ].join('\n');

/** A collection kept in a subfolder of a larger repository (`services/api`). */
describe.skipIf(!gitAvailable)('git dialog for a collection in a repository subfolder', () => {
  let root: string;
  let dir: string;
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const write = (rel: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content);
  };
  const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
  const commitAll = (message: string) => {
    git(['add', '-A']);
    git(['commit', '-q', '-m', message]);
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'restura-git-sub-'));
    dir = path.join(root, 'services', 'api');
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 'test@restura.dev']);
    git(['config', 'user.name', 'Restura Test']);
    git(['config', 'commit.gpgsign', 'false']);
    write(
      'services/api/opencollection.yml',
      ['opencollection: "1.0.0"', 'info:', '  name: "Sub"', 'bundled: false', ''].join('\n')
    );
    write('services/api/get.yaml', requestYaml('https://base.example/users'));
    write('app.txt', 'base\n');
    commitAll('baseline');
    setGitDirectoryAllowlist((candidate) => candidate === dir);
  });

  afterEach(() => {
    setGitDirectoryAllowlist(() => false);
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it('lists paths that stage, diff, unstage and discard accept as they are', async () => {
    write('services/api/get.yaml', requestYaml('https://edited.example/users'));
    write('services/api/new/post.yaml', requestYaml('https://new.example/users'));
    const status = await gitStatus(dir);
    expect(status.files.map((f) => f.path).sort()).toEqual(['get.yaml', 'new/post.yaml']);

    expect(await gitDiff(dir, 'get.yaml')).toContain('edited.example');
    const paths = status.files.map((f) => f.path);
    await gitAddFiles(dir, paths);
    expect((await gitStatus(dir)).files.map((f) => f.staged).sort()).toEqual(['A', 'M']);
    await gitUnstageFiles(dir, paths);
    expect((await gitStatus(dir)).files.map((f) => f.staged).sort()).toEqual(['.', '?']);
    await gitDiscardFiles(dir, paths);
    expect(await gitStatus(dir)).toMatchObject({ files: [], clean: true });
    expect(read('services/api/get.yaml')).toContain('base.example');
    expect(existsSync(path.join(dir, 'new', 'post.yaml'))).toBe(false);
  });

  it('counts changes outside the collection instead of listing files it cannot act on', async () => {
    write('app.txt', 'changed\n');
    write('other/untracked.txt', 'x\n');
    expect(await gitStatus(dir)).toMatchObject({ files: [], clean: false, outsideChanges: 2 });
    await expect(gitPullFastForward(dir)).rejects.toMatchObject({ code: 'dirty-worktree' });
  });

  it('never commits files staged outside the collection', async () => {
    write('app.txt', 'staged elsewhere\n');
    git(['add', 'app.txt']);
    write('services/api/get.yaml', requestYaml('https://edited.example/users'));
    await gitAddFiles(dir, ['get.yaml']);
    await expect(gitCommit(dir, 'edit')).rejects.toMatchObject({
      code: 'outside-changes',
      message: expect.stringContaining('app.txt'),
    });
    expect(git(['log', '--format=%s'])).toBe('baseline');
    git(['reset', '-q', '--', 'app.txt']);
    await gitCommit(dir, 'edit');
    expect(git(['show', '--name-only', '--format=', 'HEAD'])).toBe('services/api/get.yaml');
  });

  it('cancels a merge that conflicts outside the collection and says where', async () => {
    git(['checkout', '-q', '-b', 'incoming']);
    write('app.txt', 'incoming\n');
    write('services/api/new.yaml', requestYaml('https://incoming.example/new'));
    commitAll('incoming');
    const sha = git(['rev-parse', 'HEAD']);
    git(['checkout', '-q', 'main']);
    write('app.txt', 'local\n');
    commitAll('local');
    await expect(gitStartMerge(dir, 'incoming', sha)).rejects.toMatchObject({
      code: 'outside-conflicts',
      message: expect.stringContaining('app.txt'),
    });
    expect(await gitMergeState(dir)).toEqual({ phase: 'idle', branch: 'main', dirty: false });
    expect(read('app.txt')).toBe('local\n');
  });

  it('does not call an outside merge with unresolved outside files ready to commit', async () => {
    git(['checkout', '-q', '-b', 'incoming']);
    write('app.txt', 'incoming\n');
    commitAll('incoming');
    git(['checkout', '-q', 'main']);
    write('app.txt', 'local\n');
    commitAll('local');
    expect(() => git(['merge', 'incoming'])).toThrow();
    expect(await gitMergeState(dir)).toMatchObject({ phase: 'blocked', operation: 'merge' });
    await expect(gitCompleteMerge(dir, 'done')).rejects.toMatchObject({ code: 'merge-not-ready' });
    await expect(gitAbortMerge(dir)).rejects.toMatchObject({ code: 'no-merge' });
    write('app.txt', 'resolved\n');
    git(['add', 'app.txt']);
    expect(await gitMergeState(dir)).toMatchObject({ phase: 'ready-to-commit' });
  });

  it('serialises two collections that share one repository', async () => {
    const sibling = path.join(root, 'services', 'billing');
    mkdirSync(sibling);
    const order: string[] = [];
    await Promise.all([
      withGitLock(dir, async () => {
        order.push('a:start');
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push('a:end');
      }),
      withGitLock(sibling, async () => {
        order.push('b:start');
      }),
    ]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start']);
  });

  it('merges a branch even when the user config only allows fast-forwards', async () => {
    git(['checkout', '-q', '-b', 'incoming']);
    write('services/api/new.yaml', requestYaml('https://incoming.example/new'));
    commitAll('incoming');
    const sha = git(['rev-parse', 'HEAD']);
    git(['checkout', '-q', 'main']);
    write('services/api/get.yaml', requestYaml('https://local.example/users'));
    commitAll('local');
    git(['config', 'merge.ff', 'only']);
    await expect(gitStartMerge(dir, 'incoming', sha)).resolves.toMatchObject({
      kind: 'ready-to-commit',
    });
  });

  it('does not commit a file that Restura cannot read', async () => {
    const broken = '<<<<<<< HEAD\n  url: a\n=======\n';
    write('services/api/users.yaml', requestYaml('https://a.example'));
    write('services/api/orders.yaml', requestYaml('https://b.example'));
    commitAll('collection');
    write('services/api/orders.yaml', requestYaml('https://c.example'));
    write('services/api/users.yaml', broken);
    const head = git(['rev-parse', 'HEAD']);
    const refused = {
      code: 'invalid-collection-file',
      message: expect.stringMatching(/^Nothing was committed\. users\.yaml is not valid YAML/),
    };
    await expect(gitCommit(dir, 'all', { all: true })).rejects.toMatchObject(refused);
    await expect(gitCommit(dir, 'one', { paths: ['users.yaml'] })).rejects.toMatchObject(refused);
    // Not even staged: that would mark a conflict as resolved.
    expect(git(['diff', '--cached', '--name-only'])).toBe('');
    await gitAddFiles(dir, ['users.yaml']);
    await expect(gitCommit(dir, 'staged')).rejects.toMatchObject(refused);
    expect(git(['rev-parse', 'HEAD'])).toBe(head);

    // Other files can still be committed.
    await gitUnstageFiles(dir, ['users.yaml']);
    await gitCommit(dir, 'orders', { paths: ['orders.yaml'] });
    write('services/api/opencollection.yml', 'info: 5\n');
    write('services/api/orders.yaml', 'a: [');
    await expect(gitCommit(dir, 'all', { all: true })).rejects.toThrow('opencollection.yml');
    write('services/api/opencollection.yml', 'opencollection: "1.0.0"\ninfo: { name: X }\n');
    await expect(gitCommit(dir, 'all', { all: true })).rejects.toThrow('Fix these files first');
    expect(read('services/api/users.yaml')).toBe(broken);
  });
});

describe.skipIf(!gitAvailable)('discarding a staged rename', () => {
  it('lists both halves so neither side is lost', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'restura-git-rename-'));
    const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    try {
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.email', 'test@restura.dev']);
      git(['config', 'user.name', 'Restura Test']);
      git(['config', 'commit.gpgsign', 'false']);
      writeFileSync(path.join(dir, 'old.yaml'), requestYaml('https://base.example/users'));
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'baseline']);
      git(['mv', 'old.yaml', 'new.yaml']);
      setGitDirectoryAllowlist((candidate) => candidate === dir);

      const status = await gitStatus(dir);
      expect(status.files).toEqual([
        { path: 'new.yaml', staged: 'A', unstaged: '.' },
        { path: 'old.yaml', staged: 'D', unstaged: '.' },
      ]);
      await gitDiscardFiles(
        dir,
        status.files.map((f) => f.path)
      );
      expect((await gitStatus(dir)).clean).toBe(true);
      expect(existsSync(path.join(dir, 'old.yaml'))).toBe(true);
    } finally {
      setGitDirectoryAllowlist(() => false);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
