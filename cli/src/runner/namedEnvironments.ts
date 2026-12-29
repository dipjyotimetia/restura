import {
  COLLECTION_VARIABLES_ENTRY,
  namedEnvironmentChain,
  splitEnvironments,
} from '@shared/opencollection/environment-names';
import type { OpenCollection } from '@shared/opencollection/schemas';
import { ocVariableToKeyValue } from '@shared/opencollection/to-internal';
import type { KeyValue } from '@shared/types';
import { splitCollectionVariables } from './collectionVariables.js';

/** The environments of a collection file, for `--env-name`. */
export interface NamedEnvironments {
  names: string[];
  /** The collection's own variables, when an environment is chosen. */
  collectionVariables: KeyValue[];
  /** Undefined when the collection has no environment with the name. */
  chosen?: {
    /** The environment and the one it extends. */
    names: string[];
    variables: Record<string, string>;
    /** Value-less in the file, so a request that needs one is not sent without it. */
    secretNames: string[];
  };
}

export function namedEnvironments(oc: OpenCollection, name: string): NamedEnvironments {
  const { collection, named } = splitEnvironments(oc.config?.environments ?? []);
  const chain = namedEnvironmentChain(named, name);
  const out: NamedEnvironments = {
    names: named.map((environment) => environment.name),
    collectionVariables: (collection?.variables ?? []).map(ocVariableToKeyValue),
  };
  if (!chain) return out;
  // One row for each name, that of the environment itself before that of its base.
  const rows = new Map<string, KeyValue>();
  for (const environment of chain) {
    for (const row of (environment.variables ?? []).map(ocVariableToKeyValue)) {
      if (row.key && row.enabled) rows.set(row.key, row);
    }
  }
  const { variables, secretNames } = splitCollectionVariables([...rows.values()]);
  out.chosen = {
    names: chain.map((environment) => environment.name),
    variables: Object.fromEntries(variables.map(({ key, value }) => [key, value])),
    secretNames,
  };
  return out;
}

/**
 * The values below the collection's variables, weakest first: `--globals`, the
 * chosen environment of the collection, the `--env` file. Throws when neither
 * the collection nor the file has the `--env-name` environment.
 */
export function runEnvironmentVars(
  loaded: { named?: NamedEnvironments; httpFile?: unknown },
  options: {
    envVars: Record<string, string>;
    environmentVars?: Record<string, string>;
    globalsVars?: Record<string, string>;
    envName?: string;
    envNameProblem?: string;
  }
): { envVars: Record<string, string>; environmentVars: Record<string, string> } {
  const fromFile = options.environmentVars ?? options.envVars;
  const { named } = loaded;
  if (named?.chosen) {
    const environmentVars = { ...named.chosen.variables, ...fromFile };
    return { envVars: { ...options.globalsVars, ...environmentVars }, environmentVars };
  }
  if (options.envNameProblem !== undefined) {
    throw new Error(
      named
        ? `${options.envNameProblem}. ${inCollection(named.names, options.envName)}`
        : options.envNameProblem
    );
  }
  // `--globals` rank below a .http file's own variables, so they come in there.
  return { envVars: loaded.httpFile ? fromFile : options.envVars, environmentVars: fromFile };
}

function inCollection(names: readonly string[], name: string | undefined): string {
  if (name === COLLECTION_VARIABLES_ENTRY) {
    return `The collection's "${name}" variables always apply`;
  }
  return names.length > 0
    ? `The collection has: ${names.join(', ')}`
    : 'The collection has no environments';
}
