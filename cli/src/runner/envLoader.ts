import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import * as yaml from 'js-yaml';

export interface EnvLoadOptions {
  /** When true, `${VAR}` placeholders in values resolve from `process.env`. */
  expandEnvVars?: boolean;
  /** Told each name that expanded to '', in place of the stderr warning. */
  onUnset?: (name: string) => void;
}

/**
 * Load environment variables from a JSON or YAML file.
 *
 * Two shapes are accepted:
 *   - a flat object of `{ key: value }` pairs (non-string values are skipped);
 *   - a Postman environment or globals export (`*.postman_environment.json`,
 *     `*.postman_globals.json`: `{ values: [{ key, value, enabled }] }`), so a
 *     Newman `-e` / `-g` file works unchanged. Disabled rows are skipped and
 *     scalar values are stringified; a `secret` row's value is used as-is.
 *
 * When `expandEnvVars` is set, `${VAR}` references in values are resolved from
 * `process.env`, so secrets can come from CI env vars instead of being
 * committed to the env file. An unset variable expands to an empty string
 * and is named once in a stderr warning.
 */
export async function loadEnv(
  filePath: string,
  options: EnvLoadOptions = {}
): Promise<Record<string, string>> {
  // A UTF-8 BOM (Windows editors, Postman exports saved by some tools) is not
  // JSON whitespace: JSON.parse would refuse the file.
  const text = (await readFile(filePath, 'utf-8')).replace(/^\uFEFF/, '');
  const ext = extname(filePath).toLowerCase();
  let parsed: unknown;
  // YAML types unquoted scalars (`01234` → 1234, `1.0` → 1, `0x10` → 16), and
  // `String(number)` would then send a different value from the one in the
  // file. The failsafe load keeps every scalar as its source text; it is used
  // for each number the typed load produced (booleans keep their `true` /
  // `false` form, nulls are still skipped). A file the failsafe schema cannot
  // read (an explicit `!!int` tag) falls back to the typed value.
  let sourceText: Record<string, unknown> | undefined;
  if (ext === '.yaml' || ext === '.yml') {
    parsed = yaml.load(text);
    try {
      const raw = yaml.load(text, { schema: yaml.FAILSAFE_SCHEMA });
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        sourceText = raw as Record<string, unknown>;
      }
    } catch {
      sourceText = undefined;
    }
  } else {
    parsed = JSON.parse(text);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `Env file must be an object of key→value pairs (got ${
        Array.isArray(parsed) ? 'array' : typeof parsed
      })`
    );
  }
  const postman = isPostmanVariableExport(parsed) ? parsed : undefined;
  const isPostman = postman !== undefined;
  const entries = postman
    ? postmanEntries(postman.values)
    : Object.entries(parsed as Record<string, unknown>);
  const out: Record<string, string> = {};
  const unset = new Set<string>();
  for (const [k, raw] of entries) {
    // Numbers and booleans become their string form (as in the Postman path);
    // objects, arrays and null have no single value and are skipped.
    const source = !isPostman && sourceText ? sourceText[k] : undefined;
    const v =
      typeof raw === 'number'
        ? typeof source === 'string'
          ? source
          : String(raw)
        : typeof raw === 'boolean'
          ? String(raw)
          : raw;
    if (typeof v !== 'string') continue;
    out[k] = options.expandEnvVars ? expandEnvVars(v, unset) : v;
  }
  // Expanding an unset variable to '' is kept (exit codes unchanged), but never
  // silently: a missing CI secret is named once on stderr.
  for (const name of unset) {
    if (options.onUnset) {
      options.onUnset(name);
      continue;
    }
    process.stderr.write(
      `[restura] WARNING: \${${name}} is not set in the environment; it expanded to an empty string.\n`
    );
  }
  return out;
}

/**
 * A Postman environment / globals export. `values` must be an array, and the
 * export carries `_postman_variable_scope` (or at least an `id` / `name`
 * beside `values`), so a flat env that merely has a `values` key is not
 * mistaken for one.
 */
function isPostmanVariableExport(v: object): v is { values: unknown[] } {
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.values)) return false;
  if (o._postman_variable_scope === 'environment' || o._postman_variable_scope === 'globals') {
    return true;
  }
  return typeof o.name === 'string' || typeof o.id === 'string';
}

function postmanEntries(values: unknown[]): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const row of values) {
    if (!row || typeof row !== 'object') continue;
    const { key, value, enabled } = row as { key?: unknown; value?: unknown; enabled?: unknown };
    if (typeof key !== 'string' || key === '' || enabled === false) continue;
    if (typeof value === 'string') out.push([key, value]);
    else if (typeof value === 'number' || typeof value === 'boolean') {
      out.push([key, String(value)]);
    } else if (value === undefined || value === null) out.push([key, '']);
  }
  return out;
}

const ENV_VAR = /\$\{([A-Z_][A-Z0-9_]*)\}/gi;

/** The names that `expandEnvVars` would read. */
export function envVarNames(values: Iterable<string>): string[] {
  const names = [...values].flatMap((v) => [...v.matchAll(ENV_VAR)].map((m) => m[1] ?? ''));
  return [...new Set(names)];
}

/** Expand `${VAR}` from `process.env`; an unset name expands to '' and is added to `unset`. */
export function expandEnvVars(value: string, unset: Set<string>): string {
  return value.replace(ENV_VAR, (_match, name: string) => {
    const resolved = process.env[name];
    if (resolved === undefined) unset.add(name);
    return resolved ?? '';
  });
}
