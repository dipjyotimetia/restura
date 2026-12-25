import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Real git for every local step; only `fetch` and `push` are replaced, because
// local-path remotes are refused by design (ADR 0043). "The remote" is the
// refs/remotes/origin/* namespace, seeded with update-ref.
const net = vi.hoisted(() => ({
  calls: [] as string[][],
  push: null as null | ((args: string[]) => void),
  fetch: null as null | ((args: string[]) => void),
}));

vi.mock('../handlers/git-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../handlers/git-runtime')>();
  return {
    ...actual,
    runGit: async (cwd: string, args: string[]) => {
      if (args[0] === 'fetch' || args[0] === 'push') {
        net.calls.push(args);
        (args[0] === 'fetch' ? net.fetch : net.push)?.(args);
        return '';
      }
      return actual.runGit(cwd, args);
    },
  };
});

import { loadCollectionFromDir } from '@shared/opencollection/node/fs-reader';
import { saveCollectionToDir } from '@shared/opencollection/node/fs-writer';
import { saveOwsWorkflowArtifact } from '@shared/ows/node/workspace';
import type { OwsWorkflow } from '@shared/ows/workflow-profile';
import { gitPush, gitWorktreeFingerprint, setGitDirectoryAllowlist } from '../handlers/git-handler';
import { GitError } from '../handlers/git-runtime';
import { gitSync } from '../handlers/git-sync-handler';

let gitAvailable = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  gitAvailable = false;
}

function requestYaml(url: string, token?: string): string {
  return [
    'info:',
    '  type: "http"',
    '  name: "Get users"',
    'http:',
    '  method: "GET"',
    `  url: "${url}"`,
    ...(token ? ['  auth:', '    type: "bearer"', `    token: "${token}"`] : []),
    '',
  ].join('\n');
}

describe.skipIf(!gitAvailable)('git sync against real git (network stubbed)', () => {
  let root: string;
  let dir: string;
  const git = (args: string[], cwd = root) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (rel: string, content: string) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  };
  const subjects = () => git(['log', '--format=%s']).split('\n');

  /** Commit on top of origin/main without touching the local worktree. */
  function remoteCommit(files: Record<string, string>, message = 'remote change'): string {
    const tmp = mkdtempSync(path.join(tmpdir(), 'restura-sync-peer-'));
    try {
      git(['worktree', 'add', '-q', '--detach', tmp, 'refs/remotes/origin/main']);
      const prefix = path.relative(root, dir);
      for (const [rel, content] of Object.entries(files)) {
        const target = path.join(tmp, prefix, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
      git(['add', '-A'], tmp);
      git(['commit', '-q', '-m', message], tmp);
      const sha = git(['rev-parse', 'HEAD'], tmp);
      git(['update-ref', 'refs/remotes/origin/main', sha]);
      return sha;
    } finally {
      git(['worktree', 'remove', '--force', tmp]);
    }
  }

  function setup(subdir: string | null): void {
    root = mkdtempSync(path.join(tmpdir(), 'restura-sync-real-'));
    dir = subdir ? path.join(root, subdir) : root;
    mkdirSync(dir, { recursive: true });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 'test@restura.dev']);
    git(['config', 'user.name', 'Restura Test']);
    git(['config', 'commit.gpgsign', 'false']);
    write(
      'opencollection.yml',
      ['opencollection: "1.0.0"', 'info:', '  name: "Sync"', 'bundled: false', ''].join('\n')
    );
    write('users/get-users.yaml', requestYaml('https://base.example/users'));
    write('users/list.yaml', requestYaml('https://base.example/list').replace('Get users', 'List'));
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'baseline']);
    git(['remote', 'add', 'origin', 'https://git.example.com/acme/r.git']);
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    git(['config', 'branch.main.remote', 'origin']);
    git(['config', 'branch.main.merge', 'refs/heads/main']);
    setGitDirectoryAllowlist((candidate) => candidate === dir);
  }

  beforeEach(() => {
    net.calls = [];
    net.fetch = null;
    // A successful push moves the remote-tracking ref, as real git does.
    net.push = (args) => {
      const spec = args.find((a) => a.startsWith('refs/heads/'));
      const branch = spec?.split(':').at(-1)?.replace('refs/heads/', '') ?? args.at(-1);
      git(['update-ref', `refs/remotes/origin/${branch}`, 'HEAD']);
      if (args.includes('--set-upstream')) {
        git(['config', `branch.${branch}.remote`, 'origin']);
        git(['config', `branch.${branch}.merge`, `refs/heads/${branch}`]);
      }
    };
  });

  afterEach(() => {
    setGitDirectoryAllowlist(() => false);
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  describe('collection at the repo root', () => {
    beforeEach(() => setup(null));

    it('commits managed changes and pushes', async () => {
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      await expect(gitSync(dir, { message: 'note' })).resolves.toMatchObject({
        status: 'synced',
        committed: { changes: 1 },
        pulled: 'none',
        pushed: true,
      });
      expect(subjects()[0]).toBe('Sync from Restura: 1 change');
      expect(git(['rev-parse', 'refs/remotes/origin/main'])).toBe(git(['rev-parse', 'HEAD']));
      expect(git(['status', '--porcelain'])).toBe('');
    });

    it('fast-forwards when only behind', async () => {
      const incoming = remoteCommit({ 'users/new.yaml': requestYaml('https://x.example/new') });
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        pulled: 'fast-forward',
        pushed: false,
      });
      expect(git(['rev-parse', 'HEAD'])).toBe(incoming);
    });

    it('merges diverged history and pushes the merge', async () => {
      remoteCommit({ 'users/new.yaml': requestYaml('https://x.example/new') });
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        pulled: 'merged',
        pushed: true,
      });
      expect(git(['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ')).toHaveLength(3);
      expect(git(['rev-parse', 'refs/remotes/origin/main'])).toBe(git(['rev-parse', 'HEAD']));
    });

    it('pauses on conflicts, then Continue sync commits the merge and pushes', async () => {
      remoteCommit({ 'users/get-users.yaml': requestYaml('https://remote.example/users') });
      write('users/get-users.yaml', requestYaml('https://local.example/users'));
      const paused = await gitSync(dir);
      expect(paused.status).toBe('conflicts');
      write('users/get-users.yaml', requestYaml('https://resolved.example/users'));
      git(['add', 'users/get-users.yaml']);
      await expect(gitSync(dir, { mergeMessage: 'Merge resolved' })).resolves.toMatchObject({
        status: 'synced',
        pulled: 'merged',
        pushed: true,
      });
      expect(subjects()[0]).toBe('Merge resolved');
    });

    it('commits renames and deletions', async () => {
      renameSync(path.join(dir, 'users/get-users.yaml'), path.join(dir, 'users/all-users.yaml'));
      unlinkSync(path.join(dir, 'users/list.yaml'));
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        committed: { changes: 3 },
      });
      expect(git(['ls-files', 'users'])).toBe('users/all-users.yaml');
      expect(git(['status', '--porcelain'])).toBe('');
    });

    it('never commits a file it cannot read, and says why', async () => {
      write('users/list.yaml', requestYaml('https://edited.example/list'));
      write('users/get-users.yaml', `<<<<<<< HEAD\n${requestYaml('https://a.example')}=======\n`);
      const status = git(['status', '--porcelain']);
      await expect(gitSync(dir)).rejects.toMatchObject({
        code: 'invalid-collection-file',
        message: expect.stringContaining(
          'users/get-users.yaml is not valid YAML (line 1): it still has Git conflict markers'
        ),
      });
      expect(git(['status', '--porcelain'])).toBe(status);
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    it('syncs other changes past a broken file the remote already has', async () => {
      write('users/list.yaml', 'info: [');
      git(['commit', '-q', '-am', 'broken by a teammate']);
      git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        committed: { changes: 1 },
      });
      expect(git(['show', 'HEAD:users/list.yaml'])).toBe('info: [');
    });

    it('publishes a branch without upstream', async () => {
      git(['checkout', '-q', '-b', 'feature']);
      write('users/get-users.yaml', requestYaml('https://feature.example/users'));
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        branch: 'feature',
        pushed: true,
        publishedUpstream: true,
      });
      expect(net.calls.at(-1)).toEqual(['push', '--set-upstream', 'origin', 'refs/heads/feature']);
    });

    it.each(['fix/#123', 'renovate/foo@2', '+main'])('publishes the branch %s', async (branch) => {
      git(['checkout', '-q', '-b', branch]);
      write('users/get-users.yaml', requestYaml('https://feature.example/users'));
      await expect(gitSync(dir)).resolves.toMatchObject({ status: 'synced', branch, pushed: true });
      // The full name: "+main" alone would be a forced push of main.
      expect(net.calls.at(-1)).toEqual([
        'push',
        '--set-upstream',
        'origin',
        `refs/heads/${branch}`,
      ]);
      write('users/get-users.yaml', requestYaml('https://again.example/users'));
      await expect(gitSync(dir)).resolves.toMatchObject({ status: 'synced', pushed: true });
    });

    it('commits the workflows Restura keeps in the folder, and their deletion', async () => {
      const workflow: OwsWorkflow = {
        document: { dsl: '1.0.3', namespace: 'restura', name: 'billing', version: '1.0.0' },
        do: [{ seed: { set: { source: 'workspace' } } }],
      };
      const layout = { version: 1 as const, nodes: { '/do/0/seed': { x: 1, y: 2 } } };
      await saveOwsWorkflowArtifact(dir, 'billing', workflow, { version: 1, tasks: {} }, layout);
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        committed: { changes: 3 },
      });
      rmSync(path.join(dir, 'workflows'), { recursive: true });
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        committed: { changes: 3 },
      });
      expect(git(['ls-files', 'workflows'])).toBe('');
    });

    it('still refuses other files under workflows/, and a workflow it cannot read', async () => {
      write('workflows/billing/notes.json', '{}');
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'unmanaged-changes' });
      rmSync(path.join(dir, 'workflows'), { recursive: true });
      write('workflows/Not Portable/workflow.ows.json', '{}');
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'unmanaged-changes' });
      rmSync(path.join(dir, 'workflows'), { recursive: true });
      write('workflows/billing/workflow.ows.json', '{"token":"abc"}');
      await expect(gitSync(dir)).rejects.toMatchObject({
        code: 'invalid-collection-file',
        message: expect.stringContaining('workflows/billing/workflow.ows.json'),
      });
      expect(subjects()).toEqual(['baseline']);
    });

    it('publishes a freshly initialised repository that has no commit yet', async () => {
      git(['update-ref', '-d', 'refs/heads/main']);
      git(['update-ref', '-d', 'refs/remotes/origin/main']);
      git(['config', '--unset', 'branch.main.remote']);
      git(['config', '--unset', 'branch.main.merge']);
      git(['rm', '-r', '-q', '--cached', '.']);
      await expect(gitSync(dir)).resolves.toMatchObject({
        status: 'synced',
        pushed: true,
        publishedUpstream: true,
        committed: { changes: 3 },
      });
      expect(git(['rev-list', '--count', 'HEAD'])).toBe('1');
    });

    it.each(['with local commits', 'before the first commit'])(
      'explains a remote with its own history instead of half-syncing (%s)',
      async (state) => {
        const tree = git(['hash-object', '-w', '-t', 'tree', '/dev/null']);
        git(['update-ref', 'refs/remotes/origin/main', git(['commit-tree', tree, '-m', 'README'])]);
        if (state === 'before the first commit') git(['update-ref', '-d', 'refs/heads/main']);
        write('users/get-users.yaml', requestYaml('https://edited.example/users'));
        const before = git(['for-each-ref', '--format=%(refname) %(objectname)']);
        await expect(gitSync(dir)).rejects.toMatchObject({
          code: 'unrelated-histories',
          message: expect.stringContaining('origin/main'),
        });
        expect(git(['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(before);
        expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
      }
    );

    it('only blames newer remote history for a push the remote refused for that reason', async () => {
      const refuse = (reason: string) => () => {
        throw new GitError(`! [${reason}\nerror: failed to push some refs`, 'git-error');
      };
      net.push = refuse('rejected] main -> main (fetch first)');
      await expect(gitPush(dir)).rejects.toMatchObject({ code: 'push-rejected' });
      net.push = refuse('remote rejected] main -> main (protected branch hook declined)');
      await expect(gitPush(dir)).rejects.toMatchObject({
        code: 'git-error',
        message: expect.stringContaining('protected branch hook declined'),
      });
    });

    it('refuses a local upstream', async () => {
      git(['config', 'branch.main.remote', '.']);
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'local-upstream' });
    });

    it('refuses any invalid remote URL before committing', async () => {
      git(['remote', 'set-url', '--add', 'origin', root]);
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'invalid-remote-url' });
      expect(subjects()).toEqual(['baseline']);
    });

    // --- Important 1: only managed collection files are committed ---
    it.each([
      ['.env', 'API_TOKEN=plain\n', 'unmanaged-changes'],
      [
        'prod.env.yml',
        'variables:\n  - name: token\n    value: plain\n',
        'invalid-collection-file',
      ],
      [
        'broken.yml',
        'info:\n  name: broken\nhttp:\n  auth:\n    type: bearer\n    token: plain\n',
        'invalid-collection-file',
      ],
    ])('refuses to commit %s and lists it', async (file, content, code) => {
      write(file, content);
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error).toBeInstanceOf(GitError);
      expect(error.code).toBe(code);
      expect(error.message).toContain(file);
      expect(error.message).not.toContain('plain');
      expect(subjects()).toEqual(['baseline']);
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    it('blocks inline secrets in a managed request file', async () => {
      write('users/get-users.yaml', requestYaml('https://x.example', 'plain-secret-token'));
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'inline-secrets' });
      expect(subjects()).toEqual(['baseline']);
    });

    it('re-scans unpushed commits made outside Restura before pushing', async () => {
      write('users/get-users.yaml', requestYaml('https://x.example', 'plain-secret-token'));
      git(['commit', '-q', '-am', 'leak']);
      write('users/get-users.yaml', requestYaml('https://x.example'));
      git(['commit', '-q', '-am', 'remove leak']);
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('inline-secrets');
      expect(error.message).toMatch(/rewrite|reset --soft/i);
      expect(error.message).not.toMatch(/secret vault/);
      expect(error.message).not.toContain('plain-secret-token');
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    it('never writes a crafted ../ tree path outside the repo while scanning', async () => {
      const marker = `PWNED-${process.pid}-${Date.now()}.yml`;
      const escaped = path.join(tmpdir(), marker);
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
        cwd: root,
        input: requestYaml('https://x.example', 'plain-secret-token'),
        encoding: 'utf8',
      }).trim();
      const mktree = (entries: string) =>
        execFileSync('git', ['mktree'], { cwd: root, input: entries, encoding: 'utf8' }).trim();
      let tree = mktree(`100644 blob ${blob}\t${marker}\n`);
      tree = mktree(`040000 tree ${tree}\t..\n`);
      tree = mktree(`040000 tree ${tree}\t..\n`);
      tree = mktree(`040000 tree ${tree}\ta\n`);
      const rootTree = mktree(
        `${git(['ls-tree', 'HEAD'])}\n040000 tree ${tree}\ta\n`.replace(/\n\n/g, '\n')
      );
      const base = git(['rev-parse', 'HEAD']);
      const baseTree = git(['rev-parse', 'HEAD^{tree}']);
      const evil = git(['commit-tree', rootTree, '-p', base, '-m', 'evil']);
      const clean = git(['commit-tree', baseTree, '-p', evil, '-m', 'remove evil']);
      git(['update-ref', 'refs/heads/main', clean]);
      git(['reset', '-q', '--hard']);
      try {
        const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
        expect(existsSync(escaped)).toBe(false);
        expect(error.code).toBe('unsafe-path');
        expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
      } finally {
        rmSync(escaped, { force: true });
      }
    });

    it('refuses an unpushed collection file too large to scan', async () => {
      write(
        'users/big.yaml',
        `${requestYaml('https://x.example')}# ${'a'.repeat(3 * 1024 * 1024)}\n`
      );
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'big']);
      unlinkSync(path.join(dir, 'users/big.yaml'));
      git(['commit', '-q', '-am', 'drop big']);
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'blob-too-large' });
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    it('refuses a dangling symlink named like YAML instead of staging it as a deletion', async () => {
      symlinkSync('/nonexistent/target.yml', path.join(dir, 'users/evil.yml'));
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('unmanaged-changes');
      expect(error.message).toContain('users/evil.yml');
      expect(subjects()).toEqual(['baseline']);
    });

    it('syncs a collection saved by the real directory writer, manifest included', async () => {
      const oc = await loadCollectionFromDir(dir);
      // Hand the collection to the writer: it only overwrites files it owns.
      rmSync(path.join(dir, 'opencollection.yml'));
      rmSync(path.join(dir, 'users'), { recursive: true });
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'hand over to writer']);
      await saveCollectionToDir({ ...oc, info: { ...oc.info, name: 'Written' } }, dir);
      expect(existsSync(path.join(dir, '.restura-managed-files.json'))).toBe(true);
      await expect(gitSync(dir)).resolves.toMatchObject({ status: 'synced', pushed: true });
      expect(git(['ls-files', '.restura-managed-files.json'])).toBe('.restura-managed-files.json');
      expect(git(['status', '--porcelain'])).toBe('');
      // A deleted manifest is committable too.
      rmSync(path.join(dir, '.restura-managed-files.json'));
      await expect(gitSync(dir)).resolves.toMatchObject({ status: 'synced', pushed: true });
      expect(git(['ls-files', '.restura-managed-files.json'])).toBe('');
    });

    it('counts a request file named opencollection.yaml next to the .yml root (history)', async () => {
      write(
        'opencollection.yaml',
        requestYaml('https://x.example', 'plain-secret-token').replace(
          'Get users',
          'OpenCollection'
        )
      );
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'legacy slug']);
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'inline-secrets' });
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    const rootWithInlineItem = [
      'opencollection: "1.0.0"',
      'info:',
      '  name: "Sync"',
      'bundled: false',
      'items:',
      '  - info:',
      '      type: "http"',
      '      name: "Inline"',
      '    http:',
      '      method: "GET"',
      '      url: "https://x.example/inline"',
      '      auth:',
      '        type: "bearer"',
      '        token: "plain-secret-token"',
      '',
    ].join('\n');

    it('counts secrets in the root document inline items (working tree)', async () => {
      write('opencollection.yml', rootWithInlineItem);
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'inline-secrets' });
      expect(subjects()).toEqual(['baseline']);
    });

    it('counts secrets in the root document inline items (history)', async () => {
      write('opencollection.yml', rootWithInlineItem);
      git(['commit', '-q', '-am', 'inline item']);
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'inline-secrets' });
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    // A root name that differs only in case is the root on a case-insensitive
    // disk (macOS, Windows) and a stray file on Linux: never guess, fail closed.
    it('refuses a case-variant root file in the working tree', async () => {
      write('OpenCollection.yml', rootWithInlineItem);
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error).toBeInstanceOf(GitError);
      expect(error.code).toBe('invalid-collection-file');
      expect(error.message).toMatch(/OpenCollection\.yml/);
      expect(error.message).toMatch(/lower-case/i);
      expect(subjects()).toEqual(['baseline']);
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    it('refuses a case-variant root file in an unpushed commit (history)', async () => {
      write('OpenCollection.YAML', rootWithInlineItem);
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'case variant root']);
      git(['rm', '-q', 'OpenCollection.YAML']);
      git(['commit', '-q', '-m', 'drop it']);
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error).toBeInstanceOf(GitError);
      expect(error.code).toBe('invalid-collection-file');
      expect(error.message).toMatch(/OpenCollection\.YAML/);
      expect(error.message).toMatch(/rewrite|reset --soft/i);
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    it('explains history rewriting for an unreadable file in an unpushed commit', async () => {
      write('users/get-users.yaml', 'info: [unclosed\n');
      git(['commit', '-q', '-am', 'broken']);
      write('users/get-users.yaml', requestYaml('https://fixed.example/users'));
      git(['commit', '-q', '-am', 'fixed']);
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('invalid-collection-file');
      expect(error.message).toMatch(/rewrite|reset --soft/i);
    });

    it('refuses outright when there are too many unpushed commits to scan', async () => {
      let head = git(['rev-parse', 'HEAD']);
      const tree = git(['rev-parse', 'HEAD^{tree}']);
      for (let i = 0; i < 201; i++) {
        head = git(['commit-tree', tree, '-p', head, '-m', `c${i}`]);
      }
      git(['update-ref', 'refs/heads/main', head]);
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'too-many-commits' });
      expect(net.calls.some((c) => c[0] === 'push')).toBe(false);
    });

    it('refuses a manifest that is not the shape the writer produces', async () => {
      write('.restura-managed-files.json', '{"version":1,"files":["a.yml"],"token":"x"}\n');
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('unmanaged-changes');
      expect(error.message).toContain('.restura-managed-files.json');
    });

    it('unstages and reports a failed commit', async () => {
      git(['config', 'user.name', '']); // git refuses an empty committer name
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      await expect(gitSync(dir)).rejects.toMatchObject({ code: 'commit-failed' });
      expect(git(['diff', '--cached', '--name-only'])).toBe('');
      expect(subjects()).toEqual(['baseline']);
    });

    // --- Important 3: only real rejections are push-rejected ---
    it('reports a non-fast-forward push as push-rejected after re-fetching', async () => {
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      net.push = () => {
        remoteCommit({ 'users/new.yaml': requestYaml('https://x.example/new') });
        throw new GitError(' ! [rejected]        main -> main (fetch first)', 'git-error');
      };
      await expect(gitSync(dir)).resolves.toMatchObject({ status: 'push-rejected', behind: 1 });
    });

    it.each([
      [
        "remote: Permission to acme/r.git denied.\nfatal: unable to access 'https://git.example.com/acme/r.git/': The requested URL returned error: 500",
      ],
      [' ! [rejected]        main -> main (fetch first)'],
    ])('reports other push failures as remote-error: %s', async (stderr) => {
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      net.push = () => {
        throw new GitError(stderr, 'git-error');
      };
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('remote-error');
    });

    it('scrubs credentials, including passwords containing @, and bare tokens', async () => {
      net.fetch = () => {
        throw new GitError(
          "fatal: Authentication failed for 'https://bob:p@ss@word@git.example.com/r.git/' using ghp_abcdefghijklmnopqrstuvwxyz0123456789",
          'git-error'
        );
      };
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('auth-failed');
      expect(error.message).toContain('https://***@git.example.com/r.git/');
      expect(error.message).not.toMatch(/ss@word|p@ss|ghp_abc/);
    });
  });

  // --- Important 2: collection in a subdirectory of a dirty repo ---
  describe('collection in a subdirectory', () => {
    beforeEach(() => setup('api'));

    it('refuses a case-variant root in an unpushed commit, but not one outside the collection', async () => {
      writeFileSync(path.join(root, 'OpenCollection.yml'), 'outside: true\n');
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'outside file']);
      await expect(gitSync(dir)).resolves.toMatchObject({ status: 'synced', pushed: true });
      write('Opencollection.yml', 'info: {}\n');
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'case variant root']);
      git(['rm', '-q', 'api/Opencollection.yml']);
      git(['commit', '-q', '-m', 'drop it']);
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('invalid-collection-file');
      expect(error.message).toContain('api/Opencollection.yml');
    });

    it('commits and pushes, leaving outside files alone, when no merge is needed', async () => {
      writeFileSync(path.join(root, 'notes.txt'), 'scratch\n');
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      await expect(gitSync(dir)).resolves.toMatchObject({ status: 'synced', pushed: true });
      expect(git(['status', '--porcelain'])).toBe('?? notes.txt');
    });

    it('the worktree fingerprint follows the folder files, not HEAD or outside files', async () => {
      const start = await gitWorktreeFingerprint(dir);
      writeFileSync(path.join(root, 'notes.txt'), 'scratch\n');
      expect(await gitWorktreeFingerprint(dir)).toBe(start);
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      const edited = await gitWorktreeFingerprint(dir);
      expect(edited).not.toBe(start);
      // Commit only: HEAD moves, the files do not.
      git(['add', '-A', '--', 'api']);
      git(['commit', '-q', '-m', 'commit only']);
      expect(await gitWorktreeFingerprint(dir)).toBe(edited);
      write('users/new.yaml', requestYaml('https://x.example/new'));
      expect(await gitWorktreeFingerprint(dir)).not.toBe(edited);
    });

    it('past the file-count cap the fingerprint is unknown', async () => {
      expect(await gitWorktreeFingerprint(dir, { maxFiles: 1 })).toBeNull();
      expect(await gitWorktreeFingerprint(dir)).toEqual(expect.any(String));
    });

    it('a file above the size cap is hashed by size and mtime, not read', async () => {
      const big = path.join(dir, 'users/big.bin');
      const when = new Date('2026-01-01T00:00:00Z');
      write('users/big.bin', 'AAAAAAAA');
      utimesSync(big, when, when);
      const first = await gitWorktreeFingerprint(dir, { maxHashBytes: 4 });
      write('users/big.bin', 'BBBBBBBB');
      utimesSync(big, when, when);
      expect(await gitWorktreeFingerprint(dir, { maxHashBytes: 4 })).toBe(first);
      utimesSync(big, when, new Date('2026-01-02T00:00:00Z'));
      expect(await gitWorktreeFingerprint(dir, { maxHashBytes: 4 })).not.toBe(first);
    });

    it.skipIf(process.platform === 'win32')(
      'a FIFO in the folder is skipped, never opened',
      async () => {
        execFileSync('mkfifo', [path.join(dir, 'users/pipe')]);
        await expect(gitWorktreeFingerprint(dir)).resolves.toEqual(expect.any(String));
      },
      5000
    );

    it('cancels a merge that conflicts outside the collection; the local commit stays', async () => {
      writeFileSync(path.join(root, 'app.txt'), 'base\n');
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'app']);
      git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      remoteCommit({ '../app.txt': 'remote\n' });
      writeFileSync(path.join(root, 'app.txt'), 'local\n');
      git(['commit', '-q', '-am', 'local app']);
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      await expect(gitSync(dir)).rejects.toMatchObject({
        code: 'outside-conflicts',
        message: expect.stringContaining('app.txt'),
      });
      expect(existsSync(path.join(root, '.git', 'MERGE_HEAD'))).toBe(false);
      expect(subjects()[0]).toBe('Sync from Restura: 1 change');
      expect(git(['status', '--porcelain'])).toBe('');
    });

    it('refuses before committing when a merge is needed and outside files are dirty', async () => {
      remoteCommit({ 'users/new.yaml': requestYaml('https://x.example/new') });
      writeFileSync(path.join(root, 'notes.txt'), 'scratch\n');
      write('users/get-users.yaml', requestYaml('https://edited.example/users'));
      const error = (await gitSync(dir).catch((e: unknown) => e)) as GitError;
      expect(error.code).toBe('outside-changes');
      expect(error.message).toContain('notes.txt');
      expect(subjects()).toEqual(['baseline']);
    });
  });
});
