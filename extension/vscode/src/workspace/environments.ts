import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSON_SCHEMA, load } from 'js-yaml';
import {
  namedEnvironmentChain,
  splitEnvironments,
} from '../../../../shared/opencollection/environment-names';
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

export interface EnvironmentNames {
  /** The environments to choose from. */
  names: string[];
  /** Applies while none is picked: the first, unless it holds the collection's variables. */
  fallback?: string;
}

/** The collection's environments. One called `default` that comes first is not listed: it always applies. */
export function listEnvironments(root: string): EnvironmentNames {
  const file = ROOT_FILENAMES.map((name) => join(root, name)).find((path) => existsSync(path));
  const { collection, named } = splitEnvironments(
    environmentsOf(file ? readYaml(file) : undefined)
  );
  const names = named.flatMap(({ name }) => (typeof name === 'string' ? [name] : []));
  const [first] = names;
  return { names, ...(collection || first === undefined ? {} : { fallback: first }) };
}

export interface EnvironmentLayers {
  /** The picked environment after the one it `extends`; the env file beats them. */
  picked: Record<string, unknown>[];
  /** The entry with the collection's variables, which beat the env file. */
  collection?: Record<string, unknown>;
}

/**
 * The environments whose variables apply, as `restura run` has them. Without a
 * pick the first one counts as the collection's variables, whatever its name.
 */
export function environmentLayers(rootDoc: unknown, picked?: string): EnvironmentLayers {
  const environments = environmentsOf(rootDoc);
  const { collection, named } = splitEnvironments(environments);
  const chain = picked === undefined ? undefined : namedEnvironmentChain(named, picked);
  const always = chain ? collection : environments[0];
  return { picked: chain ?? [], ...(always ? { collection: always } : {}) };
}
