/**
 * Store-aware bridge over the pure `buildValueMap`: gathers the variable scopes
 * that apply to the ACTIVE tab's request — active environment, workspace globals,
 * and the collection the request belongs to (resolved from the tab's
 * `savedRequestId`) — and merges them with the standard precedence
 * (globals < env < collection). Shared by every single-send path so validation
 * (`useVariableStatus`) and execution stay in lockstep. Pre-request-script
 * mutations are layered on top by the caller at send time.
 */

import type { SecretValue } from '@/lib/shared/secretRef';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { CollectionItem, ScopedVariable } from '@/types';
import { resolveRequestScopeText } from './resolveRequestScope';
import { buildValueMap, secretVariableNames } from './variableScopes';

export function findAncestorFolderVariables(
  items: CollectionItem[],
  requestId: string,
  ancestors: ScopedVariable[][] = []
): ScopedVariable[][] | undefined {
  for (const item of items) {
    if (item.id === requestId) return ancestors;
    if (item.type === 'folder') {
      const found = findAncestorFolderVariables(
        item.items ?? [],
        requestId,
        item.variables ? [...ancestors, item.variables] : ancestors
      );
      if (found) return found;
    }
  }
  return undefined;
}

export function buildActiveRequestValueMap(): Record<string, string> {
  return buildActiveRequestVariableResolution().values;
}

/** Values safe for the renderer plus opaque desktop-only SecretRef handles. */
export function buildActiveRequestVariableResolution(): {
  values: Record<string, string>;
  /**
   * The active environment chain's own values (no globals, collection or folder
   * values; SecretRef rows left out). Backs `pm.environment`, which in Postman
   * reads the environment scope only.
   */
  environmentValues: Record<string, string>;
  secretVariables: Record<string, SecretValue>;
  /** Keys whose winning value in `values` is marked secret (mask before display). */
  secretNames: string[];
  /**
   * Every name a send must treat as secret: the winners above, the handles, and
   * anything flagged in the active environment, because the store pass reads that
   * environment whatever overrode it or scoped it out here.
   */
  sendSecretNames: string[];
} {
  const savedRequestId = useRequestStore.getState().getActiveTab()?.savedRequestId;
  const collectionRecord = savedRequestId
    ? useCollectionStore.getState().getCollectionByItemId(savedRequestId)?.variables
    : undefined;
  const collectionOwner = savedRequestId
    ? useCollectionStore.getState().getCollectionByItemId(savedRequestId)
    : undefined;
  const environmentChain = useEnvironmentStore
    .getState()
    .getActiveEnvironmentChain()
    .filter(
      (environment) =>
        environment.collectionId === undefined || environment.collectionId === collectionOwner?.id
    );
  const [baseEnvironment, subEnvironment] = environmentChain;
  const globals = useGlobalsStore.getState().vars;
  const folders =
    savedRequestId && collectionOwner
      ? findAncestorFolderVariables(collectionOwner.items, savedRequestId)
      : undefined;
  const values = buildValueMap({
    globals,
    baseEnvironment: baseEnvironment?.variables,
    subEnvironment: subEnvironment?.variables,
    collection: collectionRecord,
    folders,
  });
  const environmentValues = buildValueMap({
    baseEnvironment: baseEnvironment?.variables,
    subEnvironment: subEnvironment?.variables,
  });
  for (const variable of [
    ...(baseEnvironment?.variables ?? []),
    ...(subEnvironment?.variables ?? []),
  ]) {
    const key = variable.key?.trim();
    if (!variable.enabled || !key) continue;
    if (variable.secretRef !== undefined) delete environmentValues[key];
    else environmentValues[key] = variable.value;
  }
  const secretVariables: Record<string, SecretValue> = {};
  const scopes = [
    baseEnvironment?.variables,
    subEnvironment?.variables,
    collectionRecord,
    ...(folders ?? []),
  ];
  const secretNames = new Set<string>();
  for (const scope of scopes) {
    for (const variable of scope ?? []) {
      // Trimmed as `buildValueMap` trims, so a `' k '` row is the slot `{{k}}` reads.
      const key = variable.key?.trim();
      if (!variable.enabled || !key) continue;
      if (variable.secretRef !== undefined) {
        delete values[key];
        secretNames.delete(key);
        secretVariables[key] = variable.secretRef;
      } else {
        delete secretVariables[key];
        values[key] = variable.value;
        if (variable.secret === true) secretNames.add(key);
        else secretNames.delete(key);
      }
    }
  }
  const sendSecretNames = new Set([
    ...secretNames,
    ...Object.keys(secretVariables),
    ...secretVariableNames(useEnvironmentStore.getState().getActiveEnvironment()?.variables),
  ]);
  return {
    values,
    environmentValues,
    secretVariables,
    secretNames: [...secretNames],
    sendSecretNames: [...sendSecretNames],
  };
}

/**
 * `{{vars}}` resolver for the active tab's request with the full send-time scope
 * (environment chain, globals, collection and ancestor folder values) and the
 * secret rule: a secret token reached through another value is refused. For
 * paths that resolve text themselves (e.g. the gRPC streaming panel), so they
 * cannot diverge from the unary / HTTP send.
 */
export function createActiveRequestTextResolver(field?: string): (text: string) => string {
  const { values, secretVariables, sendSecretNames } = buildActiveRequestVariableResolution();
  return (text) =>
    resolveRequestScopeText(
      text,
      {
        values,
        secretVariables,
        secretNames: sendSecretNames,
        resolveVariables: (rest) => useEnvironmentStore.getState().resolveVariables(rest),
      },
      field
    );
}
