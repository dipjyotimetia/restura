import { existsSync } from 'node:fs';
import { maskText } from '@shared/secrets/mask-values';
import type { Command } from 'commander';
import type { SchemaDriftMode } from '../runner/executors/grpc-drift.js';
import type { HttpFileRunOptions } from '../runner/httpFileRun.js';

/** Flags for `.http` files, and `--env-name`, which also chooses an environment of a collection. */
export interface HttpFileFlags {
  envName?: string;
  line?: string[];
  allowEnv?: string[];
}

/** One value each, so that a collection path after the flag stays the collection. */
const collect = (value: string, previous: string[] = []) => [...previous, value];

export function addHttpFileFlags(command: Command): Command {
  return command
    .option(
      '--env-name <name>',
      'Environment to use, from the collection or from an http-client.env.json given with --env'
    )
    .option('--line <n>', '.http file: run the request at this line (repeatable)', collect)
    .option(
      '--allow-env <names>',
      '.http file: comma-separated names it may read with {{$processEnv X}}, {{$env.X}} or {{$dotenv X}} (repeatable)',
      collect
    );
}

export function httpFileRunOptions(
  flags: HttpFileFlags,
  unusable: Record<string, string>,
  secrets: Set<string>
): HttpFileRunOptions {
  const lines = (flags.line ?? []).map((value) => {
    if (!/^[1-9]\d*$/.test(value)) throw new Error(`--line expects a line number, got: ${value}`);
    return Number(value);
  });
  const allowEnv = (flags.allowEnv ?? []).flatMap((names) =>
    names.split(',').flatMap((name) => name.trim() || [])
  );
  return {
    lines,
    allowEnv,
    unusable,
    onSecret: (value) => secrets.add(value),
    mask: (text) => maskText(text, secrets),
  };
}

/** Run options the recovery below reads and rewrites. */
interface VariadicRunOpts {
  envVar?: string[];
  reporterOutput?: string[];
}

function looksLikeCollection(value: string): boolean {
  return (
    existsSync(value) ||
    /[\\/]/.test(value) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
    /\.(json|ya?ml|zip|http|rest)$/i.test(value)
  );
}

/**
 * `--env-var <kv...>` and `--reporter-output <kv...>` are variadic, so in
 * `restura run --env-var token=abc ./coll` commander hands the path to the
 * flag and no collection is given. Their values are always `key=value`, so a
 * trailing value with no `=` is the collection path: take it back.
 */
export function recoverSwallowedCollection(opts: VariadicRunOpts): string | undefined {
  for (const key of ['envVar', 'reporterOutput'] as const) {
    const values = opts[key];
    const last = values?.at(-1);
    // Only a value that looks like a collection (an existing path, a path
    // with a separator or collection extension, or a URL); a forgotten `=`
    // still gets the flag's own "expects key=value" error.
    if (values && last !== undefined && !last.includes('=') && looksLikeCollection(last)) {
      opts[key] = values.slice(0, -1);
      return last;
    }
  }
  return undefined;
}

/**
 * commander gives an optional `[level]` the next bare argument, so in
 * `restura run --fail-on-schema-drift ./coll` the path lands in the level and
 * no collection is given. When that happens, and the value is not a level, it
 * is the collection path and the level is the default.
 */
export function splitSchemaDriftLevel(
  collectionPath: string | undefined,
  level: boolean | string | undefined
): { collectionPath: string | undefined; failOnSchemaDrift: boolean | string | undefined } {
  if (
    collectionPath === undefined &&
    typeof level === 'string' &&
    !SCHEMA_DRIFT_LEVELS.has(level)
  ) {
    return { collectionPath: level, failOnSchemaDrift: true };
  }
  return { collectionPath, failOnSchemaDrift: level };
}

const SCHEMA_DRIFT_LEVELS = new Set(['breaking', 'any']);

/**
 * `--fail-on-schema-drift [level]` → the drift mode, or undefined when the
 * flag is absent. Throws (exit 2) on an unknown level.
 */
export function schemaDriftMode(value: boolean | string | undefined): SchemaDriftMode | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true || value === 'breaking') return 'breaking';
  if (value === 'any') return 'any';
  throw new Error(`--fail-on-schema-drift: unknown level "${value}" (use breaking or any)`);
}
