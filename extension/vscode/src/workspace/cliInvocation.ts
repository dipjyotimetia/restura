import { posix, win32 } from 'node:path';

/** A program plus the arguments that come before the CLI's own arguments. */
export interface CliInvocation {
  command: string;
  args: string[];
}

/** The platform facts resolution depends on, injected so tests can model Windows. */
export interface CliResolveEnv {
  platform: NodeJS.Platform;
  /** The PATH environment variable. */
  pathEnv: string | undefined;
  exists(path: string): boolean;
  /** File contents, or undefined when the file cannot be read. */
  readText(path: string): string | undefined;
}

/** npm package that provides the `restura` bin (cli/package.json). */
const CLI_PACKAGE = 'restura-cli';
const CLI_BIN = 'restura';

/**
 * The JS entry an npm cmd-shim launches: `"%dp0%\node_modules\…\index.js" %*`
 * (cmd-shim ≥ 4) or `"%~dp0\node_modules\…\index.js"` (older shims).
 */
const CMD_SHIM_ENTRY = /"%(?:dp0%|~dp0)\\([^"\r\n]+?\.[cm]?js)"/i;

/**
 * Resolve how to spawn the `restura` CLI. Order:
 *   1. `configured` (the `restura.cliPath` setting)
 *   2. the workspace's local install (`node_modules`)
 *   3. `restura` on PATH
 *
 * The caller spawns without a shell. On Windows a `.cmd` shim cannot be run
 * that way (Node refuses it with EINVAL), and a bare `restura` matches no
 * executable, so there the CLI's JS entry is run with Node directly.
 */
export function resolveCliInvocation(
  configured: string,
  workspaceDir: string | undefined,
  env: CliResolveEnv
): CliInvocation {
  if (env.platform !== 'win32') {
    if (configured) return { command: configured, args: [] };
    if (workspaceDir) {
      const local = posix.join(workspaceDir, 'node_modules', '.bin', CLI_BIN);
      if (env.exists(local)) return { command: local, args: [] };
    }
    return { command: CLI_BIN, args: [] };
  }

  if (configured) return resolveWindowsConfigured(configured, env);

  if (workspaceDir) {
    const modules = win32.join(workspaceDir, 'node_modules');
    const entry = packageBinEntry(win32.join(modules, CLI_PACKAGE), env);
    if (entry) return runWithNode(entry, undefined, env);
    const shim = win32.join(modules, '.bin', `${CLI_BIN}.cmd`);
    if (env.exists(shim)) {
      const fromShim = fromCmdShim(shim, env);
      if (fromShim) return fromShim;
    }
  }

  return fromPath(CLI_BIN, env) ?? { command: CLI_BIN, args: [] };
}

function resolveWindowsConfigured(configured: string, env: CliResolveEnv): CliInvocation {
  if (/\.[cm]?js$/i.test(configured)) return runWithNode(configured, undefined, env);
  if (/\.(cmd|bat)$/i.test(configured)) {
    return fromCmdShim(configured, env) ?? { command: configured, args: [] };
  }
  // A bare command name ("restura"): find its shim on PATH.
  if (!/[\\/]/.test(configured) && !win32.extname(configured)) {
    return fromPath(configured, env) ?? { command: configured, args: [] };
  }
  return { command: configured, args: [] };
}

/** The absolute JS entry of the package's `restura` bin, if installed there. */
function packageBinEntry(packageDir: string, env: CliResolveEnv): string | undefined {
  const raw = env.readText(win32.join(packageDir, 'package.json'));
  if (raw === undefined) return undefined;
  let bin: unknown;
  try {
    bin = (JSON.parse(raw) as { bin?: unknown }).bin;
  } catch {
    return undefined;
  }
  const rel =
    typeof bin === 'string'
      ? bin
      : bin && typeof bin === 'object'
        ? (bin as Record<string, unknown>)[CLI_BIN]
        : undefined;
  if (typeof rel !== 'string' || rel === '') return undefined;
  const entry = win32.join(packageDir, rel);
  return env.exists(entry) ? entry : undefined;
}

function fromCmdShim(shimPath: string, env: CliResolveEnv): CliInvocation | undefined {
  const content = env.readText(shimPath);
  const rel = content?.match(CMD_SHIM_ENTRY)?.[1];
  if (!rel) return undefined;
  const shimDir = win32.dirname(shimPath);
  const entry = win32.join(shimDir, rel);
  if (!env.exists(entry)) return undefined;
  return runWithNode(entry, shimDir, env);
}

const pathFolders = (env: CliResolveEnv): string[] =>
  (env.pathEnv ?? '').split(';').flatMap((dir) => dir.trim().replace(/^"(.*)"$/, '$1') || []);

function fromPath(name: string, env: CliResolveEnv): CliInvocation | undefined {
  for (const dir of pathFolders(env)) {
    const shim = win32.join(dir, `${name}.cmd`);
    if (!env.exists(shim)) continue;
    const invocation = fromCmdShim(shim, env);
    if (invocation) return invocation;
  }
  return undefined;
}

/**
 * Like the cmd-shim itself: prefer a `node.exe` next to the shim (global
 * installs managed by nvm-windows put one there), else `node` from PATH.
 */
function runWithNode(
  entry: string,
  shimDir: string | undefined,
  env: CliResolveEnv
): CliInvocation {
  const besideShim = shimDir ? win32.join(shimDir, 'node.exe') : undefined;
  // A bare name would be looked up in the working directory first.
  const candidates = [besideShim, ...pathFolders(env).map((dir) => win32.join(dir, 'node.exe'))];
  const node = candidates.find((path) => path !== undefined && env.exists(path)) ?? 'node';
  return { command: node, args: [entry] };
}
