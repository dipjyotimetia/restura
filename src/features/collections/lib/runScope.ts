/**
 * The variables a collection run gives each request. The runner resolves with
 * these and the MCP approval card previews with them, so a card cannot name a
 * different host, or show a different body, from the one that is sent.
 */

import { APP_SCOPE_POLICY, type IterationScope, RunScope } from '@shared/collection-run/scope';
import { buildValueMap, secretVariableNames } from '@/lib/shared/variableScopes';
import type { Collection } from '@/types';
import type { RunnableRequest } from './flattenRunnables';

export interface RunScopeOptions {
  collection: Collection;
  /** The merged map; read only when the scopes below are not given apart. */
  baseVars: Record<string, string>;
  globalVars?: Record<string, string>;
  environmentVars?: Record<string, string>;
  /** Secret names from scopes the run does not see (the environment chain). */
  secretNames?: readonly string[];
}

/** The scope a run starts with. Its `collection` map is the live `pm.collectionVariables`. */
export function startRunScope(options: RunScopeOptions): RunScope {
  const { collection, baseVars, globalVars, environmentVars } = options;
  return new RunScope({
    policy: APP_SCOPE_POLICY,
    globals: { ...(globalVars ?? {}) },
    environment: globalVars || environmentVars ? environmentVars : baseVars,
    collection: buildValueMap({ collection: collection.variables }),
  });
}

type FolderScoped = Pick<RunnableRequest, 'folderVariables'>;

/** What `{{name}}` resolves with when this request starts. */
export function requestStartVars(
  iteration: IterationScope,
  runnable: FolderScoped
): Record<string, string> {
  return iteration.requestVars(buildValueMap({ folders: runnable.folderVariables }));
}

/** Names whose values are secret for this request, in every scope it can read. */
export function requestSecretNames(options: RunScopeOptions, runnable: FolderScoped): string[] {
  return [
    ...(options.secretNames ?? []),
    ...secretVariableNames(options.collection.variables, ...(runnable.folderVariables ?? [])),
  ];
}
