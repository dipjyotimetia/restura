import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setGitDirectoryAllowlist } from '../handlers/git-handler';
import { gitSetRemote, gitSync } from '../handlers/git-sync-handler';

let gitAvailable = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  gitAvailable = false;
}

// Local-path / file:// remotes are refused by design (sanitiseRemoteUrl and
// GIT_ALLOW_PROTOCOL=https:ssh), so a bare temp remote cannot be pushed to
// through runGit. The fetch/merge/push transitions are covered by the mocked
// state-machine tests; this suite proves the local steps against real git.
describe.skipIf(!gitAvailable)('git sync (temp repo)', () => {
  let directory: string;
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'restura-git-sync-'));
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@restura.dev']);
    git(['config', 'user.name', 'Restura Test']);
    git(['config', 'commit.gpgsign', 'false']);
    writeFileSync(
      path.join(directory, 'opencollection.yml'),
      ['opencollection: "1.0.0"', 'info:', '  name: "Sync Test"', 'bundled: false', ''].join('\n')
    );
    git(['add', '-A']);
    git(['commit', '-m', 'baseline']);
    setGitDirectoryAllowlist((candidate) => candidate === directory);
  });

  afterEach(() => {
    setGitDirectoryAllowlist(() => false);
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });

  it('returns no-remote and leaves local changes uncommitted', async () => {
    writeFileSync(path.join(directory, 'get.yml'), 'info:\n  name: "Get"\n');
    await expect(gitSync(directory)).resolves.toEqual({ status: 'no-remote', branch: 'main' });
    expect(git(['log', '--format=%s'])).toBe('baseline');
  });

  it('adds a validated remote and refuses option-injection or local URLs', async () => {
    await expect(gitSetRemote(directory, 'https://git.example.com/acme/r.git')).resolves.toEqual({
      remote: 'origin',
    });
    expect(git(['remote', 'get-url', 'origin'])).toBe('https://git.example.com/acme/r.git');
    await expect(gitSetRemote(directory, 'git@git.example.com:acme/other.git')).resolves.toEqual({
      remote: 'origin',
    });
    expect(git(['remote', 'get-url', 'origin'])).toBe('git@git.example.com:acme/other.git');
    await expect(gitSetRemote(directory, '--upload-pack=x')).rejects.toMatchObject({
      code: 'invalid-remote-url',
    });
    await expect(gitSetRemote(directory, directory)).rejects.toMatchObject({
      code: 'invalid-remote-url',
    });
    expect(git(['remote', 'get-url', 'origin'])).toBe('git@git.example.com:acme/other.git');
  });

  it('refuses to sync a detached HEAD', async () => {
    git(['checkout', '--detach']);
    await expect(gitSync(directory)).rejects.toMatchObject({ code: 'detached-head' });
  });

  it('refuses a local-path remote before any fetch', async () => {
    git(['remote', 'add', 'origin', directory]);
    await expect(gitSync(directory)).rejects.toMatchObject({ code: 'invalid-remote-url' });
    expect(git(['log', '--format=%s'])).toBe('baseline');
  });
});
