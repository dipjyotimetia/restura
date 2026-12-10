import { beforeEach, describe, expect, it, vi } from 'vitest';

// The sync state machine runs against real git in git-sync.realgit.test.ts
// (network stubbed). This file covers the pure helpers and set-remote input
// handling with a recorded runGit.
const runtime = vi.hoisted(() => ({ remotes: '', calls: [] as string[] }));

vi.mock('../handlers/git-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../handlers/git-runtime')>();
  return {
    ...actual,
    ensureDirectoryAllowed: (dir: string) => dir,
    runGit: vi.fn(async (_cwd: string, args: string[]) => {
      runtime.calls.push(args.join(' '));
      return args.length === 1 && args[0] === 'remote' ? runtime.remotes : '';
    }),
  };
});

import { buildSyncCommitMessage, gitSetRemote, scrubGitOutput } from '../handlers/git-sync-handler';

const DIR = '/workspace/collection';

beforeEach(() => {
  runtime.remotes = '';
  runtime.calls = [];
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
  it('removes URL credentials up to the last @ before the host', () => {
    expect(
      scrubGitOutput(
        "fatal: Authentication failed for 'https://alice:p@ss@word@github.com/acme/repo.git/'"
      )
    ).toMatchInlineSnapshot(
      `"fatal: Authentication failed for 'https://***@github.com/acme/repo.git/'"`
    );
  });

  it('removes bare tokens', () => {
    expect(
      scrubGitOutput(
        'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 glpat-AbC_dEf-123 x-access-token:sekret github_pat_11ABC_def'
      )
    ).toMatchInlineSnapshot(`"token *** *** x-access-token:*** ***"`);
  });
});

describe('gitSetRemote', () => {
  it.each([
    'file:///tmp/repo.git',
    'ext::sh -c touch% /tmp/pwned',
    '--upload-pack=touch /tmp/pwned',
    '-oProxyCommand=evil',
    'https://user:pass@github.com/acme/r.git',
  ])('rejects %s without running git', async (url) => {
    await expect(gitSetRemote(DIR, url)).rejects.toMatchObject({ code: 'invalid-remote-url' });
    expect(runtime.calls).toEqual([]);
  });

  it('adds origin when missing and replaces it when present', async () => {
    await expect(gitSetRemote(DIR, 'https://github.com/acme/r.git')).resolves.toEqual({
      remote: 'origin',
    });
    runtime.remotes = 'origin\n';
    await expect(gitSetRemote(DIR, 'git@github.com:acme/r.git')).resolves.toEqual({
      remote: 'origin',
    });
    expect(runtime.calls).toEqual([
      'remote',
      'remote add -- origin https://github.com/acme/r.git',
      'remote',
      'remote set-url -- origin git@github.com:acme/r.git',
    ]);
  });
});
