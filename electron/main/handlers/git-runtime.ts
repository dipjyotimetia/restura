import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gitRefNameProblem } from '@shared/git-ref-name';
import { getGitExecutable } from '../security/git-resolve';

const execFileAsync = promisify(execFile);

export const MAX_GIT_OUTPUT_BYTES = 2 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 15_000;
const REMOTE_COMMAND_TIMEOUT_MS = 60_000;

let isDirectoryAllowed: (dirPath: string) => boolean = () => false;

export function setGitDirectoryAllowlist(check: (dirPath: string) => boolean): void {
  isDirectoryAllowed = check;
}

export function ensureDirectoryAllowed(rawPath: string): string {
  const absolute = path.resolve(rawPath);
  if (!isDirectoryAllowed(absolute)) {
    throw new GitError(
      `Directory not allowed: ${absolute} is not registered as a file-backed collection`,
      'forbidden'
    );
  }
  return absolute;
}

export class GitError extends Error {
  public readonly code: string;

  constructor(message: string, code: string = 'error') {
    super(message);
    this.code = code;
    this.name = 'GitError';
  }
}

export function sanitiseRefName(name: string): string {
  const problem = gitRefNameProblem(name);
  if (problem) throw new GitError(problem, 'invalid-input');
  return name;
}

const SCP_STYLE_GIT_URL = /^git@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+(?:\.git)?$/;

export function sanitiseRemoteUrl(value: string): string {
  const remoteUrl = value.trim();
  if (SCP_STYLE_GIT_URL.test(remoteUrl)) return remoteUrl;
  try {
    const url = new URL(remoteUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'ssh:') {
      throw new GitError('Remote URL must use HTTPS or SSH.', 'invalid-remote-url');
    }
    if (!url.hostname || url.password || (url.username && url.protocol === 'https:')) {
      throw new GitError('Remote URL must not contain credentials.', 'invalid-remote-url');
    }
    return remoteUrl;
  } catch (error) {
    if (error instanceof GitError) throw error;
    throw new GitError('Remote URL must be a valid HTTPS or SSH Git URL.', 'invalid-remote-url');
  }
}

export function sanitiseCloneDirectoryName(name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(name) || name === '.' || name === '..') {
    throw new GitError('Choose a simple folder name for the cloned workspace.', 'invalid-input');
  }
  return name;
}

const dirLocks = new Map<string, Promise<unknown>>();

/** The nearest folder holding `.git` (a directory, or a file in a worktree), else `dir`. */
function repositoryRootOf(dir: string): string {
  for (let current = dir; ; current = path.dirname(current)) {
    if (existsSync(path.join(current, '.git'))) return current;
    if (current === path.dirname(current)) return dir;
  }
}

/** One git operation at a time per repository: collections in one repository share its index. */
export function withGitLock<T>(directory: string, fn: () => Promise<T>): Promise<T> {
  const dir = repositoryRootOf(directory);
  const prev = dirLocks.get(dir) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  dirLocks.set(dir, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (dirLocks.get(dir) === next) dirLocks.delete(dir);
    });
  return next;
}

/** The network command running per repository, so the user can stop one that hangs. */
const networkRuns = new Map<string, AbortController>();

/** Stop the network command running for this folder's repository. False when there is none. */
export function cancelGitNetwork(directoryPath: string): boolean {
  const run = networkRuns.get(repositoryRootOf(ensureDirectoryAllowed(directoryPath)));
  run?.abort();
  return run !== undefined;
}

/**
 * Settles once every git operation queued so far has finished (each map entry
 * is the tail of its directory's queue). Quit waits on it so a running git
 * command is not cut off and cannot leave a stale .git/index.lock.
 */
export function whenGitOperationsSettled(): Promise<void> {
  return Promise.allSettled([...dirLocks.values()]).then(() => undefined);
}

// Repo-local config (.git/config) is not trusted: it can be planted by anything
// that writes into the working tree's git dir. Neutralise the config keys that
// name programs git would execute on our behalf; command-line `-c` wins over
// every config file. Filter/merge/textconv drivers have arbitrary names and
// cannot be blanket-disabled here — writes under `.git/` are refused by the fs
// guard (`isPathSafe` in storage/file-operations.ts) for that reason; they remain
// a residual risk when the user opens a folder whose .git/ came from elsewhere.
// Credential programs (`credential.helper`, `credential.<url>.helper`,
// `core.askPass`) are NOT reset here: an empty `-c credential.helper=` would also
// drop the user's own system/global helper (osxkeychain, Git Credential
// Manager). Instead `assertNoRepoCredentialPrograms` refuses network commands
// when any of those keys comes from repo-local config.
const GIT_NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';
export const GIT_HARDENING_ARGS: readonly string[] = [
  '-c',
  'core.fsmonitor=',
  '-c',
  'core.sshCommand=',
  '-c',
  `core.hooksPath=${GIT_NULL_DEVICE}`,
  '-c',
  'diff.external=',
  '-c',
  'safe.bareRepository=explicit',
  // Not hardening: a request one person adds to a folder the other renamed belongs
  // in the renamed folder. Git's default is to report that as a conflict.
  '-c',
  'merge.directoryRenames=true',
];

/** Commands that may contact a remote and so run credential programs. */
const NETWORK_COMMANDS = new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote']);

const CREDENTIAL_PROGRAM_KEY_REGEX = '^(credential\\..*helper|core\\.askpass)$';

/**
 * Parse `git config --show-scope --get-regexp` output and return the keys that
 * come from repo-controlled scopes (`local`, `worktree`). Pure, for tests.
 */
export function repoScopedCredentialPrograms(showScopeOutput: string): string[] {
  const keys: string[] = [];
  for (const line of showScopeOutput.split('\n')) {
    const match = /^(\S+)\t(\S+)/.exec(line);
    if (!match) continue;
    const [, scope, key] = match;
    if ((scope === 'local' || scope === 'worktree') && key) keys.push(key);
  }
  return keys;
}

function exitCodeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

async function assertNoRepoCredentialPrograms(
  gitPath: string,
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<void> {
  const run = (scopeArgs: string[]) =>
    execFileAsync(
      gitPath,
      [...GIT_HARDENING_ARGS, 'config', ...scopeArgs, '--get-regexp', CREDENTIAL_PROGRAM_KEY_REGEX],
      { cwd, env, timeout: COMMAND_TIMEOUT_MS, maxBuffer: MAX_GIT_OUTPUT_BYTES }
    ).then((r) => r.stdout);
  let repoKeys: string[];
  try {
    repoKeys = repoScopedCredentialPrograms(await run(['--show-scope']));
  } catch (error) {
    const code = exitCodeOf(error);
    if (code === 1) return; // no matching key in any scope
    if (code !== 129) throw error;
    // git < 2.26 has no --show-scope: fall back to the repo-local file only.
    try {
      const out = await run(['--local']);
      repoKeys = out
        .split('\n')
        .map((l) => l.split(/\s/, 1)[0] ?? '')
        .filter(Boolean);
    } catch (fallbackError) {
      if (exitCodeOf(fallbackError) === 1) return;
      throw fallbackError;
    }
  }
  if (repoKeys.length > 0) {
    throw new GitError(
      `Refusing to contact the remote: this repository's own git config sets ${repoKeys.join(', ')}, which would run a program chosen by the repository. Remove it from .git/config (or configure it globally) and try again.`,
      'repo-credential-program'
    );
  }
}

export async function runGit(cwd: string, args: string[]): Promise<string> {
  const gitPath = await getGitExecutable();
  if (!gitPath) {
    throw new GitError(
      'git is not installed or not on PATH. Install git to use git-native collections.',
      'git-missing'
    );
  }
  try {
    const safeEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith('GIT_') && key.toUpperCase() !== 'SSH_ASKPASS'
      )
    );
    const env = {
      ...safeEnv,
      // LC_ALL and LANGUAGE outrank LANG: a user's own values would translate the
      // messages the auth, push-rejected and not-a-repo checks match on.
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      LANGUAGE: '',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      GIT_ALLOW_PROTOCOL: 'https:ssh',
      GIT_LITERAL_PATHSPECS: '1',
      // Never block on a tty credential prompt (app launched from a shell): fail
      // fast so the IPC call returns an auth error instead of hanging to timeout.
      // GUI credential helpers (Git Credential Manager sign-in) stay allowed.
      GIT_TERMINAL_PROMPT: '0',
    };
    const run = (signal?: AbortSignal) =>
      execFileAsync(gitPath, [...GIT_HARDENING_ARGS, ...args], {
        cwd,
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        timeout: signal ? REMOTE_COMMAND_TIMEOUT_MS : COMMAND_TIMEOUT_MS,
        env,
        ...(signal ? { signal } : {}),
      }).then(({ stdout }) => stdout);
    if (!NETWORK_COMMANDS.has(args[0] ?? '')) return await run();
    await assertNoRepoCredentialPrograms(gitPath, cwd, env);
    const key = repositoryRootOf(cwd);
    const controller = new AbortController();
    networkRuns.set(key, controller);
    try {
      return await run(controller.signal);
    } finally {
      if (networkRuns.get(key) === controller) networkRuns.delete(key);
    }
  } catch (error) {
    throw normaliseGitError(error, cwd, args[0] ?? '');
  }
}

/** The collection folder relative to its repository root: `''`, or with a trailing `/`. */
export async function repositoryPrefix(dir: string): Promise<string> {
  // Only the line ending is stripped: a folder name may end in a space.
  return (await runGit(dir, ['rev-parse', '--show-prefix'])).replace(/\r?\n$/, '');
}

/** At most 20 paths, for an error message. */
export function listPaths(paths: string[]): string {
  const max = 20;
  const shown = paths.slice(0, max).join(', ');
  return paths.length > max ? `${shown} and ${paths.length - max} more` : shown;
}

/** Git's own words for a push the remote refused because it has newer commits. */
export const PUSH_REJECTED_RE = /\((?:non-fast-forward|fetch first)\)|\bnon-fast-forward\b/i;

export function resolveWithin(dir: string, filePath: string): string {
  const absolute = path.resolve(dir, filePath);
  if (!absolute.startsWith(`${dir}${path.sep}`) && absolute !== dir) {
    throw new GitError(`File path escapes the collection directory: ${filePath}`, 'invalid-input');
  }
  return absolute;
}

interface CommandFailure {
  code?: string | number | null;
  killed?: boolean;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
}

export function normaliseGitError(error: unknown, cwd: string, command: string): GitError {
  if (error instanceof GitError) return error;
  if (!error || typeof error !== 'object') return new GitError(String(error), 'git-error');
  const { code, killed, signal, stdout, stderr } = error as CommandFailure;
  if (code === 'ENOENT') {
    if (!existsSync(cwd)) {
      return new GitError(
        'Collection directory no longer exists. Re-open it to continue.',
        'directory-missing'
      );
    }
    return new GitError(
      'git is not installed or not on PATH. Install git to use git-native collections.',
      'git-missing'
    );
  }
  if (code === 'ABORT_ERR') {
    return new GitError(`Cancelled while waiting for the remote (${command}).`, 'cancelled');
  }
  if (killed && signal) {
    return NETWORK_COMMANDS.has(command)
      ? new GitError(
          `The remote did not finish answering within ${REMOTE_COMMAND_TIMEOUT_MS / 1000} seconds (${command}). Check your connection, then try again.`,
          'timeout'
        )
      : new GitError(
          `Git took longer than ${COMMAND_TIMEOUT_MS / 1000} seconds (${command}) and was stopped.`,
          'timeout'
        );
  }
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return new GitError(`Git's answer is too large to read (${command}).`, 'git-error');
  }
  // Never Node's own "Command failed: /usr/bin/git -c …", which names no reason.
  const message =
    stderr?.trim() || stdout?.trim().slice(0, 2000) || `git ${command} failed (${code ?? signal}).`;
  if (/not a git repository/i.test(message)) return new GitError(message, 'not-a-repo');
  return new GitError(message, 'git-error');
}
