/** Which `{{variables}}` hold a secret, also when only through another variable (pure). */

import { redactEnvironmentVariables } from '@shared/mcp-server/redaction';
import { isSecretVariableName } from '@shared/secrets/key-value-redaction';
import { replaceVariableTokens, scanVariableTokens } from '@shared/variables/tokens';
import type { ScopedVariable } from '@/types';

/** Its value never goes on a card. `$random…` helpers make one up. */
export function isHiddenVariable({ key, secret, secretRef }: Partial<ScopedVariable>): boolean {
  const name = key?.trim() ?? '';
  return (
    secret === true ||
    secretRef !== undefined ||
    (!name.startsWith('$') && isSecretVariableName(name))
  );
}

/**
 * Whether filling in the variables of `text` can put a new `{{name}}` together
 * (`{{{{part}}Password}}`), which then can be any variable. An opening `{{` must
 * be left in it, or come from a `{` in front of a value or at the end of one.
 */
export function canAssembleName(text: string): boolean {
  return /\{(?:\{|\0|$)/.test(replaceVariableTokens(text, () => '\0'));
}

interface Meaning {
  secrets: string[];
  references: string[];
}

/** Rows are never changed in place, and one environment is looked at for every folder. */
const meanings = new WeakMap<ScopedVariable, Meaning>();

/** What one variable brings in by itself, and the variables that its value names. */
function meaningOf(row: ScopedVariable, name: string): Meaning {
  const known = meanings.get(row);
  if (known) return known;
  const value = String(row.value ?? '');
  const secrets: string[] = [];
  if (isHiddenVariable(row)) secrets.push(name);
  // A login in a URL, for one: an agent sees the value without it.
  else if (redactEnvironmentVariables([{ key: row.key, value }])[0]?.value !== value) {
    secrets.push(`a secret in ${name}`);
  }
  if (canAssembleName(value)) secrets.push(`any variable, through ${name}`);
  const meaning = { secrets, references: scanVariableTokens(value).map((token) => token.name) };
  meanings.set(row, meaning);
  return meaning;
}

/**
 * The secrets that a reference to `name` can bring in, from any of the `rows`:
 * the same name can stand for another value in another environment. A hidden
 * variable goes by its name, and one with a secret in its value by a description.
 */
export function secretsBehind(
  rows: readonly ScopedVariable[]
): (name: string) => ReadonlySet<string> {
  const defined = new Map<string, ScopedVariable[]>();
  for (const row of rows) {
    const name = row.key?.trim();
    if (!name || !row.enabled) continue;
    const others = defined.get(name);
    if (others) others.push(row);
    else defined.set(name, [row]);
  }
  const known = new Map<string, ReadonlySet<string>>();
  return (name) => {
    const cached = known.get(name);
    if (cached) return cached;
    const secrets = new Set<string>();
    const seen = new Set<string>();
    const open = [name];
    for (let next = open.pop(); next !== undefined; next = open.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const definitions = defined.get(next);
      if (!definitions && isHiddenVariable({ key: next })) secrets.add(next);
      for (const row of definitions ?? []) {
        const meaning = meaningOf(row, next);
        for (const secret of meaning.secrets) secrets.add(secret);
        open.push(...meaning.references);
      }
    }
    known.set(name, secrets);
    return secrets;
  };
}
