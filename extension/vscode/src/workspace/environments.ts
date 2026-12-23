import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSON_SCHEMA, load } from 'js-yaml';
import { isRecord, ROOT_FILENAMES } from '../util/oc';

export function readYaml(path: string): unknown {
  try {
    return load(readFileSync(path, 'utf8'), { schema: JSON_SCHEMA });
  } catch {
    return undefined;
  }
}

function environmentsOf(rootDoc: unknown): Record<string, unknown>[] {
  const config = isRecord(rootDoc) ? rootDoc.config : undefined;
  const list = isRecord(config) && Array.isArray(config.environments) ? config.environments : [];
  return list.filter(isRecord);
}

/** The names of the collection's environments, the default one first. */
export function listEnvironments(root: string): string[] {
  const file = ROOT_FILENAMES.map((name) => join(root, name)).find((path) => existsSync(path));
  const environments = environmentsOf(file ? readYaml(file) : undefined);
  return environments.flatMap(({ name }) => (typeof name === 'string' ? [name] : []));
}

/**
 * The environments whose variables apply, weakest first. The default is the
 * collection's first, as in the app and the CLI. A picked one takes its place,
 * after the ones it `extends`.
 */
export function environmentChain(rootDoc: unknown, picked?: string): Record<string, unknown>[] {
  const environments = environmentsOf(rootDoc);
  const first = environments[0];
  const start = environments.find((env) => env.name === picked) ?? first;
  if (!start || start === first) return first ? [first] : [];
  const chain = [start];
  for (;;) {
    const parentName = chain[0]?.extends;
    const parent = environments.find((env) => env.name === parentName && !chain.includes(env));
    if (typeof parentName !== 'string' || !parent) return chain;
    chain.unshift(parent);
  }
}
