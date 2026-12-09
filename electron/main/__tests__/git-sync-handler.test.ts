import type { GitMergeState } from '@shared/git-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = string | Error | ((args: string[]) => string);

const runtime = vi.hoisted(() => ({
  replies: [] as Array<[string, Reply]>,
  calls: [] as string[],
}));
const merge = vi.hoisted(() => ({
  gitMergeState: vi.fn(),
  gitStartMerge: vi.fn(),
  gitCompleteMerge: vi.fn(),
}));
const loader = vi.hoisted(() => ({ loadCollectionDirectory: vi.fn() }));

vi.mock('../handlers/git-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../handlers/git-runtime')>();
  return {
    ...actual,
    ensureDirectoryAllowed: (dir: string) => dir,
    runGit: vi.fn(async (_cwd: string, args: string[]) => {
      const key = args.join(' ');
      runtime.calls.push(key);
      // Longest matching prefix wins; on a tie the most recent stub wins.
      const match = runtime.replies
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => key.startsWith(entry[0]))
        .sort((a, b) => b.entry[0].length - a.entry[0].length || b.index - a.index)[0]?.entry;
      if (!match) throw new Error(`unexpected git call: ${key}`);
      const reply = match[1];
      if (reply instanceof Error) throw reply;
      return typeof reply === 'function' ? reply(args) : reply;
    }),
  };
});
vi.mock('../handlers/git-merge-handler', () => merge);
vi.mock('@shared/opencollection/node/fs-reader', () => loader);

import { GitError } from '../handlers/git-runtime';
import {
  buildSyncCommitMessage,
  gitSetRemote,
  gitSync,
  scrubGitOutput,
} from '../handlers/git-sync-handler';

const DIR = '/workspace/collection';
const SHA = 'a'.repeat(40);
const INCOMING = 'b'.repeat(40);

const idle: GitMergeState = { phase: 'idle', branch: 'main', dirty: false };

function stub(prefix: string, reply: Reply): void {
  runtime.replies.push([prefix, reply]);
}

/** A clean repo on `main` tracking `origin/main`, in sync with it. */
function cleanTrackedRepo(counts = '0\t0'): void {
  stub('branch --show-current', 'main\n');
  stub('remote', 'origin\n');
  stub('status --porcelain=v2 -z -- .', '');
  stub('rev-parse --abbrev-ref --symbolic-full-name @{u}', 'origin/main\n');
  stub('remote get-url', 'https://github.com/acme/collection.git\n');
  stub('fetch --prune origin', '');
  stub('rev-list --left-right --count HEAD...origin/main', `${counts}\n`);
}

function emptyCollection(secret?: string) {
  return {
    collection: {
      opencollection: '1.0.0',
      info: { name: 'Sync' },
      ...(secret ? { request: { auth: { type: 'bearer', token: secret } } } : {}),
      items: [],
    },
    managedFiles: ['opencollection.yml'],
  };
}

beforeEach(() => {
  runtime.replies = [];
  runtime.calls = [];
  merge.gitMergeState.mockReset().mockResolvedValue(idle);
  merge.gitStartMerge.mockReset();
  merge.gitCompleteMerge.mockReset().mockResolvedValue({ sha: SHA, abbreviatedSha: 'aaaaaaa' });
  loader.loadCollectionDirectory.mockReset().mockResolvedValue(emptyCollection());
});

describe('buildSyncCommitMessage', () => {
  it('counts changes and appends the optional user note', () => {
    expect(buildSyncCommitMessage(1)).toMatchInlineSnapshot(`"Sync from Restura: 1 change"`);
    expect(buildSyncCommitMessage(3, '  tweak headers ')).toMatchInlineSnapshot(`
      "Sync from Restura: 3 changes

      tweak headers"
    `);
  });
});

describe('scrubGitOutput', () => {
  it('removes credentials embedded in URLs', () => {
    expect(
      scrubGitOutput(
        "fatal: Authentication failed for 'https://alice:ghp_secret@github.com/acme/repo.git/'"
      )
    ).toMatchInlineSnapshot(
      `"fatal: Authentication failed for 'https://***@github.com/acme/repo.git/'"`
    );
  });
});

describe('gitSync state machine', () => {
  it('reports up to date without committing or pushing', async () => {
    cleanTrackedRepo();
    await expect(gitSync(DIR)).resolves.toMatchInlineSnapshot(`
      {
        "branch": "main",
        "committed": null,
        "publishedUpstream": false,
        "pulled": "none",
        "pushed": false,
        "remote": "origin",
        "status": "synced",
      }
    `);
    expect(runtime.calls.some((c) => c.startsWith('push'))).toBe(false);
    expect(runtime.calls.some((c) => c.startsWith('commit'))).toBe(false);
  });

  it('commits dirty collection files, then pushes', async () => {
    cleanTrackedRepo('1\t0');
    stub('status --porcelain=v2 -z -- .', '1 .M N... 100644 100644 100644 1 2 a.yml\0? b.yml\0');
    stub('add -A -- .', '');
    stub('commit -m', '');
    stub('rev-parse HEAD', `${SHA}\n`);
    stub('push origin refs/heads/main:refs/heads/main', '');

    const result = await gitSync(DIR, { message: 'note' });
    expect(result).toMatchObject({
      status: 'synced',
      committed: { sha: SHA, abbreviatedSha: 'aaaaaaa', changes: 2 },
      pushed: true,
    });
    expect(runtime.calls).toContain('commit -m Sync from Restura: 2 changes\n\nnote -- .');
  });

  it('blocks the commit when the collection has inline secrets', async () => {
    cleanTrackedRepo();
    stub('status --porcelain=v2 -z -- .', '? a.yml\0');
    loader.loadCollectionDirectory.mockResolvedValue(emptyCollection('plain-token-value'));

    const error = await gitSync(DIR).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).code).toBe('inline-secrets');
    expect((error as GitError).message).toMatch(/1 inline secret/);
    expect((error as GitError).message).not.toContain('plain-token-value');
    expect(runtime.calls.some((c) => c.startsWith('add') || c.startsWith('commit'))).toBe(false);
  });

  it('returns no-remote before touching the tree', async () => {
    stub('branch --show-current', 'main\n');
    stub('remote', '');
    await expect(gitSync(DIR)).resolves.toEqual({ status: 'no-remote', branch: 'main' });
    expect(runtime.calls).toEqual(['branch --show-current', 'remote']);
  });

  it('refuses a detached HEAD', async () => {
    stub('branch --show-current', '\n');
    await expect(gitSync(DIR)).rejects.toMatchObject({ code: 'detached-head' });
  });

  it('refuses while another git operation is active', async () => {
    merge.gitMergeState.mockResolvedValue({
      phase: 'blocked',
      branch: 'main',
      operation: 'rebase',
    });
    await expect(gitSync(DIR)).rejects.toMatchObject({ code: 'operation-in-progress' });
  });

  it('fast-forwards when only behind', async () => {
    cleanTrackedRepo('0\t2');
    stub('merge --ff-only origin/main', '');
    await expect(gitSync(DIR)).resolves.toMatchObject({
      status: 'synced',
      pulled: 'fast-forward',
      pushed: false,
    });
  });

  it('starts a structured merge when diverged and returns conflicts', async () => {
    cleanTrackedRepo('1\t1');
    stub('rev-parse --verify origin/main^{commit}', `${INCOMING}\n`);
    const conflicted = {
      phase: 'conflicted',
      branch: 'main',
      mergeHead: INCOMING,
      suggestedMessage: 'Merge origin/main',
      conflicts: [],
    } as unknown as GitMergeState;
    merge.gitStartMerge.mockResolvedValue({ kind: 'conflicted', state: conflicted });

    const result = await gitSync(DIR);
    expect(merge.gitStartMerge).toHaveBeenCalledWith(DIR, 'origin/main', INCOMING);
    expect(result).toMatchObject({ status: 'conflicts', branch: 'main', remote: 'origin' });
    expect(runtime.calls.some((c) => c.startsWith('push'))).toBe(false);
  });

  it('completes a clean merge and pushes', async () => {
    cleanTrackedRepo('1\t1');
    stub('rev-parse --verify origin/main^{commit}', `${INCOMING}\n`);
    merge.gitStartMerge.mockResolvedValue({
      kind: 'ready-to-commit',
      state: {
        phase: 'ready-to-commit',
        branch: 'main',
        mergeHead: INCOMING,
        suggestedMessage: 'Merge origin/main',
      },
    });
    let counted = 0;
    stub('rev-list --left-right --count HEAD...origin/main', () =>
      counted++ === 0 ? '1\t1\n' : '2\t0\n'
    );
    stub('push origin refs/heads/main:refs/heads/main', '');

    await expect(gitSync(DIR)).resolves.toMatchObject({
      status: 'synced',
      pulled: 'merged',
      pushed: true,
    });
    expect(merge.gitCompleteMerge).toHaveBeenCalledWith(DIR, 'Merge origin/main');
  });

  it('continues a resolved merge (Continue sync) before pushing', async () => {
    merge.gitMergeState.mockResolvedValue({
      phase: 'ready-to-commit',
      branch: 'main',
      mergeHead: INCOMING,
      suggestedMessage: 'Merge origin/main',
    });
    cleanTrackedRepo('1\t0');
    stub('push origin refs/heads/main:refs/heads/main', '');
    await expect(gitSync(DIR, { mergeMessage: 'Merge with fixes' })).resolves.toMatchObject({
      status: 'synced',
      pulled: 'merged',
      pushed: true,
    });
    expect(merge.gitCompleteMerge).toHaveBeenCalledWith(DIR, 'Merge with fixes');
  });

  it('returns conflicts immediately while a merge is still conflicted', async () => {
    merge.gitMergeState.mockResolvedValue({
      phase: 'conflicted',
      branch: 'main',
      mergeHead: INCOMING,
      suggestedMessage: 'Merge origin/main',
      conflicts: [],
    } as unknown as GitMergeState);
    await expect(gitSync(DIR)).resolves.toMatchObject({ status: 'conflicts', remote: null });
    expect(runtime.calls).toEqual([]);
  });

  it('publishes a branch without upstream with push --set-upstream', async () => {
    stub('branch --show-current', 'feature\n');
    stub('remote', 'origin\n');
    stub('status --porcelain=v2 -z -- .', '');
    stub(
      'rev-parse --abbrev-ref --symbolic-full-name @{u}',
      new GitError('fatal: no upstream configured', 'git-error')
    );
    stub('remote get-url', 'git@github.com:acme/collection.git\n');
    stub('fetch --prune origin', '');
    stub('rev-parse --verify --quiet refs/remotes/origin/feature', new GitError('', 'git-error'));
    stub('push --set-upstream origin feature', '');

    await expect(gitSync(DIR)).resolves.toMatchObject({
      status: 'synced',
      branch: 'feature',
      pushed: true,
      publishedUpstream: true,
    });
  });

  it('re-fetches and reports a rejected push', async () => {
    cleanTrackedRepo('1\t0');
    stub(
      'push origin',
      new GitError(' ! [rejected]        main -> main (fetch first)', 'git-error')
    );
    let counted = 0;
    stub('rev-list --left-right --count HEAD...origin/main', () =>
      counted++ < 2 ? '1\t0\n' : '1\t3\n'
    );
    await expect(gitSync(DIR)).resolves.toMatchObject({ status: 'push-rejected', behind: 3 });
    expect(runtime.calls.filter((c) => c === 'fetch --prune origin')).toHaveLength(2);
  });

  it('surfaces auth failures with credentials scrubbed', async () => {
    cleanTrackedRepo();
    stub(
      'fetch --prune origin',
      new GitError(
        "remote: Invalid username or password.\nfatal: Authentication failed for 'https://bob:tok123@example.com/r.git/'",
        'git-error'
      )
    );
    const error = (await gitSync(DIR).catch((e: unknown) => e)) as GitError;
    expect(error.code).toBe('auth-failed');
    expect(error.message).not.toContain('tok123');
    expect(error.message).toContain('https://***@example.com/r.git/');
  });

  it('refuses a remote URL with a local or exotic transport', async () => {
    cleanTrackedRepo();
    stub('remote get-url', '/tmp/bare-remote\n');
    await expect(gitSync(DIR)).rejects.toMatchObject({ code: 'invalid-remote-url' });
    expect(runtime.calls.some((c) => c.startsWith('fetch'))).toBe(false);
  });
});

describe('gitSetRemote', () => {
  it.each([
    'file:///tmp/repo.git',
    'ext::sh -c touch% /tmp/pwned',
    '--upload-pack=touch /tmp/pwned',
    '-oProxyCommand=evil',
    'https://user:pass@github.com/acme/r.git',
  ])('rejects %s', async (url) => {
    stub('remote', '');
    await expect(gitSetRemote(DIR, url)).rejects.toMatchObject({ code: 'invalid-remote-url' });
    expect(runtime.calls).toEqual([]);
  });

  it('adds origin when missing and replaces it when present', async () => {
    stub('remote', '');
    stub('remote add -- origin https://github.com/acme/r.git', '');
    await expect(gitSetRemote(DIR, 'https://github.com/acme/r.git')).resolves.toEqual({
      remote: 'origin',
    });
    runtime.replies = [];
    stub('remote', 'origin\n');
    stub('remote set-url -- origin git@github.com:acme/r.git', '');
    await expect(gitSetRemote(DIR, 'git@github.com:acme/r.git')).resolves.toEqual({
      remote: 'origin',
    });
  });
});
