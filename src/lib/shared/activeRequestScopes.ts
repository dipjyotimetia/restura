/**
 * Store-aware bridge over the pure `buildValueMap`: gathers the variable scopes
 * that apply to the ACTIVE tab's request — active environment, workspace globals,
 * and the collection the request belongs to (resolved from the tab's item, or
 * the item it was reopened / duplicated from) — and merges them with the standard precedence
 * (globals < env < collection). Shared by every single-send path so validation
 * (`useVariableStatus`) and execution stay in lockstep. Pre-request-script
 * mutations are layered on top by the caller at send time.
 */

import type { SecretValue } from '@shared/secrets/secret-ref';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import { runtimeVariablesKey, useRuntimeVariablesStore } from '@/store/useRuntimeVariablesStore';
import type { CollectionItem, ScopedVariable } from '@/types';
import { resolveRequestScopeText } from './resolveRequestScope';
import { buildValueMap, environmentScriptValues, secretVariableNames } from './variableScopes';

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

/**
 * The store pass (`useEnvironmentStore.resolveVariables`) pinned to one
 * collection. Send paths capture the collection when the send starts and
 * resolve through this, never through the unscoped store call: that one reads
 * the tab active NOW, so switching tabs during an `await` (pre-request script,
 * OAuth2 refresh) would let another collection's environment — secrets
 * included — answer this request's tokens.
 */
export function collectionScopedResolver(collectionId: string | null): (text: string) => string {
  return (text) => useEnvironmentStore.getState().resolveVariables(text, { collectionId });
}

export interface RequestVariableResolution {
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
  /**
   * The collection these values were gathered for (`null` for none). Pass it to
   * `collectionScopedResolver` so the store pass answers for the same request
   * even if the active tab changes before it runs.
   */
  collectionId: string | null;
  /** Where this request's `runtime` response variables are kept (`useRuntimeVariablesStore`). */
  runtimeKey: string;
}

/**
 * Values safe for the renderer plus opaque desktop-only SecretRef handles.
 * `tabId` names the sending tab; omitted, it is the active tab (read once, now).
 */
export function buildActiveRequestVariableResolution(tabId?: string): RequestVariableResolution {
  const requestState = useRequestStore.getState();
  const tab =
    tabId === undefined
      ? requestState.getActiveTab()
      : requestState.tabs.find((t) => t.id === tabId);
  return buildSavedRequestVariableResolution(tabScopeItemId(tab));
}

/**
 * {@link buildActiveRequestVariableResolution} for a saved request named by its
 * collection item id (`undefined` for an unsaved request): its collection,
 * ancestor folders, and only the environments that apply to that collection.
 * For send paths that are not a tab (AI Lab agent tools).
 */
export function buildSavedRequestVariableResolution(
  savedRequestId: string | undefined
): RequestVariableResolution {
  const collectionOwner = savedRequestId
    ? useCollectionStore.getState().getCollectionByItemId(savedRequestId)
    : undefined;
  const collectionRecord = collectionOwner?.variables;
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
  const runtimeKey = runtimeVariablesKey(
    collectionOwner?.id,
    useEnvironmentStore.getState().activeEnvironmentId
  );
  const runtime = useRuntimeVariablesStore.getState().byScope[runtimeKey];
  const values = buildValueMap({
    globals,
    baseEnvironment: baseEnvironment?.variables,
    subEnvironment: subEnvironment?.variables,
    collection: collectionRecord,
    folders,
    runtime,
  });
  const environmentValues = environmentScriptValues(
    baseEnvironment?.variables,
    subEnvironment?.variables
  );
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
  // A runtime value wins over a handle or secret of the same name, and stays a
  // secret: it is what that variable now holds.
  for (const [key, value] of Object.entries(runtime ?? {})) {
    if (secretVariables[key]) secretNames.add(key);
    delete secretVariables[key];
    values[key] = value;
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
    collectionId: collectionOwner?.id ?? null,
    runtimeKey,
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
  const { values, secretVariables, sendSecretNames, collectionId } =
    buildActiveRequestVariableResolution();
  // Pinned now: the resolver outlives this call (a stream sends later frames).
  const storePass = collectionScopedResolver(collectionId);
  return (text) =>
    resolveRequestScopeText(
      text,
      {
        values,
        secretVariables,
        secretNames: sendSecretNames,
        resolveVariables: storePass,
      },
      field
    );
}
