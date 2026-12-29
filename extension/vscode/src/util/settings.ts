import { resolve } from 'node:path';
import * as vscode from 'vscode';

/** Resolved `restura.*` settings. Defaults live here only — keep them in sync
 *  with the `configuration` contribution in package.json. */
export interface ResturaSettings {
  /** Explicit path to the `restura` CLI ('' = auto-resolve). */
  cliPath: string;
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
  /** Path to an env file passed to the CLI (--env); '' = none. */
  envFile: string;
  /** The workspace itself chose `envFile`, not the user. */
  envFileFromWorkspace: boolean;
}

/** What `restura.httpFiles` allows for `.http` files. */
export function getHttpFilesSetting(filePath: string): 'auto' | 'on' | 'off' {
  const c = vscode.workspace.getConfiguration('restura', workspaceFolderOf(filePath));
  const value = c.get<string>('httpFiles');
  return value === 'on' || value === 'off' ? value : 'auto';
}

/** The workspace folder a file belongs to, else the first one. */
export function workspaceFolderOf(filePath: string): vscode.WorkspaceFolder | undefined {
  return (
    vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath)) ??
    vscode.workspace.workspaceFolders?.[0]
  );
}

/**
 * Settings for the workspace folder that holds `filePath`. Relative paths are
 * relative to that folder: the extension host's own working directory is
 * wherever VS Code was started from.
 */
export function getResturaSettings(filePath: string): ResturaSettings {
  const folder = workspaceFolderOf(filePath);
  const c = vscode.workspace.getConfiguration('restura', folder);
  const inFolder = (path: string): string =>
    path && folder ? resolve(folder.uri.fsPath, path) : path;
  const env = c.inspect<string>('env');
  const cliPath = (c.get<string>('cliPath') ?? '').trim();
  return {
    // A bare command name (`restura`) is looked up on PATH, not in the folder.
    cliPath: /[\\/]/.test(cliPath) ? inFolder(cliPath) : cliPath,
    allowLocalhost: c.get<boolean>('allowLocalhost', true),
    allowPrivateIPs: c.get<boolean>('allowPrivateIPs', false),
    envFile: inFolder((c.get<string>('env') ?? '').trim()),
    envFileFromWorkspace:
      env?.workspaceValue !== undefined || env?.workspaceFolderValue !== undefined,
  };
}
