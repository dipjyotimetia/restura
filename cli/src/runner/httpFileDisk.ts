/** What a `.http` file may read from disk. Also used by the VS Code extension. */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  type HttpFileEnvironmentRead,
  MAX_HTTP_FILE_BODY_BYTES,
} from '@shared/collections/http-file';

/** Absolute, with links followed. */
export interface HttpFileFolder {
  /** Where the `.http` file is. */
  directory: string;
  /** Nothing outside it is read. */
  root: string;
}

const isInside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** In a container it may not exist. */
const homeFolder = () => realpath(homedir()).catch(() => homedir());

/**
 * `workspace` is the limit if the file is in it, else the file's own folder is. A
 * repository below the workspace is the limit for its own files: started from the home
 * folder, a cloned one must not reach the rest of it.
 */
export async function httpFileFolder(file: string, workspace: string): Promise<HttpFileFolder> {
  const directory = await realpath(dirname(resolve(file)));
  const root = await realpath(workspace);
  if (!isInside(root, directory)) return { directory, root: directory };
  for (let dir = directory; dir !== root; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return { directory, root: dir };
  }
  return { directory, root: root === (await homeFolder()) ? directory : root };
}

/** The real path, or undefined when nothing is there. Throws when it is outside the root. */
export async function realPathInside(path: string, root: string): Promise<string | undefined> {
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    return undefined;
  }
  if (!isInside(root, real)) throw new Error(`is outside ${root}, so it is not read`);
  return real;
}

const CREDENTIAL_FILE = [
  /^\.env/,
  /\.env$/,
  /\.private\.env\.json$/,
  /\.env\.json\.user$/,
  /^\.(?:npmrc|netrc|pypirc|git-credentials|pgpass|htpasswd)$/,
  /^_netrc$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/,
];
const CREDENTIAL_FOLDERS: ReadonlySet<string> = new Set([
  '.aws',
  '.azure',
  '.docker',
  '.git',
  '.gnupg',
  '.kube',
  '.ssh',
  'gcloud',
]);

/**
 * Files that hold credentials. `{{$dotenv X}}` needs permission for each name, so
 * `< ./.env` can't be a way around it.
 */
function holdsCredentials(inRoot: string): boolean {
  const parts = inRoot.toLowerCase().split(sep);
  const name = parts.at(-1) ?? '';
  return (
    CREDENTIAL_FILE.some((pattern) => pattern.test(name)) ||
    parts.some((part) => CREDENTIAL_FOLDERS.has(part)) ||
    // `.env::$DATA` is another name for `.env` on Windows.
    (sep === '\\' && name.includes(':'))
  );
}

/** With the home folder as the root, its hidden files and folders hold settings and tokens. */
async function isHiddenInHome(path: string, root: string): Promise<boolean> {
  const home = await homeFolder();
  return isInside(root, home) && isInside(home, path) && relative(home, path).startsWith('.');
}

async function readInside(path: string, root: string): Promise<Buffer | undefined> {
  if (!isInside(root, path)) throw new Error(`is outside ${root}, so it is not read`);
  const real = await realPathInside(path, root);
  if (real === undefined) return undefined;
  if (
    holdsCredentials(relative(root, path)) ||
    holdsCredentials(relative(root, real)) ||
    (await isHiddenInHome(real, root))
  ) {
    throw new Error('can hold credentials, so it is not sent');
  }
  const file = await open(real, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('is not a file');
    if (info.size > MAX_HTTP_FILE_BODY_BYTES) throw new Error('is larger than 20 MB');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** Reads a body's file: beside the `.http` file, else from the root, as the REST Client does. */
export async function readHttpFileBody(
  path: string,
  { directory, root }: HttpFileFolder
): Promise<Uint8Array> {
  const besideFile = resolve(directory, path);
  const fromRoot = resolve(root, path);
  const beside = await readInside(besideFile, root);
  const other =
    fromRoot === besideFile || !isInside(root, fromRoot)
      ? undefined
      : await readInside(fromRoot, root);
  const found = beside ?? other;
  if (!found) throw new Error('no such file');
  if (beside && other && !beside.equals(other)) {
    throw new Error(`means two different files, ${besideFile} and ${fromRoot}`);
  }
  return found;
}

/** The value of one name in the text of a `.env` file. */
export function dotenvValue(text: string, name: string): string | undefined {
  let found: string | undefined;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const [, key, raw = ''] = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/.exec(line) ?? [];
    if (key !== name) continue;
    const quoted = /^(["'`])(.*?)\1\s*(?:#.*)?$/.exec(raw);
    found = quoted
      ? quoted[1] === '"'
        ? quoted[2]?.replace(/\\n/g, '\n')
        : quoted[2]
      : raw.replace(/\s*(?:^|\s)#.*$/, '').trim();
  }
  return found;
}

/** One value for `{{$processEnv X}}` or `{{$dotenv X}}`, once the name is allowed. */
export function readMachineValue(
  { source, name }: HttpFileEnvironmentRead,
  { directory, root }: HttpFileFolder
): { value: string } | { refusal: string } {
  let value: string | undefined;
  if (source === 'process') {
    value = process.env[name];
  } else {
    const path = join(directory, '.env');
    if (existsSync(path)) {
      const real = realpathSync(path);
      if (!isInside(root, real)) return { refusal: `.env is a link to a file outside ${root}` };
      value = dotenvValue(readFileSync(real, 'utf-8'), name);
    }
  }
  if (value !== undefined) return { value };
  return {
    refusal: `${name} is not set in ${source === 'process' ? "this machine's environment" : '.env'}`,
  };
}
