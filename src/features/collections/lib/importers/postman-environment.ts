import { v4 as uuid } from 'uuid';
import type { Environment, KeyValue } from '@/types';
import type { ImportWarning } from './types';

/**
 * The shape of a Postman exported environment file (`*.postman_environment.json`).
 * These files are distinct from collection exports — they only carry env vars.
 */
interface PostmanEnvFile {
  id?: string;
  name: string;
  // Untrusted JSON: Postman writes numbers/booleans as-is.
  values: Array<{ key?: unknown; value?: unknown; enabled?: boolean; type?: string }>;
  _postman_variable_scope?: 'environment' | 'globals';
  _postman_exported_at?: string;
  _postman_exported_using?: string;
}

function hasVariableScope(data: unknown, scope: 'environment' | 'globals'): boolean {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  return d._postman_variable_scope === scope && Array.isArray(d.values);
}

/**
 * Returns true when `data` looks like a Postman environment file.
 * The discriminator is `_postman_variable_scope === 'environment'`.
 */
export function isPostmanEnvironment(data: unknown): boolean {
  return hasVariableScope(data, 'environment');
}

/** Returns true when `data` looks like a Postman globals export (same shape, other scope). */
export function isPostmanGlobals(data: unknown): boolean {
  return hasVariableScope(data, 'globals');
}

/** Options shared by the environment-file importers (Postman, Hoppscotch). */
export interface EnvironmentImportOptions {
  /**
   * Keep the plaintext value of secret-typed variables. Defaults to `false`
   * (the safe behaviour): secret values are dropped and one re-enter warning
   * is emitted per key. The caller decides per platform: desktop keeps them
   * the way a hand-typed secret env var is kept, web drops them (#1231).
   */
  keepSecretValues?: boolean;
}

export interface EnvironmentImportResult {
  environment: Environment;
  /** One `secret-variable` warning per dropped secret. Never carries a value. */
  warnings: ImportWarning[];
  /** Keys to re-enter: secret variables imported without their value (empty when kept). */
  droppedSecretKeys: string[];
  /** `globals`: the variables belong in Globals, not in an environment of their own. */
  scope?: 'globals';
}

const SECRET_DROPPED_DETAIL = 'Secret variable imported without a value; re-enter it';

/**
 * Apply the secret-value policy to freshly mapped env vars. Shared by the
 * Postman and Hoppscotch environment importers so the two cannot drift.
 */
export function applyEnvironmentSecretPolicy(
  environment: Environment,
  options: EnvironmentImportOptions = {}
): EnvironmentImportResult {
  if (options.keepSecretValues === true) {
    return { environment, warnings: [], droppedSecretKeys: [] };
  }
  const warnings: ImportWarning[] = [];
  const droppedSecretKeys: string[] = [];
  const variables = environment.variables.map((v): KeyValue => {
    if (!v.secret) return v;
    droppedSecretKeys.push(v.key);
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'secret-variable',
      requestName: environment.name,
      detail: `${SECRET_DROPPED_DETAIL}: ${v.key}`,
    });
    return { ...v, value: '' };
  });
  return { environment: { ...environment, variables }, warnings, droppedSecretKeys };
}

/**
 * Convert a parsed Postman environment file into a Restura Environment.
 * Variables marked `type === 'secret'` are flagged with `secret: true` so
 * the UI can mask them; their values are dropped unless
 * `options.keepSecretValues` is set. `enabled` defaults to true when absent
 * (Postman's default behavior).
 */
export function importPostmanEnvironmentDetailed(
  data: unknown,
  options: EnvironmentImportOptions = {}
): EnvironmentImportResult {
  if (!isPostmanEnvironment(data)) {
    throw new Error(
      'Not a Postman environment file (missing _postman_variable_scope = "environment")'
    );
  }
  return mapVariableFile(data as PostmanEnvFile, options);
}

const SECRET_GLOBAL_DETAIL =
  'Secret variable not imported, because Globals has no secret values; add it to an environment instead';
const DISABLED_GLOBAL_DETAIL = 'Disabled variable not imported, because Globals has no off switch';

/**
 * Convert a Postman globals export into variables for Restura's Globals, which
 * hold plain enabled values only: a secret or disabled variable is left out and
 * reported on every platform, so it neither shows as plain text nor blanks an
 * existing global.
 */
export function importPostmanGlobals(data: unknown): EnvironmentImportResult {
  if (!isPostmanGlobals(data)) throw new Error('Not a Postman globals file');
  const file = { ...(data as PostmanEnvFile), name: 'Globals' };
  const { environment } = mapVariableFile(file, { keepSecretValues: true });
  const named = environment.variables.filter((v) => v.key.trim() !== '');
  const leftOut = (construct: string, detail: string, rows: KeyValue[]): ImportWarning[] =>
    rows.map((v) => ({
      kind: 'unmodelled-construct',
      construct,
      requestName: file.name,
      detail: `${detail}: ${v.key}`,
    }));
  return {
    scope: 'globals',
    environment: { ...environment, variables: named.filter((v) => v.enabled && !v.secret) },
    droppedSecretKeys: [],
    warnings: [
      ...leftOut(
        'secret-variable',
        SECRET_GLOBAL_DETAIL,
        named.filter((v) => v.secret)
      ),
      ...leftOut(
        'disabled-global',
        DISABLED_GLOBAL_DETAIL,
        named.filter((v) => !v.enabled && !v.secret)
      ),
    ],
  };
}

function mapVariableFile(
  env: PostmanEnvFile,
  options: EnvironmentImportOptions
): EnvironmentImportResult {
  return applyEnvironmentSecretPolicy(
    {
      id: uuid(),
      name: env.name,
      variables: env.values.map(
        (v): KeyValue => ({
          id: uuid(),
          // Postman exports can carry numeric/boolean values; KeyValue is
          // string-only (keyValueSchema), so coerce like the collection parser.
          key: String(v.key ?? ''),
          value: String(v.value ?? ''),
          enabled: v.enabled !== false,
          ...(v.type === 'secret' ? { secret: true } : {}),
        })
      ),
    },
    options
  );
}

/** {@link importPostmanEnvironmentDetailed} without the warnings. */
export function importPostmanEnvironment(
  data: unknown,
  options: EnvironmentImportOptions = {}
): Environment {
  return importPostmanEnvironmentDetailed(data, options).environment;
}
