import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitAddFiles, gitDiscardFiles, gitUnstageFiles } from '../handlers/git-handler';
import {
  gitAbortMerge,
  gitCompleteMerge,
  gitGetMergeConflict,
  gitMergeState,
  gitResolveMergeConflict,
  gitStartMerge,
} from '../handlers/git-merge-handler';
import { mergeManagedFiles, mergeWorkflowLayout } from '../handlers/git-merge-own-files';
import { setGitDirectoryAllowlist } from '../handlers/git-runtime';

const MANIFEST = '.restura-managed-files.json';
const LAYOUT = 'workflows/billing/layout.restura.json';
const USERS = 'users/get-users.yaml';

const requestYaml = (url: string, name = 'Get users') =>
  `info:\n  type: "http"\n  name: "${name}"\nhttp:\n  method: "GET"\n  url: "${url}"\n`;
const manifest = (...files: string[]) => `${JSON.stringify({ version: 1, files }, null, 2)}\n`;

let gitAvailable = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  gitAvailable = false;
}

describe.skipIf(!gitAvailable)('a merge never loses the other side without a word', () => {
  let dir: string;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (files: Record<string, string | null>) => {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(dir, file);
      mkdirSync(path.dirname(target), { recursive: true });
      if (content === null) rmSync(target);
      else writeFileSync(target, content);
    }
  };
  const commit = (files: Record<string, string | null>) => {
    write(files);
    git('add', '-A');
    git('commit', '-q', '-m', 'change');
  };
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');

  /** Commit `incoming` on a branch and `local` on main, then merge the branch. */
  const merge = async (
    local: Record<string, string | null>,
    incoming: Record<string, string | null>
  ) => {
    git('checkout', '-q', '-b', 'incoming');
    commit(incoming);
    git('checkout', '-q', 'main');
    commit(local);
    return gitStartMerge(dir, 'incoming', git('rev-parse', 'incoming'));
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'restura-merge-safety-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@restura.dev');
    git('config', 'user.name', 'Restura Test');
    git('config', 'commit.gpgsign', 'false');
    commit({
      'opencollection.yml': 'opencollection: "1.0.0"\ninfo:\n  name: "Shop"\nbundled: false\n',
      [USERS]: requestYaml('https://base.example'),
      'users/old.yaml': requestYaml('https://old.example', 'Old'),
      [MANIFEST]: manifest('opencollection.yml', USERS, 'users/old.yaml'),
      [LAYOUT]: JSON.stringify({ version: 1, nodes: { a: { x: 0, y: 0 }, b: { x: 0, y: 0 } } }),
    });
    setGitDirectoryAllowlist((candidate) => candidate === dir);
  });

  afterEach(() => {
    setGitDirectoryAllowlist(() => false);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const bothChangeUsers = () =>
    merge(
      { [USERS]: requestYaml('https://local.example') },
      { [USERS]: requestYaml('https://incoming.example') }
    );

  it('refuses to unstage or discard during a merge, and allows both after it', async () => {
    await bothChangeUsers();
    for (const action of [gitUnstageFiles, gitDiscardFiles]) {
      await expect(action(dir, [USERS])).rejects.toMatchObject({ code: 'merge-in-progress' });
    }
    expect(git('ls-files', '-u')).not.toBe('');
    await gitAbortMerge(dir);
    write({ [USERS]: requestYaml('https://later.example') });
    await expect(gitDiscardFiles(dir, [USERS])).resolves.toBe(true);
    expect(read(USERS)).toContain('https://local.example');
  });

  it('does not stage a file with conflict markers, and does once it is fixed by hand', async () => {
    await bothChangeUsers();
    await expect(gitAddFiles(dir, [USERS])).rejects.toMatchObject({
      code: 'invalid-collection-file',
      message: expect.stringContaining(USERS),
    });
    write({ [USERS]: requestYaml('https://fixed.example') });
    await gitAddFiles(dir, [USERS]);
    await expect(gitMergeState(dir)).resolves.toMatchObject({ phase: 'ready-to-commit' });
  });

  it('does not commit a merge while a conflict taken out of the index is still in the file', async () => {
    await bothChangeUsers();
    git('reset', '-q', '--', USERS);
    await expect(gitCompleteMerge(dir, 'Merge')).rejects.toMatchObject({
      code: 'invalid-collection-file',
      message: expect.stringContaining('conflict markers'),
    });
    expect(git('rev-parse', '--verify', 'MERGE_HEAD')).toBe(git('rev-parse', 'incoming'));
    await expect(gitAbortMerge(dir)).resolves.toEqual({ aborted: true });
  });

  it('a request one side deleted and the other changed can be deleted', async () => {
    await merge({ [USERS]: null }, { [USERS]: requestYaml('https://incoming.example') });
    const state = await gitMergeState(dir);
    if (state.phase !== 'conflicted') throw new Error('expected a conflict');
    const detail = await gitGetMergeConflict(dir, state.conflicts[0]?.id ?? '');
    expect([detail.local.present, detail.incoming.present]).toEqual([false, true]);
    await expect(
      gitResolveMergeConflict(dir, { conflictId: detail.id, kind: 'choice', choice: 'delete' })
    ).resolves.toMatchObject({ phase: 'ready-to-commit' });
    expect(git('ls-files', USERS)).toBe('');
  });

  it('merges the list of managed files itself, so two added requests are no conflict', async () => {
    const outcome = await merge(
      {
        'users/a.yaml': requestYaml('https://a.example', 'A'),
        [MANIFEST]: manifest('opencollection.yml', 'users/a.yaml', USERS, 'users/old.yaml'),
      },
      {
        'users/b.yaml': requestYaml('https://b.example', 'B'),
        'users/old.yaml': null,
        [MANIFEST]: manifest('opencollection.yml', 'users/b.yaml', USERS),
      }
    );
    expect(outcome.kind).toBe('ready-to-commit');
    expect(JSON.parse(read(MANIFEST)).files.sort()).toEqual(
      ['opencollection.yml', 'users/a.yaml', 'users/b.yaml', USERS].sort()
    );
    await gitCompleteMerge(dir, 'Merge');
    expect(git('status', '--porcelain')).toBe('');
  });

  it('settles the list next to a real conflict, and leaves other JSON to the person', async () => {
    const outcome = await merge(
      { [USERS]: requestYaml('https://l.example'), [MANIFEST]: manifest('l'), 'x.json': '{"a":1}' },
      { [USERS]: requestYaml('https://i.example'), [MANIFEST]: manifest('i'), 'x.json': '{"a":2}' }
    );
    if (outcome.kind !== 'conflicted') throw new Error('expected a conflict');
    expect(outcome.state.conflicts.map((c) => c.path)).toEqual([USERS, 'x.json']);
  });

  it('merges step positions of a workflow, keeping this side where both moved a step', async () => {
    const at = (a: number, b: number) =>
      JSON.stringify({ version: 1, nodes: { a: { x: a, y: 0 }, b: { x: b, y: 0 } } });
    const outcome = await merge({ [LAYOUT]: at(5, 0) }, { [LAYOUT]: at(7, 9) });
    expect(outcome.kind).toBe('ready-to-commit');
    expect(JSON.parse(read(LAYOUT)).nodes).toEqual({ a: { x: 5, y: 0 }, b: { x: 9, y: 0 } });
  });

  it('a request added to a folder the other person renamed goes into the renamed folder', async () => {
    const old = read('users/old.yaml');
    const users = read(USERS);
    const outcome = await merge(
      { 'users/new.yaml': requestYaml('https://new.example', 'New') },
      {
        'people/get-users.yaml': users,
        'people/old.yaml': old,
        [USERS]: null,
        'users/old.yaml': null,
      }
    );
    expect(outcome.kind).toBe('ready-to-commit');
    expect(git('ls-files', 'users', 'people').split('\n')).toEqual([
      'people/get-users.yaml',
      'people/new.yaml',
      'people/old.yaml',
    ]);
  });

  it('suggests a commit message without the note Git adds about conflicts', async () => {
    const outcome = await bothChangeUsers();
    if (outcome.kind !== 'conflicted') throw new Error('expected a conflict');
    expect(outcome.state.suggestedMessage).toBe("Merge branch 'incoming'");
  });
});

describe('mergeManagedFiles', () => {
  const list = (...files: string[]) => ({ version: 1, files });
  const never = () => false;

  it('keeps additions of both sides and drops what one side deleted', () => {
    expect(
      mergeManagedFiles(list('a', 'b', 'c'), list('a', 'b', 'x'), list('a', 'c', 'y'), never)
    ).toEqual(list('a', 'x', 'y'));
  });

  it('keeps a deleted file that is still there', () => {
    const merged = mergeManagedFiles(list('a', 'b'), list('a'), list('a', 'b'), (f) => f === 'b');
    expect(merged).toEqual(list('a', 'b'));
  });

  it('uses the side that has a readable list, and none when neither has', () => {
    expect(mergeManagedFiles(list('a'), undefined, list('a', 'b'), never)).toEqual(list('a', 'b'));
    expect(mergeManagedFiles(undefined, list('a'), { version: 2 }, never)).toEqual(list('a'));
    expect(mergeManagedFiles(undefined, [], { version: 1 }, never)).toBeUndefined();
  });
});

it('a workflow layout deleted on one side is left to the person', () => {
  expect(mergeWorkflowLayout({}, undefined, { nodes: {} })).toBeUndefined();
  expect(mergeWorkflowLayout(undefined, { v: 1 }, { v: 1, n: 2 })).toEqual({ v: 1, n: 2 });
});
