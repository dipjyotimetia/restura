import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { JSON_SCHEMA, load } from 'js-yaml';
import { selectedOcVariant } from '../../../../shared/opencollection/spec-body';
import { isRecord, ROOT_FILENAMES } from '../util/oc';

/** What a request takes from its folders and collection when it is sent. */
export interface RequestContext {
  vars: Record<string, string>;
  /** Auth of the nearest folder (else the collection) that has one. */
  inheritedAuth?: unknown;
}

const FOLDER_META = '_folder.yaml';

function readYaml(path: string): unknown {
  try {
    return load(readFileSync(path, 'utf8'), { schema: JSON_SCHEMA });
  } catch {
    return undefined;
  }
}

/** An auth block that is actually set: `none`, `inherit` and no block all inherit. */
export function isConfiguredOcAuth(auth: unknown): boolean {
  return isRecord(auth) && typeof auth.type === 'string' && auth.type !== 'none';
}

/** Enabled variables with a value on disk; secret ones have none. */
function variableValues(list: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(list)) return out;
  for (const variable of list) {
    if (!isRecord(variable) || typeof variable.name !== 'string') continue;
    if (variable.secret === true || variable.disabled === true) continue;
    const chosen = selectedOcVariant(variable.value, 'value');
    const value = isRecord(chosen) ? chosen.data : chosen;
    if (['string', 'number', 'boolean'].includes(typeof value)) out[variable.name] = String(value);
  }
  return out;
}

/** The collection's default environment is its first, as in the app and the CLI. */
function collectionVariables(root: unknown): Record<string, string> {
  const config = isRecord(root) ? root.config : undefined;
  const envs = isRecord(config) && Array.isArray(config.environments) ? config.environments : [];
  const chosen: unknown = envs[0];
  return isRecord(chosen) ? variableValues(chosen.variables) : {};
}

/**
 * Gather what the app and the CLI would apply to the request in `filePath`.
 * Precedence is the CLI's: env file, then collection, then folders, inner last.
 */
export function loadRequestContext(
  filePath: string,
  root: string,
  envVars: Record<string, string> = {}
): RequestContext {
  const rootFile = ROOT_FILENAMES.map((f) => join(root, f)).find((p) => existsSync(p));
  const rootDoc = rootFile ? readYaml(rootFile) : undefined;
  const depth = relative(root, dirname(filePath)).split(/[\\/]/).filter(Boolean);
  const folders = depth.map((_, i) => readYaml(join(root, ...depth.slice(0, i + 1), FOLDER_META)));

  let vars = { ...envVars, ...collectionVariables(rootDoc) };
  let inheritedAuth: unknown;
  for (const doc of [rootDoc, ...folders]) {
    const defaults = isRecord(doc) && isRecord(doc.request) ? doc.request : undefined;
    if (!defaults) continue;
    if (doc !== rootDoc) vars = { ...vars, ...variableValues(defaults.variables) };
    if (isConfiguredOcAuth(defaults.auth)) inheritedAuth = defaults.auth;
  }
  return { vars, ...(inheritedAuth !== undefined ? { inheritedAuth } : {}) };
}
