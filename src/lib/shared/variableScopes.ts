/**
 * Single source of truth for merging the variable scopes a `{{var}}` reference
 * can resolve against. One set of inputs yields two derived outputs:
 *
 *  - `buildValueMap`  — the merged key→value map used for SUBSTITUTION at send time.
 *  - `buildKnownNames` — the set of names the VALIDATOR treats as "resolved".
 *
 * They are kept separate on purpose. Script-set keys (parsed statically from a
 * pre-request script) and `$dynamic` helpers legitimately resolve at runtime but
 * have no static value, so they belong in the known-names set only — putting them
 * in the value map would substitute empty/garbage. Conversely, only ENABLED
 * key-value entries count in either output, matching what the resolvers actually
 * substitute.
 *
 * Precedence (lowest → highest, later wins on key collision): globals < base
 * environment < selected sub-environment < collection < ancestor folders <
 * runtime (response variables kept for the session) < data row, with script mutations applied on top at the send site.
 * This mirrors Restura's existing collection-runner / CLI order (collection
 * overrides env); it is intentionally not strict Postman order.
 */
import type { KeyValue } from '@/types/common';

export interface ScopeInputs {
  /** Active-environment variables. */
  env?: KeyValue[] | undefined;
  /** Root environment variables. `env` remains for flat persisted data. */
  baseEnvironment?: KeyValue[] | undefined;
  /** Variables from the selected child environment. */
  subEnvironment?: KeyValue[] | undefined;
  /** Workspace-wide globals (`useGlobalsStore.vars`). */
  globals?: Record<string, string> | undefined;
  /** Variables from the collection the request belongs to. */
  collection?: KeyValue[] | undefined;
  /** Folder variables from outermost ancestor to the request's direct parent. */
  folders?: ReadonlyArray<KeyValue[] | undefined> | undefined;
  /** Values `runtime` response variables set earlier this session (`useRuntimeVariablesStore`). */
  runtime?: Record<string, string> | undefined;
  /** Data-row variables (collection-runner iterations). */
  dataRow?: Record<string, string> | undefined;
  /** Literal keys statically parsed from a pre-request script (names only). */
  scriptSetKeys?: string[] | undefined;
}

export type VariableProvenance =
  | 'global'
  | 'base-environment'
  | 'sub-environment'
  | 'collection'
  | 'folder'
  | 'runtime'
  | 'data-row';

export interface ScopedVariableResolution {
  values: Record<string, string>;
  provenance: Record<string, VariableProvenance>;
}

/** Enabled rows flagged secret, plaintext or SecretRef-backed, by trimmed name. */
export function secretVariableNames(
  ...scopes: ReadonlyArray<ReadonlyArray<KeyValue & { secretRef?: unknown }> | undefined>
): string[] {
  const names = new Set<string>();
  for (const rows of scopes) {
    for (const row of rows ?? []) {
      const key = row.key?.trim();
      if (row.enabled && key && (row.secret === true || row.secretRef !== undefined)) {
        names.add(key);
      }
    }
  }
  return [...names];
}

/**
 * The environment's own values as `pm.environment` reads them (no globals,
 * collection or folder values): base then sub-environment, with SecretRef-backed
 * rows left out (the renderer never holds their plaintext, ADR-0007). A later
 * row replaces an earlier one either way. Shared by the interactive send and the
 * collection runner so both scripts see the same map.
 */
export function environmentScriptValues(
  baseEnvironment: ReadonlyArray<KeyValue & { secretRef?: unknown }> | undefined,
  subEnvironment: ReadonlyArray<KeyValue & { secretRef?: unknown }> | undefined
): Record<string, string> {
  const values = buildValueMap({
    baseEnvironment: baseEnvironment as KeyValue[] | undefined,
    subEnvironment: subEnvironment as KeyValue[] | undefined,
  });
  for (const variable of [...(baseEnvironment ?? []), ...(subEnvironment ?? [])]) {
    const key = variable.key?.trim();
    if (!variable.enabled || !key) continue;
    if (variable.secretRef !== undefined) delete values[key];
    else values[key] = variable.value;
  }
  return values;
}

function enabledEntries(vars: KeyValue[] | undefined): [string, string][] {
  if (!vars) return [];
  return vars.filter((v) => v.enabled && v.key).map((v) => [v.key, v.value]);
}

/**
 * Merged value map for substitution. Precedence: globals < env < collection <
 * dataRow. Script-set keys and dynamic helpers are NOT included (no static value).
 */
export function buildValueMap(inputs: ScopeInputs): Record<string, string> {
  return buildScopedVariableResolution(inputs).values;
}

/**
 * Resolve values and their winning source together. Consumers can use the
 * values for substitution and the provenance map for inspector/autocomplete
 * UI without attempting to reconstruct precedence independently.
 */
export function buildScopedVariableResolution(inputs: ScopeInputs): ScopedVariableResolution {
  const values: Record<string, string> = {};
  const provenance: Record<string, VariableProvenance> = {};
  const assign = (entries: Iterable<[string, string]>, source: VariableProvenance) => {
    for (const [rawKey, value] of entries) {
      // Trimmed like a token name, so `' k '` and `k` are one slot. Assigning keeps
      // a key's first position when a later scope overrides it, and the send path
      // walks this map in insertion order, so that order must not shift.
      const key = rawKey.trim();
      if (!key) continue;
      values[key] = value;
      provenance[key] = source;
    }
  };

  assign(Object.entries(inputs.globals ?? {}), 'global');
  // `env` is the backward-compatible flat environment input. A hierarchical
  // caller supplies baseEnvironment and (optionally) subEnvironment instead.
  assign(enabledEntries(inputs.baseEnvironment ?? inputs.env), 'base-environment');
  assign(enabledEntries(inputs.subEnvironment), 'sub-environment');
  assign(enabledEntries(inputs.collection), 'collection');
  for (const folder of inputs.folders ?? []) assign(enabledEntries(folder), 'folder');
  assign(Object.entries(inputs.runtime ?? {}), 'runtime');
  assign(Object.entries(inputs.dataRow ?? {}), 'data-row');
  return { values, provenance };
}

/**
 * Union of every name that can resolve: enabled env/collection keys, global keys,
 * data-row keys, and statically-parsed script-set keys. Values are irrelevant here.
 * (`$dynamic` helpers are handled separately by the validator.)
 */
export function buildKnownNames(inputs: ScopeInputs): Set<string> {
  const names = new Set<string>();
  // Trimmed like a token name: a `' k '` row answers to `{{k}}`.
  const add = (name: string) => names.add(name.trim());
  for (const [k] of enabledEntries(inputs.baseEnvironment ?? inputs.env)) add(k);
  for (const [k] of enabledEntries(inputs.subEnvironment)) add(k);
  for (const [k] of enabledEntries(inputs.collection)) add(k);
  for (const folder of inputs.folders ?? []) {
    for (const [k] of enabledEntries(folder)) add(k);
  }
  for (const k of Object.keys(inputs.globals ?? {})) add(k);
  for (const k of Object.keys(inputs.runtime ?? {})) add(k);
  for (const k of Object.keys(inputs.dataRow ?? {})) add(k);
  for (const k of inputs.scriptSetKeys ?? []) add(k);
  return names;
}

export interface VariableDetail {
  name: string;
  /** Resolved value; absent for secret handles and script-set keys (no static value). */
  value?: string;
  source: VariableProvenance | 'script';
  /** Marked secret (or a desktop secret handle) — UI must mask the value. */
  secret: boolean;
}

/**
 * Every name a reference can resolve to, with its winning value, scope and
 * secret flag — for hover cards and autocomplete. Uses the same precedence as
 * `buildScopedVariableResolution` so the UI never disagrees with the send path.
 */
export function describeVariables(inputs: ScopeInputs): VariableDetail[] {
  const { values, provenance } = buildScopedVariableResolution(inputs);
  const secret: Record<string, boolean> = {};
  const handleOnly = new Set<string>();
  for (const key of Object.keys(inputs.globals ?? {})) secret[key.trim()] = false;
  const scopes = [
    inputs.baseEnvironment ?? inputs.env,
    inputs.subEnvironment,
    inputs.collection,
    ...(inputs.folders ?? []),
  ];
  for (const scope of scopes) {
    for (const variable of scope ?? []) {
      const key = variable.key?.trim();
      if (!variable.enabled || !key) continue;
      const hasHandle = 'secretRef' in variable && variable.secretRef !== undefined;
      secret[key] = variable.secret === true || hasHandle;
      if (hasHandle) handleOnly.add(key);
      else handleOnly.delete(key);
    }
  }
  for (const rawKey of Object.keys(inputs.runtime ?? {})) {
    const key = rawKey.trim();
    // Usually a token from a response, so its value stays masked.
    secret[key] = true;
    handleOnly.delete(key);
  }
  for (const rawKey of Object.keys(inputs.dataRow ?? {})) {
    const key = rawKey.trim();
    secret[key] = false;
    handleOnly.delete(key);
  }

  const details: VariableDetail[] = Object.keys(values).map((name) => ({
    name,
    ...(handleOnly.has(name) ? {} : { value: values[name] as string }),
    source: provenance[name] as VariableProvenance,
    secret: secret[name] ?? false,
  }));
  for (const name of inputs.scriptSetKeys ?? []) {
    if (!Object.hasOwn(values, name)) details.push({ name, source: 'script', secret: false });
  }
  return details.sort((a, b) => a.name.localeCompare(b.name));
}

const SOURCE_LABELS: Record<VariableDetail['source'], string> = {
  global: 'Global',
  'base-environment': 'Environment',
  'sub-environment': 'Sub-environment',
  collection: 'Collection',
  folder: 'Folder',
  runtime: 'Response variable',
  'data-row': 'Data row',
  script: 'Pre-request script',
};

export function variableSourceLabel(source: VariableDetail['source']): string {
  return SOURCE_LABELS[source];
}
