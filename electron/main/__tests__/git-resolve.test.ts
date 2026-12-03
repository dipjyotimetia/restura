import { describe, expect, it } from 'vitest';
import { GIT_HARDENING_ARGS } from '../handlers/git-runtime';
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

describe('GIT_HARDENING_ARGS credential overrides', () => {
  it('resets credential.helper and core.askPass', () => {
    const args = [...GIT_HARDENING_ARGS];
    expect(args).toContain('credential.helper=');
    expect(args).toContain('core.askPass=');
    expect(args[args.indexOf('credential.helper=') - 1]).toBe('-c');
    expect(args[args.indexOf('core.askPass=') - 1]).toBe('-c');
  });
});
