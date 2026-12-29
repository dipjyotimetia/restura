import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  type HttpEnvironment,
  httpEnvironmentNames,
  isHttpEnvironmentFile,
  privateEnvironmentFileNames,
  readHttpEnvironment,
} from '@shared/collections/http-file';
import { loadEnv } from './envLoader.js';
import { httpFileFolder, realPathInside } from './httpFileDisk.js';

type EnvironmentFile = Parameters<typeof readHttpEnvironment>[0];

async function readJson(path: string): Promise<unknown> {
  return JSON.parse((await readFile(path, 'utf-8')).replace(/^\uFEFF/, ''));
}

/** The name other tools use. It comes with the repository, so it is held to their format. */
const SHARED_FILE = /^http-client\.env\.json$/i;

/**
 * `http-client.env.json` with the private files next to it; undefined for another format.
 * `workspace` is given when the user did not name the file: whatever its format, it must be in there then,
 * links followed. That goes for the private files in any case.
 */
export async function loadHttpEnvironmentFiles(
  path: string,
  workspace?: string
): Promise<{ file: EnvironmentFile; privateFiles: Array<[string, EnvironmentFile]> } | undefined> {
  if (workspace !== undefined) await insideRoot(path, await realpath(workspace));
  if (!/\.json$/i.test(path)) return undefined;
  const { root } = await httpFileFolder(path, workspace ?? process.cwd());
  if (workspace !== undefined) await insideRoot(path, root);
  const file = await readJson(path);
  if (!isHttpEnvironmentFile(file)) {
    // Read as a flat file it could take any `${NAME}` from the machine.
    if (SHARED_FILE.test(basename(path))) {
      throw new Error(`${basename(path)}: expected named environments, {"dev": {"name": "value"}}`);
    }
    return undefined;
  }
  const privateFiles: Array<[string, EnvironmentFile]> = [];
  for (const name of privateEnvironmentFileNames(basename(path))) {
    const real = await insideRoot(join(dirname(path), name), root);
    if (real === undefined) continue;
    const data = await readJson(real).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${name}: ${error instanceof SyntaxError ? 'is not valid JSON' : reason}`);
    });
    if (!isHttpEnvironmentFile(data)) throw new Error(`${name}: expected named environments`);
    privateFiles.push([name, data]);
  }
  return { file, privateFiles };
}

const insideRoot = (path: string, root: string) =>
  realPathInside(path, root).catch((error: Error) => {
    throw new Error(`${basename(path)} ${error.message}`);
  });

/**
 * `--env` and `--env-name`. Named environments never read the machine's variables: their
 * file comes with the repository, so `${NAME}` in it stays as written.
 */
export async function loadRunEnvironment(
  path: string | undefined,
  name: string | undefined
): Promise<HttpEnvironment> {
  const named = path === undefined ? undefined : await loadHttpEnvironmentFiles(path);
  if (!path || !named) {
    if (name !== undefined) {
      throw new Error(
        '--env-name needs --env with a file of named environments (http-client.env.json)'
      );
    }
    const variables = path ? await loadEnv(path, { expandEnvVars: true }) : {};
    return { variables, secrets: [], unusable: {} };
  }
  const files = [named.file, ...named.privateFiles.map(([, file]) => file)];
  const names = httpEnvironmentNames(files);
  if (name === undefined || !names.includes(name)) {
    const problem =
      name === undefined
        ? `${path} holds several environments; choose one with --env-name`
        : `--env-name: ${path} has no environment "${name}"`;
    throw new Error(`${problem} (${names.join(', ') || 'it has none'})`);
  }
  for (const [file] of named.privateFiles) {
    process.stderr.write(`[restura] using private values from ${file}\n`);
  }
  return readHttpEnvironment(named.file, files.slice(1), name);
}
