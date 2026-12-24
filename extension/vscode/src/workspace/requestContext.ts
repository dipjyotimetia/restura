import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { selectedOcVariant } from '../../../../shared/opencollection/spec-body';
import { isRecord, ROOT_FILENAMES } from '../util/oc';
import { environmentChain, readYaml } from './environments';

/** What a request takes from its folders and collection when it is sent. */
export interface RequestContext {
  vars: Record<string, string>;
  /** Auth of the nearest folder (else the collection) that has one. */
  inheritedAuth?: unknown;
}

const FOLDER_META = '_folder.yaml';

/**
 * An auth block that says something: a type, or `none` for no auth at all.
 * Only `inherit`, a blank and no block take the auth above.
 */
export function isOwnOcAuth(auth: unknown): boolean {
  return isRecord(auth) && typeof auth.type === 'string' && auth.type !== '';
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

function collectionVariables(root: unknown, environment?: string): Record<string, string> {
  const chain = environmentChain(root, environment);
  return Object.assign({}, ...chain.map((env) => variableValues(env.variables)));
}

/**
 * Gather what the app and the CLI would apply to the request in `filePath`.
 * Precedence is the CLI's: env file, then collection, then folders, inner last.
 * `environment` names the collection environment to use in place of the first.
 */
export function loadRequestContext(
  filePath: string,
  root: string,
  envVars: Record<string, string> = {},
  environment?: string
): RequestContext {
  const rootFile = ROOT_FILENAMES.map((f) => join(root, f)).find((p) => existsSync(p));
  const rootDoc = rootFile ? readYaml(rootFile) : undefined;
  const depth = relative(root, dirname(filePath)).split(/[\\/]/).filter(Boolean);
  const folders = depth.map((_, i) => readYaml(join(root, ...depth.slice(0, i + 1), FOLDER_META)));

  let vars = { ...envVars, ...collectionVariables(rootDoc, environment) };
  let inheritedAuth: unknown;
  for (const doc of [rootDoc, ...folders]) {
    const defaults = isRecord(doc) && isRecord(doc.request) ? doc.request : undefined;
    if (!defaults) continue;
    if (doc !== rootDoc) vars = { ...vars, ...variableValues(defaults.variables) };
    if (isOwnOcAuth(defaults.auth)) inheritedAuth = defaults.auth;
  }
  return { vars, ...(inheritedAuth !== undefined ? { inheritedAuth } : {}) };
}
