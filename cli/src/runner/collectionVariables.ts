/**
 * Collection variables as the run's values. A secret, private or handle-backed
 * variable carries no usable value in a file (`secret: true` exports
 * value-less), so it is never folded in as an empty string — that would sit
 * above `--env` and go out silently. Its name is returned instead: the runner
 * fails a request that still has no value for it when that request is sent
 * (`--env`, a `--data` row or an earlier script can supply one). It is not a
 * private name, which would refuse the whole run before a script could set it.
 */
export function splitCollectionVariables(
  vars: ReadonlyArray<{ key: string; value: string; enabled?: boolean }> | undefined
): { variables: Array<{ key: string; value: string; enabled?: boolean }>; secretNames: string[] } {
  const variables: Array<{ key: string; value: string; enabled?: boolean }> = [];
  const secretNames: string[] = [];
  for (const v of vars ?? []) {
    if (isValueLessVariable(v)) {
      if (v.key) secretNames.push(v.key);
      continue;
    }
    const item: { key: string; value: string; enabled?: boolean } = { key: v.key, value: v.value };
    if (v.enabled !== undefined) item.enabled = v.enabled;
    variables.push(item);
  }
  return { variables, secretNames };
}

/**
 * Enabled folder variables as a value map. Secret (value-less Postman vault),
 * private and handle-backed variables are left out: the CLI cannot resolve
 * them, and an empty value must never shadow a provided one.
 */
export function folderVariableValues(
  vars: ReadonlyArray<{ key: string; value: string; enabled?: boolean }> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of vars ?? []) {
    if (!v.key || v.enabled === false || isValueLessVariable(v)) continue;
    out[v.key] = v.value;
  }
  return out;
}

/**
 * The enabled folder variables `folderVariableValues` leaves out as value-less:
 * a request sent with no value for one fails (secret semantics), never with a
 * literal `{{name}}`.
 */
export function folderSecretVariableNames(
  vars: ReadonlyArray<{ key: string; value: string; enabled?: boolean }> | undefined
): string[] {
  return (vars ?? [])
    .filter((v) => v.key && v.enabled !== false && isValueLessVariable(v))
    .map((v) => v.key);
}

/** Secret (value-less Postman vault), private or handle-backed: no usable value on disk. */
function isValueLessVariable(v: object): boolean {
  const flags = v as { secret?: unknown; private?: unknown; secretRef?: unknown };
  return flags.secret === true || flags.private === true || flags.secretRef !== undefined;
}
