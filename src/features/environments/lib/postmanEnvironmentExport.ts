import { redactVariableValue } from '@shared/collections/postman/text-redaction';
import { v4 as uuid } from 'uuid';
import type { Environment, ScopedVariable } from '@/types';

/**
 * Environment and globals export as Postman variable files (#916 remainder).
 * `*.postman_environment.json` round-trips through the Postman environment
 * importer and runs with `restura run -e`; `*.postman_globals.json` runs with
 * `restura run -g` (and imports into Postman).
 *
 * Secrets follow the collection export rule: redacted unless the user opts
 * in. A keychain-backed variable (`secretRef`, desktop) exports empty either
 * way, because its plaintext never enters the renderer (ADR-0007). Private
 * variables stay local and are left out.
 */

export interface PostmanVariableRow {
  key: string;
  value: string;
  type: 'default' | 'secret';
  enabled: boolean;
}

export interface PostmanVariableFile {
  id: string;
  name: string;
  values: PostmanVariableRow[];
  _postman_variable_scope: 'environment' | 'globals';
  _postman_exported_at: string;
  _postman_exported_using: string;
}

export interface VariableExportResult {
  file: PostmanVariableFile;
  /** Keys of keychain-backed variables, exported with an empty value. */
  emptyHandleKeys: string[];
  /** Keys of private variables, left out of the file. */
  privateKeys: string[];
}

export interface VariableExportOptions {
  includeSecrets: boolean;
  /** Test seam for `_postman_exported_at`. */
  now?: Date;
}

const EXPORTED_USING = 'Restura';

/**
 * The rows an environment exports: a sub-environment's file carries its
 * base's rows with its own on top (an enabled row overrides by key), the way
 * the app resolves it, so the file runs the same without the base.
 */
export function environmentExportRows(
  environment: Environment,
  environments: readonly Environment[]
): ScopedVariable[] {
  const base = environment.parentId
    ? environments.find(
        (e) => e.id === environment.parentId && e.collectionId === environment.collectionId
      )
    : undefined;
  const rows = new Map<string, ScopedVariable>();
  for (const variable of [...(base?.variables ?? []), ...environment.variables]) {
    const key = variable.key?.trim();
    if (!key) continue;
    const existing = rows.get(key);
    // A disabled override never hides an enabled base row (as at send time).
    if (existing?.enabled && !variable.enabled) continue;
    rows.set(key, { ...variable, key });
  }
  return [...rows.values()];
}

/** The value a row exports when secrets are not included. */
function redactedValue(variable: ScopedVariable): string {
  if (variable.secretRef) return '';
  if (variable.secret) return '';
  return redactVariableValue(variable.key, variable.value);
}

/**
 * How many plaintext credentials the file would carry if secrets were
 * included: the count the export dialog shows. Keychain-backed and private
 * variables never count (they are never written).
 */
export function countVariableExportSecrets(rows: readonly ScopedVariable[]): number {
  return rows.filter(
    (v) => !v.private && !v.secretRef && v.value !== '' && redactedValue(v) !== v.value
  ).length;
}

function toRows(rows: readonly ScopedVariable[], includeSecrets: boolean) {
  const values: PostmanVariableRow[] = [];
  const emptyHandleKeys: string[] = [];
  const privateKeys: string[] = [];
  for (const variable of rows) {
    if (variable.private) {
      privateKeys.push(variable.key);
      continue;
    }
    if (variable.secretRef) emptyHandleKeys.push(variable.key);
    values.push({
      key: variable.key,
      value: variable.secretRef ? '' : includeSecrets ? variable.value : redactedValue(variable),
      type: variable.secret || variable.secretRef ? 'secret' : 'default',
      enabled: variable.enabled,
    });
  }
  return { values, emptyHandleKeys, privateKeys };
}

function file(
  name: string,
  scope: PostmanVariableFile['_postman_variable_scope'],
  values: PostmanVariableRow[],
  now: Date
): PostmanVariableFile {
  return {
    id: uuid(),
    name,
    values,
    _postman_variable_scope: scope,
    _postman_exported_at: now.toISOString(),
    _postman_exported_using: EXPORTED_USING,
  };
}

/** One environment (with its base, for a sub-environment) as a Postman environment file. */
export function exportPostmanEnvironment(
  environment: Environment,
  environments: readonly Environment[],
  options: VariableExportOptions
): VariableExportResult {
  const { values, ...rest } = toRows(
    environmentExportRows(environment, environments),
    options.includeSecrets
  );
  return {
    file: file(environment.name, 'environment', values, options.now ?? new Date()),
    ...rest,
  };
}

/** Workspace globals (a plain key → value map) as a Postman globals file. */
export function globalsExportRows(vars: Record<string, string>): ScopedVariable[] {
  return Object.entries(vars).map(([key, value]) => ({ id: key, key, value, enabled: true }));
}

export function exportPostmanGlobals(
  vars: Record<string, string>,
  options: VariableExportOptions
): VariableExportResult {
  const { values, ...rest } = toRows(globalsExportRows(vars), options.includeSecrets);
  return { file: file('Globals', 'globals', values, options.now ?? new Date()), ...rest };
}

/** A safe download name: `<name>.postman_environment.json`. */
export function postmanVariableFileName(
  name: string,
  scope: PostmanVariableFile['_postman_variable_scope']
): string {
  const stem = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'environment';
  return `${stem}.postman_${scope}.json`;
}
