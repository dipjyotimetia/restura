import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { envVarNames, expandEnvVars, loadEnv } from '../../../../cli/src/runner/envLoader';
import { loadHttpEnvironmentFiles } from '../../../../cli/src/runner/runEnvironment';
import {
  type HttpEnvironment,
  httpEnvironmentNames,
  readHttpEnvironment,
} from '../../../../shared/collections/http-file';

export const HTTP_ENVIRONMENT_FILE = 'http-client.env.json';

/** The environment file in the folder of `filePath`, or in the nearest one above it up to `root`. */
export function findHttpEnvironmentFile(filePath: string, root: string): string | undefined {
  for (let dir = dirname(filePath); ; dir = dirname(dir)) {
    const candidate = join(dir, HTTP_ENVIRONMENT_FILE);
    if (existsSync(candidate)) return candidate;
    if (dir === dirname(dir) || relative(root, dir) === '' || relative(root, dir).startsWith('..'))
      return undefined;
  }
}

/**
 * The names to choose from; undefined for a flat file, whose values always apply. `workspace`:
 * see `loadHttpEnvironmentFiles`.
 */
export async function listHttpEnvironments(
  file: string,
  workspace?: string
): Promise<string[] | undefined> {
  const named = await loadHttpEnvironmentFiles(file, workspace);
  return named
    ? httpEnvironmentNames([named.file, ...named.privateFiles.map(([, data]) => data)])
    : undefined;
}

export interface LoadedHttpEnvironment extends HttpEnvironment {
  /**
   * Names that a flat file reads from the machine with `${NAME}`. Its values hold them as
   * written until `expandHttpFileEnvironment`: a workspace can choose the file itself, so
   * the user is asked first.
   */
  machineNames?: string[];
  warnings?: string[];
}

/** The values with each `${NAME}` replaced, once the user allowed the names. */
export function expandHttpFileEnvironment(loaded: LoadedHttpEnvironment): LoadedHttpEnvironment {
  const { machineNames = [], variables } = loaded;
  if (machineNames.length === 0) return loaded;
  const unset = new Set<string>();
  return {
    ...loaded,
    variables: Object.fromEntries(
      Object.entries(variables).map(([name, value]) => [name, expandEnvVars(value, unset)])
    ),
    secrets: [...loaded.secrets, ...machineNames.flatMap((name) => process.env[name] ?? [])],
    warnings: [...unset].map((name) => `\${${name}} is not set in the environment, so it is empty`),
  };
}

/** The values for Send. A file of named environments gives none until one is chosen. */
export async function loadHttpFileEnvironment(
  file: string | undefined,
  name: string | undefined,
  workspace?: string
): Promise<LoadedHttpEnvironment> {
  const empty: HttpEnvironment = { variables: {}, secrets: [], unusable: {} };
  if (!file) return empty;
  const named = await loadHttpEnvironmentFiles(file, workspace);
  if (!named) {
    const variables = await loadEnv(file);
    return { ...empty, variables, machineNames: envVarNames(Object.values(variables)) };
  }
  if (name === undefined) return empty;
  return readHttpEnvironment(
    named.file,
    named.privateFiles.map(([, data]) => data),
    name
  );
}
