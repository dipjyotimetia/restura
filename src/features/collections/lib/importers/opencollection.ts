import { kvListToInternal } from '@shared/opencollection/key-value';
import { v4 as uuid } from 'uuid';
import {
  assertBoundedDocument,
  getAndResetUnrecognizedBodyCount,
  getAndResetUnrecognizedScripts,
  getAndResetUnsupportedMethods,
  type OpenCollection,
  ocToInternal,
  ocVariableToKeyValue,
  openCollectionSchema,
} from '@/lib/opencollection';
import { formatZodIssues } from '@/lib/shared/validations';
import type { Collection, CollectionItem, Environment, KeyValue } from '@/types';
import { mergeInheritedHeaders } from './hoppscotch';
import { withoutEnvironmentParentCycles } from './environmentTree';
import type { ImportResult, ImportWarning } from './types';

/**
 * Import an OpenCollection v1.0.0 document (already parsed from YAML or JSON)
 * and convert it into a Restura internal Collection.
 *
 * Accepts the bundled-file form (single document with all items inline).
 * Directory-layout import is provided through the Electron file picker via
 * `loadCollectionFromDir` — this entry point handles the in-memory case used
 * by the renderer's drop-zone uploader.
 */
export function importOpenCollection(data: unknown): ImportResult {
  // Guard depth before the recursive schema validates the tree (see schemas.ts).
  assertBoundedDocument(data);
  const result = openCollectionSchema.safeParse(data);
  if (!result.success) {
    throw new Error(`Invalid OpenCollection document: ${formatZodIssues(result.error)}`);
  }
  const oc = result.data;
  const collection = ocToInternal(oc);
  applyDefaultHeaders(collection, collection.items, []);
  const environments = extractAdditionalEnvironments(oc, collection.id);
  applyPrivateVariables(collection, environments, oc);

  const warnings: ImportWarning[] = [];
  const bodyCount = getAndResetUnrecognizedBodyCount();
  if (bodyCount > 0) {
    warnings.push({ kind: 'unrecognized-body', requestName: `(${bodyCount} requests)` });
  }
  for (const s of getAndResetUnrecognizedScripts()) {
    warnings.push({
      kind: 'unrecognized-script-type',
      scriptType: s.type,
      requestName: s.requestName,
    });
  }

  for (const m of getAndResetUnsupportedMethods()) {
    warnings.push({ kind: 'unsupported-method', method: m.method, requestName: m.requestName });
  }

  return { collection, environments, warnings };
}

/**
 * Headers in a collection's or folder's `request` defaults (Bruno writes them) go
 * out with every HTTP request below. Restura has no folder headers, so they are
 * put on the requests, as the `.bru` importer does.
 */
function applyDefaultHeaders(
  node: Collection | CollectionItem,
  items: CollectionItem[],
  parent: KeyValue[]
): void {
  const { _oc } = node as { _oc?: { request?: { headers?: unknown } | null } };
  const defaults = _oc?.request;
  const headers = mergeInheritedHeaders(
    parent,
    kvListToInternal(defaults?.headers).filter((h) => h.enabled)
  );
  for (const item of items) {
    if (item.items) applyDefaultHeaders(item, item.items, headers);
    if (headers.length > 0 && item.request?.type === 'http') {
      item.request.headers = mergeInheritedHeaders(headers, item.request.headers);
    }
  }
}

/**
 * Extract environments beyond the first (the first env's variables are
 * already merged into Collection.variables for back-compat). Each becomes
 * a standalone Environment record the caller pushes to useEnvironmentStore.
 */
function extractAdditionalEnvironments(oc: OpenCollection, collectionId: string): Environment[] {
  const envs = oc.config?.environments ?? [];
  if (envs.length <= 1) return [];
  const rest = envs.slice(1);
  // One id per environment, not per name: two environments with the same name
  // stay two records. `extends` names the first OTHER environment so called.
  const ids = rest.map(() => uuid());
  const parentIdOf = (index: number, name: string | undefined): string | undefined => {
    if (typeof name !== 'string') return undefined;
    const parent = rest.findIndex((env, i) => i !== index && env.name === name);
    return parent === -1 ? undefined : ids[parent];
  };
  const environments = rest.map((env, index): Environment => {
    const parentId = parentIdOf(index, env.extends);
    return {
      id: ids[index]!,
      name: env.name,
      collectionId,
      ...(parentId ? { parentId } : {}),
      // Shared mapper keeps every variable and preserves secret vars value-less
      // (a presence check like `'secret' in v` would wrongly drop `secret:false`).
      variables: (env.variables ?? []).map(ocVariableToKeyValue),
    };
  });
  // A loop through `extends` (A ↔ B) would leave environments that can never be deleted.
  return withoutEnvironmentParentCycles(environments);
}

function applyPrivateVariables(
  collection: Collection,
  environments: Environment[],
  oc: OpenCollection
): void {
  const entries = (oc.extensions as Record<string, unknown> | undefined)?.[
    'x-restura-private-variables'
  ];
  if (!Array.isArray(entries)) return;
  const byName = new Map(environments.map((environment) => [environment.name, environment]));
  for (const entry of entries) {
    const value = entry as { environment?: unknown; names?: unknown };
    if (typeof value.environment !== 'string' || !Array.isArray(value.names)) continue;
    if (value.environment === 'default') collection.variables ??= [];
    const target =
      value.environment === 'default'
        ? collection.variables
        : byName.get(value.environment)?.variables;
    if (!target) continue;
    for (const name of value.names) {
      if (typeof name !== 'string' || target.some((variable) => variable.key === name)) continue;
      target.push({ id: uuid(), key: name, value: '', enabled: true, private: true });
    }
  }
}
