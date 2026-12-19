import { existsSync } from 'node:fs';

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
    /\.(json|ya?ml|zip)$/i.test(value)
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
