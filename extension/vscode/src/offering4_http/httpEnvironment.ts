import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { loadEnv } from '../../../../cli/src/runner/envLoader';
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

/** The values for Send. A file of named environments gives none until one is chosen. */
export async function loadHttpFileEnvironment(
  file: string | undefined,
  name: string | undefined,
  workspace?: string
): Promise<HttpEnvironment & { warnings?: string[] }> {
  const empty: HttpEnvironment = { variables: {}, secrets: [], unusable: {} };
  if (!file) return empty;
  const named = await loadHttpEnvironmentFiles(file, workspace);
  if (!named) {
    const warnings: string[] = [];
    const onUnset = (unset: string) =>
      warnings.push(`\${${unset}} is not set in the environment, so it is empty`);
    return { ...empty, variables: await loadEnv(file, { expandEnvVars: true, onUnset }), warnings };
  }
  if (name === undefined) return empty;
  return readHttpEnvironment(
    named.file,
    named.privateFiles.map(([, data]) => data),
    name
  );
}
