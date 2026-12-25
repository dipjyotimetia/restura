import { useCallback, useMemo } from 'react';
import type { VariableStatus } from '@/components/ui/spatial';
import { findAncestorFolderVariables } from '@/lib/shared/activeRequestScopes';
import { HELPERS } from '@/lib/shared/dynamicVariables';
import { parseScriptSetKeys } from '@/lib/shared/parseScriptSetKeys';
import {
  buildKnownNames,
  describeVariables,
  type ScopeInputs,
  type VariableDetail,
} from '@/lib/shared/variableScopes';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import { runtimeVariablesKey, useRuntimeVariablesStore } from '@/store/useRuntimeVariablesStore';
import type { Environment } from '@/types';

/**
 * Returns a classifier for `{{var}}` references used by the variable-highlight
 * overlays (URL bar, params/headers rows, the body variable summary).
 *
 * A name is 'resolved' if it is a `$dynamic` helper that exists, or a name that
 * can resolve against any scope the send path actually merges: the active
 * environment, workspace globals, the collection this request belongs to (found
 * via the active tab's `tabScopeItemId`), or a key a pre-request script sets
 * statically (`pm.environment.set('x', ...)`). Everything else is 'unresolved' so
 * the overlay can flag a genuine typo before the request fires — matching the
 * scopes the resolvers substitute, so validation and execution never disagree.
 */
export function useVariableStatus(
  scope: VariableScope = 'request'
): (name: string) => VariableStatus {
  const inputs = useActiveScopeInputs(scope);
  const knownNames = useMemo(() => buildKnownNames(inputs), [inputs]);

  return useCallback(
    (name: string): VariableStatus => {
      if (name.startsWith('$')) {
        return name.slice(1) in HELPERS ? 'resolved' : 'unresolved';
      }
      return knownNames.has(name) ? 'resolved' : 'unresolved';
    },
    [knownNames]
  );
}

/**
 * Every variable the active request can reference, with its resolved value,
 * winning scope and secret flag — for hover cards and `{{` autocomplete.
 * Pass `enabled: false` while nothing shows the list: a form can hold hundreds
 * of fields, and each would build it again on every edit of a variable.
 */
export function useVariableDetails(
  scope: VariableScope = 'request',
  enabled = true
): VariableDetail[] {
  const inputs = useActiveScopeInputs(scope, enabled);
  return useMemo(() => describeVariables(inputs), [inputs]);
}

/**
 * Which resolver the field feeds: `request` is the send path and the connect
 * spec (env chain, globals, collection, folders, script keys), used by HTTP, SSE,
 * WebSocket, Socket.IO, MCP and gRPC; `connection` is
 * `useEnvironmentStore.resolveVariables` (the environment chain and globals only).
 */
export type VariableScope = 'request' | 'connection';

const NO_ENVIRONMENTS: Environment[] = [];

/** Scopes the active tab's request resolves against, matching the send path. */
function useActiveScopeInputs(scope: VariableScope, enabled = true): ScopeInputs {
  const environments = useEnvironmentStore((s) => (enabled ? s.environments : NO_ENVIRONMENTS));
  const activeEnvironmentId = useEnvironmentStore((s) => s.activeEnvironmentId);
  const globals = useGlobalsStore((s) => (enabled ? s.vars : undefined));
  const savedRequestId = useRequestStore((s) =>
    enabled ? tabScopeItemId(s.getActiveTab()) : undefined
  );
  const preRequestScript = useRequestStore((s) =>
    enabled ? s.getActiveTab()?.request.preRequestScript : undefined
  );
  const collection = useCollectionStore((s) =>
    savedRequestId ? s.getCollectionByItemId(savedRequestId) : undefined
  );

  const runtime = useRuntimeVariablesStore((s) =>
    enabled ? s.byScope[runtimeVariablesKey(collection?.id, activeEnvironmentId)] : undefined
  );

  const environmentChain = useMemo(() => {
    const active = environments.find((environment) => environment.id === activeEnvironmentId);
    if (!active) return [];
    if (!active.parentId) return [active];
    const parent = environments.find(
      (environment) =>
        environment.id === active.parentId && environment.collectionId === active.collectionId
    );
    const chain = parent ? [parent, active] : [active];
    // A collection-scoped environment answers only for its own collection, as
    // in the send path and the store resolver.
    return chain.filter(
      (environment) =>
        environment.collectionId === undefined || environment.collectionId === collection?.id
    );
  }, [activeEnvironmentId, environments, collection?.id]);

  return useMemo(
    () =>
      scope === 'connection'
        ? // useEnvironmentStore.resolveVariables: the environment chain (the
          // sub-environment over its base), then globals.
          {
            baseEnvironment: environmentChain[0]?.variables,
            subEnvironment: environmentChain[1]?.variables,
            globals,
          }
        : {
            baseEnvironment: environmentChain[0]?.variables,
            subEnvironment: environmentChain[1]?.variables,
            globals,
            collection: collection?.variables,
            folders:
              savedRequestId && collection
                ? findAncestorFolderVariables(collection.items, savedRequestId)
                : undefined,
            runtime,
            scriptSetKeys: parseScriptSetKeys(preRequestScript),
          },
    [scope, environmentChain, globals, collection, runtime, preRequestScript, savedRequestId]
  );
}
