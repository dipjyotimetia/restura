import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliInvocation } from '../workspace/cliInvocation';
import type { CliRunResult } from './cliResult';

export interface ShellRunOptions {
  /** How to start the CLI (`resolveCliCommand`); its args precede the run args. */
  cliCommand: CliInvocation;
  collectionDir: string;
  /** Restricts the run to a folder path (CLI --folder). */
  folder?: string;
  /** CLI --include patterns (substring/glob on name + relativePath). */
  include?: string[];
  /** CLI --exclude patterns, applied after include. */
  exclude?: string[];
  /** Path to an env file (CLI --env). */
  envFile?: string;
  /** `.http` files: the environment in it (CLI --env-name). */
  envName?: string;
  /** `.http` files: the lines of the requests to run (CLI --line). */
  lines?: number[];
  /** `.http` files: names to read from the machine (CLI --allow-env). */
  allowEnv?: string[];
  /** Working directory of the CLI. */
  cwd?: string;
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
  signal?: AbortSignal;
}

export class ShellRunError extends Error {}

/** Thrown when the run was aborted via its AbortSignal (user cancellation). */
export class ShellRunCancelled extends Error {}

const execFileAsync = (
  cmd: string,
  args: string[],
  opts: { signal?: AbortSignal; cwd?: string }
): Promise<{ code: number; stderr: string }> =>
  new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { signal: opts.signal, cwd: opts.cwd, maxBuffer: 16 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        const stderrStr = stderr.toString();
        if (err) {
          const code = (err as { code?: unknown }).code;
          // Cancellation: AbortController.abort() surfaces as ABORT_ERR. Mark it
          // distinctly so callers treat it as cancelled, not a spawn failure.
          if (code === 'ABORT_ERR' || opts.signal?.aborted) {
            reject(new ShellRunCancelled());
            return;
          }
          // Other string codes are spawn-level failures (ENOENT etc.).
          if (typeof code === 'string') {
            reject(new ShellRunError(`Failed to run '${cmd}': ${err.message}`));
            return;
          }
          // Numeric code = process exit code. Non-zero is normal: 1 = some tests
          // failed (JSON still written), 2 = internal CLI error (no/invalid JSON).
          resolve({ code: typeof code === 'number' ? code : 1, stderr: stderrStr });
          return;
        }
        resolve({ code: 0, stderr: stderrStr });
      }
    );
  });

/**
 * Run a collection (or a filtered subset) through the `restura` CLI with the
 * JSON reporter and parse the result file. Exit code 1 (failures) still yields
 * valid JSON; only exit 2 (internal error) throws.
 */
export async function runViaShell(options: ShellRunOptions): Promise<CliRunResult> {
  const dir = await mkdtemp(join(tmpdir(), 'restura-vscode-'));
  const outFile = join(dir, 'result.json');
  try {
    const args = [
      'run',
      options.collectionDir,
      '--reporter',
      'json',
      '--reporter-output',
      `json=${outFile}`,
    ];
    if (options.allowLocalhost) args.push('--allow-localhost');
    if (options.allowPrivateIPs) args.push('--allow-private-ips');
    if (options.folder) args.push('--folder', options.folder);
    for (const inc of options.include ?? []) args.push(`--include=${inc}`);
    for (const exc of options.exclude ?? []) args.push(`--exclude=${exc}`);
    if (options.envFile) args.push('--env', options.envFile);
    if (options.envName) args.push(`--env-name=${options.envName}`);
    for (const line of options.lines ?? []) args.push(`--line=${line}`);
    if (options.allowEnv?.length) args.push(`--allow-env=${options.allowEnv.join(',')}`);

    const { command, args: leadingArgs } = options.cliCommand;
    const { code, stderr } = await execFileAsync(command, [...leadingArgs, ...args], {
      signal: options.signal,
      // Windows looks for a bare name in the working directory first, which the repository fills.
      cwd: process.platform === 'win32' && !/[\\/]/.test(command) ? undefined : options.cwd,
    });

    // A CLI from before .http files knows neither the format nor the flags.
    if (
      options.lines &&
      /unknown option '--(line|env-name|allow-env)|Unsupported collection file/.test(stderr)
    ) {
      throw new ShellRunError(
        'the installed restura CLI is too old for .http files. Update it with: npm install -g restura-cli@latest'
      );
    }
    // Before it could choose one of a collection, the CLI wanted an env file with the flag.
    if (options.envName && /unknown option '--env-name|--env-name needs --env/.test(stderr)) {
      throw new ShellRunError(
        'the installed restura CLI is too old to use the picked environment. Update it with: npm install -g restura-cli@latest'
      );
    }
    if (code === 2) {
      throw new ShellRunError(stderr.trim() || 'restura CLI exited with code 2 (internal error)');
    }

    let raw: string;
    try {
      raw = await readFile(outFile, 'utf8');
    } catch {
      throw new ShellRunError(
        `restura CLI produced no result file (exit ${code}). ${stderr.trim()}`.trim()
      );
    }
    return JSON.parse(raw) as CliRunResult;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
