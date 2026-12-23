import { existsSync, readFileSync } from 'node:fs';
import { getResturaSettings, workspaceFolderOf } from '../util/settings';
import { type CliInvocation, resolveCliInvocation } from './cliInvocation';

/**
 * Resolve the `restura` CLI used by the Test Explorer and CodeLens runs. Order:
 *   1. `restura.cliPath` setting (explicit override)
 *   2. the workspace's local install (`node_modules`)
 *   3. `restura` on PATH
 *
 * The caller spawns without a shell, so on Windows the CLI's JS entry is run
 * with Node instead of its `.cmd` shim (see `resolveCliInvocation`).
 */
export function resolveCliCommand(collectionDir: string): CliInvocation {
  const workspaceDir = workspaceFolderOf(collectionDir)?.uri.fsPath;
  return resolveCliInvocation(getResturaSettings(collectionDir).cliPath, workspaceDir, {
    platform: process.platform,
    pathEnv: process.env.PATH ?? process.env.Path,
    exists: existsSync,
    readText: (path) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
  });
}
