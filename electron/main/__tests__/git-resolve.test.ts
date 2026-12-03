import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GIT_HARDENING_ARGS, repoScopedCredentialPrograms, runGit } from '../handlers/git-runtime';
import { resolveGitExecutable } from '../security/git-resolve';

const probeFor = (files: string[]) => async (file: string) => files.includes(file);

describe('resolveGitExecutable', () => {
  it('finds git on an absolute PATH entry (posix)', async () => {
    const r = await resolveGitExecutable({
      env: { PATH: '/opt/x:/usr/bin' },
      platform: 'linux',
      probe: probeFor(['/usr/bin/git']),
    });
    expect(r).toBe('/usr/bin/git');
  });

  it('ignores relative and empty PATH entries (never the cwd)', async () => {
    const seen: string[] = [];
    const r = await resolveGitExecutable({
      env: { PATH: '.::bin:/usr/bin' },
      platform: 'linux',
      probe: async (f) => {
        seen.push(f);
        return f === './git' || f === 'bin/git' || f === 'git';
      },
    });
    expect(r).toBeNull();
    expect(seen).toEqual(['/usr/bin/git']);
  });

  it('windows: prefers .exe over .com and ignores a relative entry', async () => {
    const r = await resolveGitExecutable({
      env: { Path: '.;C:\\Git\\cmd', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
      platform: 'win32',
      probe: probeFor(['C:\\Git\\cmd\\git.exe', 'C:\\Git\\cmd\\git.com']),
    });
    expect(r).toBe('C:\\Git\\cmd\\git.exe');
  });

  it('windows: never accepts .cmd or .bat shims', async () => {
    const r = await resolveGitExecutable({
      env: { PATH: 'C:\\Git\\cmd' },
      platform: 'win32',
      probe: probeFor(['C:\\Git\\cmd\\git.cmd', 'C:\\Git\\cmd\\git.bat']),
    });
    expect(r).toBeNull();
  });

  it('returns null when git is absent', async () => {
    expect(
      await resolveGitExecutable({
        env: { PATH: '/usr/bin' },
        platform: 'linux',
        probe: probeFor([]),
      })
    ).toBeNull();
  });
});

describe('repo-configured credential programs', () => {
  it('parses only local/worktree scopes from --show-scope output', () => {
    const out = [
      'system\tcredential.helper manager',
      'global\tcredential.helper osxkeychain',
      'local\tcredential.https://example.com.helper !evil',
      'worktree\tcore.askpass /tmp/pwn',
      '',
    ].join('\n');
    expect(repoScopedCredentialPrograms(out)).toEqual([
      'credential.https://example.com.helper',
      'core.askpass',
    ]);
  });

  it('does not reset the user credential helper with -c', () => {
    expect(GIT_HARDENING_ARGS).not.toContain('credential.helper=');
    expect(GIT_HARDENING_ARGS).not.toContain('core.askPass=');
  });

  const hasGit = spawnSync('git', ['--version']).status === 0;
  describe.skipIf(!hasGit)('runGit network commands (real git)', () => {
    function repo(configure: (dir: string) => void): string {
      const dir = mkdtempSync(path.join(tmpdir(), 'restura-git-cred-'));
      spawnSync('git', ['init', '-q', dir]);
      configure(dir);
      return dir;
    }
    const setLocal = (dir: string, key: string, value: string) =>
      spawnSync('git', ['-C', dir, 'config', '--local', key, value]);

    it.each([
      ['credential.helper', '!touch pwned'],
      ['credential.https://example.com.helper', '!touch pwned'],
      ['core.askpass', '/tmp/pwn'],
    ])('refuses fetch when the repo sets %s', async (key, value) => {
      const dir = repo((d) => setLocal(d, key, value));
      await expect(runGit(dir, ['fetch', 'origin'])).rejects.toMatchObject({
        code: 'repo-credential-program',
      });
    });

    it('refuses a helper pulled in through a repo-local [include]', async () => {
      const dir = repo((d) => {
        const inc = path.join(d, '.git', 'extra.cfg');
        writeFileSync(inc, '[credential]\n\thelper = !touch pwned\n');
        setLocal(d, 'include.path', inc);
      });
      await expect(runGit(dir, ['fetch', 'origin'])).rejects.toMatchObject({
        code: 'repo-credential-program',
      });
    });

    it('lets a clean repo reach the real fetch (which then fails for lack of a remote)', async () => {
      const dir = repo(() => {});
      const err = await runGit(dir, ['fetch', 'origin']).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: expect.not.stringMatching('repo-credential-program') });
    });
  });
});
