/**
 * Absolute-path resolution of the `git` executable (ADR 0043).
 *
 * `execFile('git')` with a bare name lets Windows (libuv) search the child's
 * cwd before PATH, so a cloned collection repo shipping `git.exe`/`git.com`
 * would be run by main. We resolve once, on absolute PATH entries only, and
 * spawn the absolute path. Reuses `resolveStdioCommand` (cwd never searched,
 * relative/UNC/automount PATH entries skipped) and restricts PATHEXT to
 * `.EXE;.COM` so `.cmd`/`.bat` shims (cmd.exe) are never accepted.
 */

import { type ExecutableProbe, resolveStdioCommand } from './mcp-stdio-resolve';

export interface ResolveGitOptions {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  probe?: ExecutableProbe;
}

function pathValue(env: Record<string, string | undefined>, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return env.PATH ?? '';
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  return (key === undefined ? undefined : env[key]) ?? '';
}

/** Resolve git to an absolute path, or `null` when it is not on an absolute PATH entry. */
export async function resolveGitExecutable(opts: ResolveGitOptions = {}): Promise<string | null> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const result = await resolveStdioCommand(
    'git',
    { PATH: pathValue(env, platform), PATHEXT: '.EXE;.COM' },
    platform,
    opts.probe
  );
  if (!result.ok || result.command.viaCmd) return null;
  return result.command.path;
}

let cached: string | null = null;

/** Cached for the process lifetime once found; a miss is retried (user may install git). */
export async function getGitExecutable(): Promise<string | null> {
  if (cached) return cached;
  cached = await resolveGitExecutable();
  return cached;
}
