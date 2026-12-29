/**
 * Which entries of `config.environments` are environments a person can choose
 * (pure, no schema imports: the VS Code extension reads raw YAML with it).
 */

/** The entry that holds the collection's own variables. Restura writes it first. */
export const COLLECTION_VARIABLES_ENTRY = 'default';

/** An entry as a file has it; nothing about it is checked yet. */
export interface EnvironmentEntry {
  name?: unknown;
  extends?: unknown;
}

/**
 * The collection's variables are the first entry only when it is called
 * `default`. In a file of another tool the first one is an environment like the
 * rest: read as collection variables, it would beat whichever one is chosen.
 */
export function splitEnvironments<T extends EnvironmentEntry>(
  entries: readonly T[]
): { collection: T | undefined; named: T[] } {
  const [first, ...rest] = entries;
  return first?.name === COLLECTION_VARIABLES_ENTRY
    ? { collection: first, named: rest }
    : { collection: undefined, named: [...entries] };
}

/**
 * The environment called `name` after the one it extends, weakest first;
 * undefined when there is none. Two levels, as many as the app has.
 */
export function namedEnvironmentChain<T extends EnvironmentEntry>(
  named: readonly T[],
  name: string
): T[] | undefined {
  const chosen = named.find((entry) => entry.name === name);
  if (!chosen) return undefined;
  const base = named.find((entry) => entry !== chosen && entry.name === chosen.extends);
  return base ? [base, chosen] : [chosen];
}
