import { existsSync, readFileSync } from 'node:fs';
import type * as vscode from 'vscode';
import { getResturaSettings } from '../util/settings';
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
export function resolveCliCommand(
  workspaceFolder: vscode.WorkspaceFolder | undefined
): CliInvocation {
  return resolveCliInvocation(getResturaSettings().cliPath, workspaceFolder?.uri.fsPath, {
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
